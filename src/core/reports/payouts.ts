// Payout reconciliation: for each money source, the card payments taken in
// the period, less card refunds and processing fees, against the deposits
// that arrived. Deposits lag payments by a few days, so a small difference at
// a period's edge is normal; the report shows it rather than hiding it.
//
// For a full calendar year it also ties card payments to the gross amount
// the source reported for the year (the 1099-K figure), which the owner or
// bookkeeper types in from the form. That figure is gross card payments
// before refunds and fees, so the comparison uses gross card payments too.
//
// An app store or reseller sells for the business, so its customers don't pay
// by card as far as the ledger knows. Its sales count in full, whatever the
// tender, and its group is marked soldForYou: the store's 1099-K reports the
// same gross, before its commission and the tax it kept.
//
// Sources are grouped by the connection the payments came through, labelled
// by the connection's own name; a deposit joins the group of the payments it
// settled. Payments entered by hand form one group. No platform is named here.
//
// Must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import type { DateRange } from "./pnl";

export const BY_HAND = "Entered by hand";

export interface PayoutSourceRow {
  /** Null = entered by hand. */
  connectionId: string | null;
  name: string;
  cardPaymentsMinor: number;
  cardPaymentCount: number;
  cardRefundsMinor: number;
  feesMinor: number;
  /** Card payments − card refunds − fees. */
  expectedNetMinor: number;
  depositsMinor: number;
  depositCount: number;
  /** Deposits that arrived in the period and are matched to a bank line. */
  depositsAtBankCount: number;
  /** Deposits − expected net. Usually timing: payments near the end of a period deposit in the next. */
  differenceMinor: number;
  /**
   * False for card payments entered by hand with no deposit recorded: their
   * deposits reach the bank without a deposit record, so there is nothing to
   * compare and they stay out of the totals' difference.
   */
  tracksDeposits: boolean;
  /** An app store's or reseller's group: its "card payments" are every sale it made for the business. */
  soldForYou: boolean;
  /** Calendar-year periods only. */
  reported?: { grossMinor: number | null; differenceMinor: number | null };
}

export interface PayoutReconciliation {
  from: string;
  to: string;
  currency: string;
  /** Set when the period is exactly one calendar year. */
  calendarYear: number | null;
  sources: PayoutSourceRow[];
  /** Over the sources that track deposits. */
  totals: Omit<PayoutSourceRow, "connectionId" | "name" | "reported" | "tracksDeposits" | "soldForYou">;
}

/** Calendar year when [from, to) is exactly Jan 1 to Jan 1. */
function calendarYear(range: DateRange): number | null {
  const m = range.from.match(/^(\d{4})-01-01$/);
  return m && range.to === `${Number(m[1]) + 1}-01-01` ? Number(m[1]) : null;
}

export async function payoutReconciliation(db: pg.ClientBase, businessId: string, range: DateRange): Promise<PayoutReconciliation> {
  const b = (await db.query("SELECT time_zone, currency FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b) throw new Error("Business not found");
  const year = calendarYear(range);
  const params = [businessId, range.from, range.to, b.time_zone];
  const conn = (alias: string) => `(SELECT re.connection_id FROM raw_events re WHERE re.id = ${alias}.raw_event_id)`;
  const inPeriod = (col: string) => `${col} >= ($2::date::timestamp AT TIME ZONE $4) AND ${col} < ($3::date::timestamp AT TIME ZONE $4)`;

  const { rows } = await db.query(
    `WITH card AS (
       SELECT ${conn("p")} AS connection_id, sum(t.amount_minor)::bigint AS amount, count(DISTINCT p.id)::int AS n,
              bool_or(p.sold_for_you) AS sold_for_you
         FROM payments p JOIN payment_tenders t ON t.payment_id = p.id AND t.voided_at IS NULL AND (t.tender = 'card' OR p.sold_for_you)
        WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.status = 'completed' AND ${inPeriod("p.occurred_at")}
        GROUP BY 1
     ), refunded AS (
       SELECT ${conn("r")} AS connection_id, sum(r.amount_minor)::bigint AS amount
         FROM refunds r
        WHERE r.business_id = $1 AND r.voided_at IS NULL AND ${inPeriod("r.occurred_at")}
          AND (r.tender = 'card' OR EXISTS (SELECT 1 FROM payments sp WHERE sp.id = r.payment_id AND sp.sold_for_you))
        GROUP BY 1
     ), fee AS (
       SELECT ${conn("f")} AS connection_id, sum(f.amount_minor)::bigint AS amount
         FROM fees f
        WHERE f.business_id = $1 AND f.voided_at IS NULL AND ${inPeriod("f.occurred_at")}
        GROUP BY 1
     ), deposit AS (
       -- A deposit belongs with the source of the payments it settled (a deposit
       -- report can be imported separately from the payments it covers).
       SELECT coalesce((SELECT re.connection_id FROM payout_items i JOIN payments pm ON pm.id = i.payment_id
                          JOIN raw_events re ON re.id = pm.raw_event_id
                         WHERE i.payout_id = po.id AND re.connection_id IS NOT NULL
                         ORDER BY i.id LIMIT 1), ${conn("po")}) AS connection_id,
              sum(po.net_minor)::bigint AS amount, count(*)::int AS n, bool_or(po.sold_for_you) AS sold_for_you,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM bank_transactions bt
                                              WHERE bt.matched_payout_id = po.id AND bt.voided_at IS NULL))::int AS at_bank
         FROM payouts po
        WHERE po.business_id = $1 AND po.voided_at IS NULL AND po.status <> 'failed'
          AND po.arrival_on >= $2::date AND po.arrival_on < $3::date
        GROUP BY 1
     ), keys AS (
       SELECT connection_id FROM card UNION SELECT connection_id FROM refunded
       UNION SELECT connection_id FROM fee UNION SELECT connection_id FROM deposit
     )
     SELECT k.connection_id, c.display_name,
            coalesce(card.amount, 0)::bigint AS card, coalesce(card.n, 0) AS card_n,
            coalesce(refunded.amount, 0)::bigint AS refunds, coalesce(fee.amount, 0)::bigint AS fees,
            coalesce(deposit.amount, 0)::bigint AS deposits, coalesce(deposit.n, 0) AS deposit_n, coalesce(deposit.at_bank, 0) AS at_bank,
            coalesce(card.sold_for_you, false) OR coalesce(deposit.sold_for_you, false) AS sold_for_you
       FROM keys k
       LEFT JOIN connections c ON c.id = k.connection_id
       LEFT JOIN card ON card.connection_id IS NOT DISTINCT FROM k.connection_id
       LEFT JOIN refunded ON refunded.connection_id IS NOT DISTINCT FROM k.connection_id
       LEFT JOIN fee ON fee.connection_id IS NOT DISTINCT FROM k.connection_id
       LEFT JOIN deposit ON deposit.connection_id IS NOT DISTINCT FROM k.connection_id`,
    params,
  );

  const reported = new Map<string, number>();
  if (year !== null) {
    const r = await db.query(
      "SELECT connection_id, gross_minor::bigint AS gross FROM reported_card_totals WHERE business_id = $1 AND calendar_year = $2",
      [businessId, year],
    );
    for (const x of r.rows) reported.set(x.connection_id ?? "", Number(x.gross));
  }

  // Hand entries have no connection.
  const merged = new Map<string, PayoutSourceRow>();
  for (const r of rows) {
    const byHand = r.connection_id === null;
    const key = byHand ? "" : r.connection_id;
    const row = merged.get(key) ?? {
      connectionId: byHand ? null : r.connection_id, name: byHand ? BY_HAND : r.display_name,
      cardPaymentsMinor: 0, cardPaymentCount: 0, cardRefundsMinor: 0, feesMinor: 0, expectedNetMinor: 0,
      depositsMinor: 0, depositCount: 0, depositsAtBankCount: 0, differenceMinor: 0, tracksDeposits: true, soldForYou: false,
    };
    row.soldForYou ||= !byHand && r.sold_for_you;
    row.cardPaymentsMinor += Number(r.card);
    row.cardPaymentCount += r.card_n;
    row.cardRefundsMinor += Number(r.refunds);
    row.feesMinor += Number(r.fees);
    row.depositsMinor += Number(r.deposits);
    row.depositCount += r.deposit_n;
    row.depositsAtBankCount += r.at_bank;
    merged.set(key, row);
  }
  // A reported figure for a source with no activity in the year still shows.
  if (year !== null) {
    for (const k of reported.keys()) {
      if (merged.has(k)) continue;
      const c = k ? (await db.query("SELECT display_name FROM connections WHERE id = $1", [k])).rows[0] : null;
      merged.set(k, {
        connectionId: k || null, name: k ? c?.display_name ?? "Removed source" : BY_HAND,
        cardPaymentsMinor: 0, cardPaymentCount: 0, cardRefundsMinor: 0, feesMinor: 0, expectedNetMinor: 0,
        depositsMinor: 0, depositCount: 0, depositsAtBankCount: 0, differenceMinor: 0, tracksDeposits: true, soldForYou: false,
      });
    }
  }

  const sources = [...merged.entries()]
    .map(([k, r]) => {
      r.expectedNetMinor = r.cardPaymentsMinor - r.cardRefundsMinor - r.feesMinor;
      r.differenceMinor = r.depositsMinor - r.expectedNetMinor;
      r.tracksDeposits = r.connectionId !== null || r.depositCount > 0;
      if (year !== null) {
        const g = reported.has(k) ? reported.get(k)! : null;
        r.reported = { grossMinor: g, differenceMinor: g === null ? null : r.cardPaymentsMinor - g };
      }
      return r;
    })
    .sort((a, b) => (a.connectionId === null ? 1 : 0) - (b.connectionId === null ? 1 : 0) || a.name.localeCompare(b.name));

  const tracked = sources.filter((r) => r.tracksDeposits);
  const sum = (f: (r: PayoutSourceRow) => number) => tracked.reduce((t, r) => t + f(r), 0);
  return {
    from: range.from,
    to: range.to,
    currency: b.currency,
    calendarYear: year,
    sources,
    totals: {
      cardPaymentsMinor: sum((r) => r.cardPaymentsMinor), cardPaymentCount: sum((r) => r.cardPaymentCount),
      cardRefundsMinor: sum((r) => r.cardRefundsMinor), feesMinor: sum((r) => r.feesMinor),
      expectedNetMinor: sum((r) => r.expectedNetMinor), depositsMinor: sum((r) => r.depositsMinor),
      depositCount: sum((r) => r.depositCount), depositsAtBankCount: sum((r) => r.depositsAtBankCount),
      differenceMinor: sum((r) => r.differenceMinor),
    },
  };
}

/** Saves (or corrects) the reported gross for a source and calendar year. Owner or bookkeeper. */
export async function setReportedCardTotal(
  db: pg.ClientBase,
  businessId: string,
  v: { calendarYear: number; connectionId: string | null; grossMinor: number },
): Promise<void> {
  if (!Number.isInteger(v.calendarYear) || v.calendarYear < 2000 || v.calendarYear > 2100) throw new Error("Pick a year between 2000 and 2100");
  if (!Number.isSafeInteger(v.grossMinor) || v.grossMinor < 0) throw new Error("Enter the gross amount from the form");
  await db.query(
    `INSERT INTO reported_card_totals (business_id, calendar_year, connection_id, currency, gross_minor)
     VALUES ($1, $2, $3, (SELECT currency FROM businesses WHERE id = $1), $4)
     ON CONFLICT (business_id, calendar_year, connection_id)
     DO UPDATE SET gross_minor = EXCLUDED.gross_minor, entered_by = app.current_user_id()`,
    [businessId, v.calendarYear, v.connectionId, v.grossMinor],
  );
}
