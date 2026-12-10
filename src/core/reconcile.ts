// Deposits and bank lines: does each deposit add up, and which bank line is it?
//
// A deposit (payout) reports gross, fees, refunds and net. Separately, the
// payments, fees and refunds that named it are linked to it. "Adds up" means
// the linked items come to the reported net. Matching ties a bank or card
// line to the deposit or expense it represents; matches are suggestions the
// user confirms, never made silently.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";

/** How far apart a bank line's date and a deposit's or expense's date may be to be suggested. */
const WINDOW_DAYS = 5;
// A store or reseller pays weeks after the sales and its date is often a guess, so look further for its bank line.
export const STORE_WINDOW_DAYS = 45;

export interface DepositSummary {
  id: string;
  arrivalOn: string;
  reference: string;
  netMinor: number;
  /** Net computed from the linked payments, fees and refunds. */
  linkedNetMinor: number;
  linkedCount: number;
  /** The bank line this deposit is matched to, if any. */
  bankTransactionId: string | null;
}

export interface DepositDetail extends DepositSummary {
  currency: string;
  account: string | null;
  reported: { grossMinor: number; feesMinor: number; refundsMinor: number };
  linked: { paymentsMinor: number; feesMinor: number; refundsMinor: number };
  items: { type: "payment" | "fee" | "refund"; date: string; description: string; amountMinor: number }[];
  bank: BankLine | null;
  candidates: BankLine[];
}

export interface BankLine {
  id: string;
  postedOn: string;
  description: string;
  amountMinor: number;
  account: string;
}

export interface BankRow extends BankLine {
  match: { type: "deposit" | "expense"; id: string; label: string } | null;
  /** Unmatched lines only: deposits or expenses of the same amount within a few days. */
  suggestions: { type: "deposit" | "expense"; id: string; label: string }[];
}

const DEPOSITS = `
  SELECT p.id, to_char(p.arrival_on, 'YYYY-MM-DD') AS arrival_on, p.external_id, p.currency,
         p.gross_minor::bigint AS gross, p.fees_minor::bigint AS fees, p.refunds_minor::bigint AS refunds, p.net_minor::bigint AS net, p.sold_for_you,
         a.nickname AS account,
         coalesce((SELECT sum(pm.gross_minor) FROM payout_items i JOIN payments pm ON pm.id = i.payment_id
                    WHERE i.payout_id = p.id AND pm.voided_at IS NULL), 0)::bigint AS l_payments,
         coalesce((SELECT sum(f.amount_minor) FROM payout_items i JOIN fees f ON f.id = i.fee_id
                    WHERE i.payout_id = p.id AND f.voided_at IS NULL), 0)::bigint AS l_fees,
         coalesce((SELECT sum(r.amount_minor) FROM payout_items i JOIN refunds r ON r.id = i.refund_id
                    WHERE i.payout_id = p.id AND r.voided_at IS NULL), 0)::bigint AS l_refunds,
         (SELECT count(*) FROM payout_items i WHERE i.payout_id = p.id)::int AS linked_count,
         (SELECT t.id FROM bank_transactions t WHERE t.matched_payout_id = p.id AND t.voided_at IS NULL ORDER BY t.posted_on LIMIT 1) AS bank_id
    FROM payouts p LEFT JOIN accounts a ON a.id = p.destination_account_id
   WHERE p.business_id = $1 AND p.voided_at IS NULL`;

/**
 * Per deposit, what its linked payments, fees and refunds add up to, for one
 * business ($1). One pass over the links: the per-deposit sums above read every
 * payment once for each deposit, which gets slow as the books grow.
 */
export const LINKED_TO_PAYOUTS = `
  SELECT i.payout_id, count(*)::int AS linked_count,
         coalesce(sum(pm.gross_minor) FILTER (WHERE pm.voided_at IS NULL), 0)::bigint AS l_payments,
         coalesce(sum(f.amount_minor) FILTER (WHERE f.voided_at IS NULL), 0)::bigint AS l_fees,
         coalesce(sum(r.amount_minor) FILTER (WHERE r.voided_at IS NULL), 0)::bigint AS l_refunds
    FROM payout_items i
    LEFT JOIN payments pm ON pm.id = i.payment_id
    LEFT JOIN fees f ON f.id = i.fee_id
    LEFT JOIN refunds r ON r.id = i.refund_id
   WHERE i.business_id = $1
   GROUP BY i.payout_id`;

/** The same columns as DEPOSITS, for the whole list. */
const DEPOSIT_LIST = `
  WITH linked AS (${LINKED_TO_PAYOUTS})
  SELECT p.id, to_char(p.arrival_on, 'YYYY-MM-DD') AS arrival_on, p.external_id, p.currency,
         p.gross_minor::bigint AS gross, p.fees_minor::bigint AS fees, p.refunds_minor::bigint AS refunds, p.net_minor::bigint AS net, p.sold_for_you,
         a.nickname AS account,
         coalesce(l.l_payments, 0)::bigint AS l_payments, coalesce(l.l_fees, 0)::bigint AS l_fees, coalesce(l.l_refunds, 0)::bigint AS l_refunds,
         coalesce(l.linked_count, 0) AS linked_count,
         (SELECT t.id FROM bank_transactions t WHERE t.matched_payout_id = p.id AND t.voided_at IS NULL ORDER BY t.posted_on LIMIT 1) AS bank_id
    FROM payouts p LEFT JOIN accounts a ON a.id = p.destination_account_id LEFT JOIN linked l ON l.payout_id = p.id
   WHERE p.business_id = $1 AND p.voided_at IS NULL`;

function summary(r: any): DepositSummary {
  return {
    id: r.id, arrivalOn: r.arrival_on, reference: r.external_id, netMinor: Number(r.net),
    linkedNetMinor: Number(r.l_payments) - Number(r.l_fees) - Number(r.l_refunds),
    linkedCount: r.linked_count, bankTransactionId: r.bank_id,
  };
}

const BANK_LINE = `t.id, to_char(t.posted_on, 'YYYY-MM-DD') AS posted_on, t.description, t.amount_minor::bigint AS amount, a.nickname AS account`;
const bankLine = (r: any): BankLine => ({ id: r.id, postedOn: r.posted_on, description: r.description, amountMinor: Number(r.amount), account: r.account });

export async function listDeposits(db: pg.ClientBase, businessId: string): Promise<DepositSummary[]> {
  const { rows } = await db.query(`${DEPOSIT_LIST} ORDER BY p.arrival_on DESC, p.created_at DESC LIMIT 200`, [businessId]);
  return rows.map(summary);
}

export async function depositDetail(db: pg.ClientBase, businessId: string, payoutId: string): Promise<DepositDetail | null> {
  const r = (await db.query(`${DEPOSITS} AND p.id = $2`, [businessId, payoutId])).rows[0];
  if (!r) return null;
  const items = await db.query(
    `SELECT 'payment' AS type, to_char(app.local_date($1, pm.occurred_at), 'YYYY-MM-DD') AS date, coalesce(pa.display_name, 'Walk-in') AS description,
            pm.gross_minor::bigint AS amount, pm.occurred_at AS at
       FROM payout_items i JOIN payments pm ON pm.id = i.payment_id AND pm.voided_at IS NULL LEFT JOIN parties pa ON pa.id = pm.party_id
      WHERE i.payout_id = $2
     UNION ALL
     SELECT 'fee', to_char(app.local_date($1, f.occurred_at), 'YYYY-MM-DD'), 'Processing fee', -f.amount_minor::bigint, f.occurred_at
       FROM payout_items i JOIN fees f ON f.id = i.fee_id AND f.voided_at IS NULL WHERE i.payout_id = $2
     UNION ALL
     SELECT 'refund', to_char(app.local_date($1, rf.occurred_at), 'YYYY-MM-DD'), 'Refund', -rf.amount_minor::bigint, rf.occurred_at
       FROM payout_items i JOIN refunds rf ON rf.id = i.refund_id AND rf.voided_at IS NULL WHERE i.payout_id = $2
      ORDER BY at, type DESC`,
    [businessId, payoutId],
  );
  const bank = r.bank_id
    ? (await db.query(`SELECT ${BANK_LINE} FROM bank_transactions t JOIN accounts a ON a.id = t.account_id WHERE t.id = $1`, [r.bank_id])).rows[0]
    : null;
  // Unmatched money-in lines for exactly the net amount, close to the arrival date.
  const candidates = bank
    ? { rows: [] }
    : await db.query(
        `SELECT ${BANK_LINE} FROM bank_transactions t JOIN accounts a ON a.id = t.account_id
          WHERE t.business_id = $1 AND t.voided_at IS NULL AND t.matched_payout_id IS NULL AND t.matched_expense_id IS NULL
            AND t.amount_minor = $2 AND t.posted_on BETWEEN $3::date - $4::int AND $3::date + $4::int
          ORDER BY abs(t.posted_on - $3::date), t.posted_on LIMIT 5`,
        [businessId, r.net, r.arrival_on, r.sold_for_you ? STORE_WINDOW_DAYS : WINDOW_DAYS],
      );
  return {
    ...summary(r),
    currency: r.currency,
    account: r.account,
    reported: { grossMinor: Number(r.gross), feesMinor: Number(r.fees), refundsMinor: Number(r.refunds) },
    linked: { paymentsMinor: Number(r.l_payments), feesMinor: Number(r.l_fees), refundsMinor: Number(r.l_refunds) },
    items: items.rows.map((i) => ({ type: i.type, date: i.date, description: i.description, amountMinor: Number(i.amount) })),
    bank: bank ? bankLine(bank) : null,
    candidates: candidates.rows.map(bankLine),
  };
}

/** Bank and card lines for one month (YYYY-MM), newest first, with their match or suggested matches. */
export async function listBankLines(db: pg.ClientBase, businessId: string, month: string, accountId?: string): Promise<BankRow[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("month must be YYYY-MM");
  const { rows } = await db.query(
    `SELECT ${BANK_LINE}, t.matched_payout_id, t.matched_expense_id,
            (SELECT 'Deposit ' || p.external_id FROM payouts p WHERE p.id = t.matched_payout_id) AS payout_label,
            (SELECT coalesce(pa.display_name, 'Expense') FROM expenses e LEFT JOIN parties pa ON pa.id = e.vendor_party_id
              WHERE e.id = t.matched_expense_id) AS expense_label,
            CASE WHEN t.matched_payout_id IS NULL AND t.matched_expense_id IS NULL AND t.amount_minor > 0 THEN
              (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label)), '[]') FROM (
                 SELECT p.id, 'Deposit ' || p.external_id || ' on ' || to_char(p.arrival_on, 'Mon FMDD') AS label
                   FROM payouts p
                  WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.net_minor = t.amount_minor
                    AND abs(p.arrival_on - t.posted_on) <= CASE WHEN p.sold_for_you THEN $5::int ELSE $4::int END
                    AND NOT EXISTS (SELECT 1 FROM bank_transactions o WHERE o.matched_payout_id = p.id AND o.voided_at IS NULL)
                  ORDER BY abs(p.arrival_on - t.posted_on) LIMIT 3) c)
            END AS payout_suggestions,
            CASE WHEN t.matched_payout_id IS NULL AND t.matched_expense_id IS NULL AND t.amount_minor < 0 THEN
              (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label)), '[]') FROM (
                 SELECT e.id, coalesce(pa.display_name, 'Expense') || ' on ' || to_char(e.incurred_on, 'Mon FMDD') AS label
                   FROM expenses e LEFT JOIN parties pa ON pa.id = e.vendor_party_id
                  WHERE e.business_id = $1 AND e.voided_at IS NULL AND e.amount_minor = -t.amount_minor
                    AND e.incurred_on BETWEEN t.posted_on - $4::int AND t.posted_on + $4::int
                    AND NOT EXISTS (SELECT 1 FROM bank_transactions o WHERE o.matched_expense_id = e.id AND o.voided_at IS NULL)
                  ORDER BY abs(e.incurred_on - t.posted_on) LIMIT 3) c)
            END AS expense_suggestions
       FROM bank_transactions t JOIN accounts a ON a.id = t.account_id
      WHERE t.business_id = $1 AND t.voided_at IS NULL
        AND t.posted_on >= ($2 || '-01')::date AND t.posted_on < ($2 || '-01')::date + interval '1 month'
        AND ($3::uuid IS NULL OR t.account_id = $3)
      ORDER BY t.posted_on DESC, t.created_at DESC, t.id`,
    [businessId, month, accountId ?? null, WINDOW_DAYS, STORE_WINDOW_DAYS],
  );
  return rows.map((r) => ({
    ...bankLine(r),
    match: r.matched_payout_id
      ? { type: "deposit" as const, id: r.matched_payout_id, label: r.payout_label }
      : r.matched_expense_id
        ? { type: "expense" as const, id: r.matched_expense_id, label: r.expense_label }
        : null,
    suggestions: [
      ...(r.payout_suggestions ?? []).map((s: { id: string; label: string }) => ({ type: "deposit" as const, ...s })),
      ...(r.expense_suggestions ?? []).map((s: { id: string; label: string }) => ({ type: "expense" as const, ...s })),
    ],
  }));
}

/**
 * Ties a bank line to a deposit or an expense. Only an unmatched line can be
 * matched, the amounts must agree exactly, and a deposit or expense takes one
 * bank line. Returns false when any of that doesn't hold.
 *
 * A store or reseller deposit takes the bank line's date: the date the feed
 * gave is often a guess, and cash-basis reports count the sales on the day
 * the money arrived.
 */
export async function matchBankLine(db: pg.ClientBase, businessId: string, bankTransactionId: string, to: { type: "deposit" | "expense"; id: string }): Promise<boolean> {
  const sql =
    to.type === "deposit"
      ? `UPDATE bank_transactions t SET matched_payout_id = p.id FROM payouts p
          WHERE t.id = $2 AND t.business_id = $1 AND p.id = $3 AND p.business_id = $1 AND p.voided_at IS NULL
            AND t.voided_at IS NULL AND t.matched_payout_id IS NULL AND t.matched_expense_id IS NULL
            AND t.amount_minor = p.net_minor
            AND NOT EXISTS (SELECT 1 FROM bank_transactions o WHERE o.matched_payout_id = p.id AND o.voided_at IS NULL)`
      : `UPDATE bank_transactions t SET matched_expense_id = e.id FROM expenses e
          WHERE t.id = $2 AND t.business_id = $1 AND e.id = $3 AND e.business_id = $1 AND e.voided_at IS NULL
            AND t.voided_at IS NULL AND t.matched_payout_id IS NULL AND t.matched_expense_id IS NULL
            AND t.amount_minor = -e.amount_minor
            AND NOT EXISTS (SELECT 1 FROM bank_transactions o WHERE o.matched_expense_id = e.id AND o.voided_at IS NULL)`;
  if (((await db.query(sql, [businessId, bankTransactionId, to.id])).rowCount ?? 0) !== 1) return false;
  if (to.type === "deposit") await useBankDate(db, businessId, to.id);
  return true;
}

/** Moves a matched store or reseller deposit to the day its bank line posted. */
export async function useBankDate(db: pg.ClientBase, businessId: string, payoutId: string): Promise<void> {
  await db.query(
    `UPDATE payouts p SET arrival_on = t.posted_on FROM bank_transactions t
      WHERE p.id = $2 AND p.business_id = $1 AND p.sold_for_you AND t.matched_payout_id = p.id
        AND t.voided_at IS NULL AND p.arrival_on <> t.posted_on`,
    [businessId, payoutId],
  );
}

export async function unmatchBankLine(db: pg.ClientBase, businessId: string, bankTransactionId: string): Promise<void> {
  await db.query(
    "UPDATE bank_transactions SET matched_payout_id = NULL, matched_expense_id = NULL WHERE id = $2 AND business_id = $1",
    [businessId, bankTransactionId],
  );
}
