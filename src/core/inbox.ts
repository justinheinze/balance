// The review inbox: everything that needs a person, computed from the
// ledger each time it is opened, so it is never stale. The only stored
// state is review_dismissals, which remembers items someone set aside.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { atOnce } from "./ahead";
import { LINKED_TO_PAYOUTS, STORE_WINDOW_DAYS } from "./reconcile";
import { firstMatch, rowToRule, suggestPhrase, suggestVendorName, type Rule } from "./rules";
import { categorySuggestionsFor, settleCategorySuggestion, type CategorySuggestion } from "./suggestions";

/** How far apart a bank line's date and a deposit's date may be to be suggested. */
const WINDOW_DAYS = 5;
/** Days after a deposit's arrival date before a missing bank line is flagged. */
const DEPOSIT_GRACE_DAYS = 4;
const LIMIT = 100;

export type InboxItem =
  | { kind: "connection_problem"; id: string; title: string; detail: string }
  | { kind: "unreadable"; id: string; title: string; detail: string; connectionId: string | null; when: string }
  | { kind: "source_flag"; id: string; title: string; detail: string; href: string | null; when: string }
  | { kind: "deposit_off"; id: string; title: string; detail: string; when: string; differenceMinor: number }
  | { kind: "deposit_no_bank_line"; id: string; title: string; detail: string; when: string; amountMinor: number }
  | { kind: "match_suggestion"; id: string; title: string; detail: string; when: string; amountMinor: number;
      target: { type: "deposit" | "expense"; id: string; label: string } }
  | { kind: "money_out"; id: string; title: string; detail: string; when: string; amountMinor: number; accountId: string;
      suggestion: { ruleId: string; ruleName: string; categoryId: string; vendorPartyId: string | null } | null;
      /** A helper's guess, shown only when no rule matched. */
      aiSuggestion: CategorySuggestion | null;
      phrase: string; vendorName: string }
  | { kind: "money_in"; id: string; title: string; detail: string; when: string; amountMinor: number }
  | { kind: "uncategorized_expense"; id: string; title: string; detail: string; when: string; amountMinor: number };

export type InboxKind = InboxItem["kind"];

/** What the dismissal table stores for each kind of item. */
export const DISMISS_TARGET: Partial<Record<InboxKind, { kind: string; table: string }>> = {
  unreadable: { kind: "unreadable", table: "raw_events" },
  source_flag: { kind: "source_flag", table: "external_refs" },
  deposit_off: { kind: "deposit_off", table: "payouts" },
  deposit_no_bank_line: { kind: "deposit_no_bank_line", table: "payouts" },
  match_suggestion: { kind: "bank_line", table: "bank_transactions" },
  money_out: { kind: "bank_line", table: "bank_transactions" },
  money_in: { kind: "bank_line", table: "bank_transactions" },
};

export const DISMISS_REASONS = {
  not_expense: "Not a business expense",
  transfer: "Transfer between my own accounts",
  owner_draw: "Owner draw or contribution",
  not_income: "Not income (a refund, loan or transfer)",
  looks_right: "Looks right",
  not_needed: "Not needed",
} as const;
export type DismissReason = keyof typeof DISMISS_REASONS;

export interface InboxOptions {
  /** Include bank-line items (the business uses bank or card lines). */
  bank: boolean;
  /** Include deposit items (the business has processor payouts). */
  deposits: boolean;
}

export interface Inbox {
  items: InboxItem[];
  counts: Partial<Record<InboxKind, number>>;
}

const NOT_DISMISSED = (kind: string, idExpr: string) =>
  `NOT EXISTS (SELECT 1 FROM review_dismissals d WHERE d.business_id = $1 AND d.kind = '${kind}' AND d.record_id = ${idExpr} AND d.undone_at IS NULL)`;

export async function loadRules(db: pg.ClientBase, businessId: string): Promise<Rule[]> {
  const { rows } = await db.query(
    `SELECT id, name, priority, conditions, category_id, vendor_party_id, auto_apply
       FROM categorization_rules WHERE business_id = $1 AND active ORDER BY priority, name`,
    [businessId],
  );
  return rows.map(rowToRule).filter((r): r is Rule => r !== null);
}

/** Unmatched, undismissed bank lines, oldest first. Shared by the inbox and auto-apply. */
export async function openBankLines(db: pg.ClientBase, businessId: string, direction: "in" | "out" | "any", limit = LIMIT) {
  const { rows } = await db.query(
    `SELECT t.id, to_char(t.posted_on, 'YYYY-MM-DD') AS posted_on, t.description, t.amount_minor::bigint AS amount,
            t.account_id, a.nickname AS account, t.currency
       FROM bank_transactions t JOIN accounts a ON a.id = t.account_id
      WHERE t.business_id = $1 AND t.voided_at IS NULL
        AND t.matched_payout_id IS NULL AND t.matched_expense_id IS NULL AND t.matched_payment_id IS NULL
        AND ($2 = 'any' OR ($2 = 'in' AND t.amount_minor > 0) OR ($2 = 'out' AND t.amount_minor < 0))
        AND ${NOT_DISMISSED("bank_line", "t.id")}
      ORDER BY t.posted_on, t.created_at, t.id
      LIMIT $3`,
    [businessId, direction, limit],
  );
  return rows.map((r) => ({
    id: r.id as string, postedOn: r.posted_on as string, description: r.description as string, amountMinor: Number(r.amount),
    accountId: r.account_id as string, account: r.account as string, currency: r.currency as string,
  }));
}

export async function loadInbox(db: pg.ClientBase, businessId: string, opts: InboxOptions): Promise<Inbox> {
  // Each kind of item is its own question, so they are all asked in one trip
  // (atOnce), then put in the order the inbox lists them.
  const [conns, unreadable, flags, deposits, dismissedRows, bank, uncategorized] = await atOnce(db, [
    // Connections that stopped working.
    () => db.query(
      `SELECT id, display_name, status, last_sync_error FROM connections
        WHERE business_id = $1 AND (status = 'needs_reauth' OR (status = 'active' AND last_sync_error IS NOT NULL))`,
      [businessId],
    ),
    // Source records the app couldn't turn into ledger entries.
    () => db.query(
      `SELECT DISTINCT ON (r.source, r.external_id) r.id, r.connection_id, r.normalize_error, r.received_at,
              coalesce(c.display_name, 'Manual entry') AS source_name
         FROM raw_events r LEFT JOIN connections c ON c.id = r.connection_id
        WHERE r.business_id = $1 AND r.normalized_at IS NULL AND r.normalize_error IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM raw_events n WHERE n.business_id = r.business_id AND n.source = r.source
                           AND n.external_id = r.external_id AND n.normalized_at IS NOT NULL AND n.received_at > r.received_at)
          AND ${NOT_DISMISSED("unreadable", "r.id")}
        ORDER BY r.source, r.external_id, r.received_at DESC
        LIMIT $2`,
      [businessId, LIMIT],
    ),
    // Records a source asked a person to check.
    () => db.query(
      `SELECT x.id, x.record_table, x.record_id, x.details->>'review' AS review, x.created_at
         FROM external_refs x
        WHERE x.business_id = $1 AND x.details ? 'review' AND ${NOT_DISMISSED("source_flag", "x.id")}
        ORDER BY x.created_at LIMIT $2`,
      [businessId, LIMIT],
    ),
    async () => opts.deposits ? db.query(
      // What each deposit is made of is added up in one pass over the links, not once per deposit.
      `WITH linked AS (${LINKED_TO_PAYOUTS})
       SELECT p.id, to_char(p.arrival_on, 'YYYY-MM-DD') AS arrival_on, p.external_id, p.net_minor::bigint AS net, p.status,
              coalesce(l.linked_count, 0) AS linked,
              (coalesce(l.l_payments, 0) - coalesce(l.l_fees, 0) - coalesce(l.l_refunds, 0))::bigint AS linked_net,
              EXISTS (SELECT 1 FROM bank_transactions t WHERE t.matched_payout_id = p.id AND t.voided_at IS NULL) AS has_bank,
              p.arrival_on < (app.local_date($1, now()) - $2::int) AS overdue
         FROM payouts p LEFT JOIN linked l ON l.payout_id = p.id
        WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.status <> 'failed'
        ORDER BY p.arrival_on LIMIT 500`,
      [businessId, DEPOSIT_GRACE_DAYS],
    ) : null,
    async () => opts.deposits ? db.query(
      `SELECT kind || ':' || record_id AS k FROM review_dismissals
        WHERE business_id = $1 AND kind IN ('deposit_off', 'deposit_no_bank_line') AND undone_at IS NULL`,
      [businessId],
    ) : null,
    async () => opts.bank ? openBankItems(db, businessId) : [],
    // Expenses with a line nobody categorized (for example from a CSV import).
    () => db.query(
      // The uncategorized lines are found once for the business, not once per
      // expense: the planner otherwise re-reads the whole view for each expense,
      // which took seconds with a year of expenses.
      `WITH open AS MATERIALIZED (
         SELECT DISTINCT l.expense_id FROM effective_expense_lines l WHERE l.business_id = $1 AND l.category_id IS NULL
       )
       SELECT e.id, to_char(e.incurred_on, 'YYYY-MM-DD') AS day, e.amount_minor::bigint AS amount,
              coalesce(pa.display_name, 'Expense') AS vendor
         FROM expenses e JOIN open o ON o.expense_id = e.id LEFT JOIN parties pa ON pa.id = e.vendor_party_id
        WHERE e.business_id = $1 AND e.voided_at IS NULL
        ORDER BY e.incurred_on LIMIT $2`,
      [businessId, LIMIT],
    ),
  ]);

  const items: InboxItem[] = [];
  for (const c of conns.rows) {
    items.push({
      kind: "connection_problem", id: c.id,
      title: c.status === "needs_reauth" ? `Reconnect ${c.display_name}` : `${c.display_name} didn't sync`,
      detail: c.status === "needs_reauth"
        ? "Its authorization expired or was revoked. Nothing new comes in until it's reconnected."
        : c.last_sync_error,
    });
  }
  for (const r of unreadable.rows) {
    items.push({
      kind: "unreadable", id: r.id, connectionId: r.connection_id, when: r.received_at.toISOString().slice(0, 10),
      title: `A record from ${r.source_name} couldn't be added`, detail: r.normalize_error,
    });
  }
  const flagTitle: Record<string, string> = {
    payments: "Check a payment", refunds: "Check a refund", payouts: "Check a deposit", bank_transactions: "Check a bank line",
    fees: "Check a fee",
  };
  const flagHref = (t: string, id: string) =>
    t === "payments" ? `payments/${id}` : t === "payouts" ? `deposits/${id}` : t === "expenses" ? `expenses/${id}` : null;
  for (const f of flags.rows) {
    items.push({
      kind: "source_flag", id: f.id, title: flagTitle[f.record_table] ?? "Check a record", detail: f.review,
      href: flagHref(f.record_table, f.record_id), when: f.created_at.toISOString().slice(0, 10),
    });
  }

  if (deposits && dismissedRows) {
    const dismissed = new Set(dismissedRows.rows.map((r) => r.k as string));
    for (const d of deposits.rows) {
      const net = Number(d.net);
      const diff = net - Number(d.linked_net);
      if (d.linked > 0 && diff !== 0 && !dismissed.has(`deposit_off:${d.id}`)) {
        items.push({
          kind: "deposit_off", id: d.id, when: d.arrival_on, differenceMinor: diff,
          title: `Deposit ${d.external_id} doesn't add up`,
          detail: "The payments, fees and refunds linked to it don't come to the amount deposited.",
        });
      }
      if (opts.bank && d.status === "paid" && !d.has_bank && d.overdue && net > 0 && !dismissed.has(`deposit_no_bank_line:${d.id}`)) {
        items.push({
          kind: "deposit_no_bank_line", id: d.id, when: d.arrival_on, amountMinor: net,
          title: `Deposit ${d.external_id} isn't on a bank line yet`,
          detail: "It should have arrived by now. Check the bank feed covers the account it was sent to.",
        });
      }
    }
  }

  items.push(...bank);

  for (const e of uncategorized.rows) {
    items.push({
      kind: "uncategorized_expense", id: e.id, when: e.day, amountMinor: Number(e.amount),
      title: `Pick a category for ${e.vendor}`, detail: "It won't appear in the profit and loss until it has one.",
    });
  }

  const counts: Inbox["counts"] = {};
  for (const i of items) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
  return { items, counts };
}

/** Bank lines nobody has matched or set aside, each with the best next step for it. */
async function openBankItems(db: pg.ClientBase, businessId: string): Promise<InboxItem[]> {
  const [rules, lines] = await atOnce(db, [() => loadRules(db, businessId), () => openBankLines(db, businessId, "any", LIMIT * 2)]);
  // One trip for every line's possible match, not one trip per line.
  const [ai, targets] = await atOnce(db, [
    () => categorySuggestionsFor(db, businessId, lines.filter((t) => t.amountMinor < 0).map((t) => t.id)),
    () => atOnce(db, lines.map((t) => () => suggestMatch(db, businessId, t))),
  ]);
  return lines.map((t, n): InboxItem => {
    const base = { id: t.id, when: t.postedOn, amountMinor: t.amountMinor, detail: `${t.account} · ${t.description}` };
    const target = targets[n];
    if (target) return { ...base, kind: "match_suggestion", target, title: t.amountMinor > 0 ? "Confirm this deposit" : "Confirm this expense" };
    if (t.amountMinor < 0) {
      const rule = firstMatch(rules, { description: t.description, amountMinor: t.amountMinor, accountId: t.accountId });
      return {
        ...base, kind: "money_out", accountId: t.accountId, title: "What was this spending?",
        suggestion: rule ? { ruleId: rule.id, ruleName: rule.name, categoryId: rule.categoryId, vendorPartyId: rule.vendorPartyId } : null,
        aiSuggestion: rule ? null : ai.get(t.id) ?? null,
        phrase: suggestPhrase(t.description), vendorName: suggestVendorName(t.description),
      };
    }
    return { ...base, kind: "money_in", title: "What was this money in?" };
  });
}

/** The single exact match for an open bank line, if there is exactly one. */
async function suggestMatch(
  db: pg.ClientBase, businessId: string, t: { id: string; postedOn: string; amountMinor: number },
): Promise<{ type: "deposit" | "expense"; id: string; label: string } | null> {
  const { rows } =
    t.amountMinor > 0
      ? await db.query(
          `SELECT p.id, 'Deposit ' || p.external_id || ' on ' || to_char(p.arrival_on, 'Mon FMDD') AS label
             FROM payouts p
            WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.net_minor = $2
              AND abs(p.arrival_on - $3::date) <= CASE WHEN p.sold_for_you THEN $5::int ELSE $4::int END
              AND NOT EXISTS (SELECT 1 FROM bank_transactions o WHERE o.matched_payout_id = p.id AND o.voided_at IS NULL)
            LIMIT 2`,
          [businessId, t.amountMinor, t.postedOn, WINDOW_DAYS, STORE_WINDOW_DAYS],
        )
      : await db.query(
          `SELECT e.id, coalesce(pa.display_name, 'Expense') || ' on ' || to_char(e.incurred_on, 'Mon FMDD') AS label
             FROM expenses e LEFT JOIN parties pa ON pa.id = e.vendor_party_id
            WHERE e.business_id = $1 AND e.voided_at IS NULL AND e.amount_minor = $2
              AND e.incurred_on BETWEEN $3::date - $4::int AND $3::date + $4::int
              AND NOT EXISTS (SELECT 1 FROM bank_transactions o WHERE o.matched_expense_id = e.id AND o.voided_at IS NULL)
            LIMIT 2`,
          [businessId, -t.amountMinor, t.postedOn, WINDOW_DAYS],
        );
  // Two candidates is a choice for the bank screen, not a one-tap confirmation.
  return rows.length === 1 ? { type: t.amountMinor > 0 ? "deposit" : "expense", id: rows[0].id, label: rows[0].label } : null;
}

export async function dismiss(db: pg.ClientBase, businessId: string, kind: InboxKind, recordId: string, reason: DismissReason) {
  const target = DISMISS_TARGET[kind];
  if (!target) throw new Error(`Items of kind ${kind} can't be dismissed`);
  await db.query(
    `INSERT INTO review_dismissals (business_id, kind, record_table, record_id, reason)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [businessId, target.kind, target.table, recordId, reason],
  );
  // A suggested category for a line set aside was not right.
  if (target.table === "bank_transactions") await settleCategorySuggestion(db, businessId, recordId, null);
}

export async function undoDismissal(db: pg.ClientBase, businessId: string, dismissalId: string) {
  await db.query("UPDATE review_dismissals SET undone_at = now() WHERE id = $1 AND business_id = $2 AND undone_at IS NULL", [
    dismissalId, businessId,
  ]);
}

/** Recently set-aside items, so a mistake can be undone. */
export async function recentDismissals(db: pg.ClientBase, businessId: string) {
  const { rows } = await db.query(
    `SELECT d.id, d.kind, d.reason, to_char(d.dismissed_at, 'YYYY-MM-DD') AS day,
            CASE d.record_table
              WHEN 'bank_transactions' THEN (SELECT t.description FROM bank_transactions t WHERE t.id = d.record_id)
              WHEN 'payouts' THEN (SELECT 'Deposit ' || p.external_id FROM payouts p WHERE p.id = d.record_id)
              ELSE NULL END AS label,
            CASE d.record_table WHEN 'bank_transactions'
              THEN (SELECT t.amount_minor::bigint FROM bank_transactions t WHERE t.id = d.record_id) END AS amount
       FROM review_dismissals d
      WHERE d.business_id = $1 AND d.undone_at IS NULL
      ORDER BY d.dismissed_at DESC LIMIT 20`,
    [businessId],
  );
  return rows.map((r) => ({
    id: r.id as string, kind: r.kind as string, reason: r.reason as DismissReason, day: r.day as string,
    label: (r.label as string | null) ?? "Item", amountMinor: r.amount === null ? null : Number(r.amount),
  }));
}
