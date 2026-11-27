// Monthly profit and loss, read from the canonical ledger through the
// effective_* views (so user overrides apply and voided rows are excluded).
//
// How amounts are treated follows the business's tax settings, which the
// owner set during onboarding. The report never decides a tax question; it
// shows which settings are still unconfirmed with the preparer.
//
// Phase 1 reports on a cash basis: payments in the month they were received,
// refunds in the month they were given, expenses on their date.

import type pg from "pg";

export interface PnlRow {
  categoryId: string | null;
  name: string;
  amountMinor: number;
  /** Expenses only: full amount before applying business-use %. */
  fullAmountMinor?: number;
}

export interface PnlReport {
  month: string; // YYYY-MM
  currency: string;
  basis: "cash";
  income: PnlRow[];
  expenses: PnlRow[];
  /** Money that passed through but is not income or expense under current settings. */
  notOnPnl: PnlRow[];
  totals: { incomeMinor: number; expensesMinor: number; netMinor: number };
  notes: string[];
  unconfirmedSettings: string[];
}

interface Settings {
  accounting_basis: "cash" | "accrual";
  tips_in_gross_receipts: boolean;
  revenue_presentation: "gross_with_fee_expense" | "net_of_fees";
  sales_tax_in_gross_receipts: boolean;
  apply_business_use_pct: boolean;
  ask_preparer: string[];
  confirmed_by_preparer: Record<string, unknown>;
  currency: string;
  time_zone: string;
}

export type PnlSection = "income" | "expenses" | "notOnPnl";

/** One ledger entry behind a report row, for drill-down. */
export interface PnlEntry {
  section: PnlSection;
  /** Same value as rowKey() of the report row this entry is part of. */
  key: string;
  categoryId: string | null;
  name: string;
  amountMinor: number;
  fullAmountMinor?: number;
  /** Calendar date in the business's time zone, YYYY-MM-DD. */
  date: string;
  description: string;
  source: { type: "payment" | "refund" | "fee" | "expense"; id: string };
}

/** Identifies a report row within its section; use it to ask for the row's entries. */
export function rowKey(row: { categoryId: string | null; name: string }): string {
  return row.categoryId ?? `name:${row.name}`;
}

const LINE_LABELS: Record<string, string> = {
  service: "Service", product: "Product", tip: "Tip", sales_tax: "Sales tax", discount: "Discount",
  gift_card_sale: "Gift card sale", package_sale: "Package sale",
};

interface Loaded {
  s: Settings;
  cats: Map<string, { name: string; type: string; on_pnl: boolean; sort_order: number }>;
  entries: PnlEntry[];
}

// Every entry of the month, already placed in its section and row. The report
// and the drill-down both read from this, so they cannot disagree.
async function load(db: pg.ClientBase, businessId: string, month: string): Promise<Loaded> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("month must be YYYY-MM");
  const start = `${month}-01`;

  const s: Settings = (
    await db.query(
      `SELECT t.*, b.currency, b.time_zone FROM business_tax_settings t JOIN businesses b ON b.id = t.business_id
        WHERE t.business_id = $1`,
      [businessId],
    )
  ).rows[0];
  if (!s) throw new Error("Business not found");

  // Lines received in the month (local time), plus refunds given in the month
  // as negative amounts against the original line's category.
  const lines = await db.query(
    `WITH period AS (
       SELECT ($2::date AT TIME ZONE $3) AS from_ts, (($2::date + interval '1 month') AT TIME ZONE $3) AS to_ts
     )
     SELECT 'payment' AS source_type, l.payment_id AS source_id, l.kind, l.category_id, l.amount_minor::bigint AS amount,
            to_char(l.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD') AS date, pa.display_name AS party, l.occurred_at AS at
       FROM effective_payment_lines l
       JOIN payments p ON p.id = l.payment_id
       LEFT JOIN parties pa ON pa.id = p.party_id, period
      WHERE l.business_id = $1 AND l.status = 'completed'
        AND l.occurred_at >= period.from_ts AND l.occurred_at < period.to_ts
     UNION ALL
     SELECT 'refund', r.id, l.kind, l.category_id, -rl.amount_minor::bigint,
            to_char(r.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD'), pa.display_name, r.occurred_at
       FROM refund_lines rl
       JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
       JOIN effective_payment_lines l ON l.id = rl.payment_line_id
       JOIN payments p ON p.id = l.payment_id
       LEFT JOIN parties pa ON pa.id = p.party_id, period
      WHERE r.business_id = $1 AND rl.voided_at IS NULL
        AND r.occurred_at >= period.from_ts AND r.occurred_at < period.to_ts
      ORDER BY at`,
    [businessId, start, s.time_zone],
  );

  const fees = await db.query(
    `SELECT f.id, f.category_id, f.amount_minor::bigint AS amount, to_char(f.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD') AS date
       FROM effective_fees f
      WHERE f.business_id = $1
        AND f.occurred_at >= ($2::date AT TIME ZONE $3) AND f.occurred_at < (($2::date + interval '1 month') AT TIME ZONE $3)
      ORDER BY f.occurred_at`,
    [businessId, start, s.time_zone],
  );

  // Business share rounds to the nearest cent per line.
  const expenses = await db.query(
    `SELECT e.expense_id, e.category_id, e.amount_minor::bigint AS amount,
            round(e.amount_minor * e.business_use_bps / 10000.0)::bigint AS business_amount,
            to_char(e.incurred_on, 'YYYY-MM-DD') AS date, pa.display_name AS vendor, x.memo
       FROM effective_expense_lines e
       JOIN expenses x ON x.id = e.expense_id
       LEFT JOIN parties pa ON pa.id = x.vendor_party_id
      WHERE e.business_id = $1 AND e.incurred_on >= $2::date AND e.incurred_on < ($2::date + interval '1 month')
      ORDER BY e.incurred_on, x.created_at`,
    [businessId, start],
  );

  const cats: Loaded["cats"] = new Map(
    (await db.query("SELECT id, name, type, on_pnl, sort_order FROM categories WHERE business_id = $1", [businessId])).rows.map(
      (c) => [c.id, c],
    ),
  );
  const catName = (id: string | null) => (id ? cats.get(id)?.name ?? "Unknown category" : "Uncategorized");

  const entries: PnlEntry[] = [];
  const add = (
    section: PnlSection, categoryId: string | null, name: string, amountMinor: number,
    rest: Pick<PnlEntry, "date" | "description" | "source"> & { fullAmountMinor?: number },
  ) => entries.push({ section, key: rowKey({ categoryId, name }), categoryId, name, amountMinor, ...rest });

  for (const r of lines.rows) {
    const amount = Number(r.amount);
    const cat = r.category_id ? cats.get(r.category_id) : undefined;
    const label = LINE_LABELS[r.kind] ?? r.kind;
    const rest = {
      date: r.date,
      description: `${r.source_type === "refund" ? `Refund: ${label.toLowerCase()}` : label}, ${r.party ?? "walk-in"}`,
      source: { type: r.source_type, id: r.source_id },
    };
    if (r.kind === "tip" && s.tips_in_gross_receipts) add("income", null, "Tips (reported as income)", amount, rest);
    else if (r.kind === "sales_tax" && s.sales_tax_in_gross_receipts) add("income", null, "Sales tax collected (in gross receipts)", amount, rest);
    else if (cat?.on_pnl && cat.type === "income") add("income", r.category_id, cat.name, amount, rest);
    else if (!cat) add("income", null, "Uncategorized income", amount, rest);
    else add("notOnPnl", r.category_id, cat.name, amount, rest);
  }
  for (const r of fees.rows) {
    const amount = Number(r.amount);
    const rest = { date: r.date, description: "Processing fee", source: { type: "fee" as const, id: r.id } };
    if (s.revenue_presentation === "net_of_fees") add("income", null, "Less: processing fees", -amount, rest);
    else add("expenses", r.category_id, catName(r.category_id), amount, { ...rest, fullAmountMinor: amount });
  }
  for (const r of expenses.rows) {
    const full = Number(r.amount);
    const shown = s.apply_business_use_pct ? Number(r.business_amount) : full;
    const cat = r.category_id ? cats.get(r.category_id) : undefined;
    const rest = {
      date: r.date,
      description: [r.vendor ?? "No vendor", r.memo].filter(Boolean).join(", "),
      source: { type: "expense" as const, id: r.expense_id },
    };
    if (cat && !cat.on_pnl) add("notOnPnl", r.category_id, cat.name, full, rest);
    else add("expenses", r.category_id, catName(r.category_id), shown, { ...rest, fullAmountMinor: full });
  }
  return { s, cats, entries };
}

/** The entries behind one report row. Must run inside a transaction with the user's RLS context set. */
export async function pnlEntries(db: pg.ClientBase, businessId: string, month: string, section: PnlSection, key: string): Promise<PnlEntry[]> {
  return (await load(db, businessId, month)).entries.filter((e) => e.section === section && e.key === key);
}

/** Must run inside a transaction with the user's RLS context set. */
export async function monthlyPnl(db: pg.ClientBase, businessId: string, month: string): Promise<PnlReport> {
  const { s, cats, entries } = await load(db, businessId, month);
  const income = new Bucket();
  const expense = new Bucket();
  const memo = new Bucket();
  for (const e of entries) (e.section === "income" ? income : e.section === "expenses" ? expense : memo).add(e);

  const order = (rows: PnlRow[]) =>
    rows.sort((a, b) => (cats.get(a.categoryId ?? "")?.sort_order ?? 9999) - (cats.get(b.categoryId ?? "")?.sort_order ?? 9999) || a.name.localeCompare(b.name));
  const incomeRows = order(income.rows());
  const expenseRows = order(expense.rows());
  const incomeMinor = incomeRows.reduce((t, r) => t + r.amountMinor, 0);
  const expensesMinor = expenseRows.reduce((t, r) => t + r.amountMinor, 0);

  const notes: string[] = [];
  if (s.accounting_basis === "accrual") notes.push("Your settings say accrual basis. This report is cash basis until accrual reporting is built.");
  if (s.apply_business_use_pct) notes.push("Expenses show the business-use share; the full amount is shown alongside.");
  const unconfirmed = ["accounting_basis", "tips_in_gross_receipts", "revenue_presentation", "sales_tax_in_gross_receipts", "apply_business_use_pct"]
    .filter((k) => s.ask_preparer.includes(k) || !s.confirmed_by_preparer[k]);

  return {
    month,
    currency: s.currency,
    basis: "cash",
    income: incomeRows,
    expenses: expenseRows,
    notOnPnl: order(memo.rows()),
    totals: { incomeMinor, expensesMinor, netMinor: incomeMinor - expensesMinor },
    notes,
    unconfirmedSettings: unconfirmed,
  };
}

class Bucket {
  private map = new Map<string, PnlRow>();
  add(e: PnlEntry) {
    const row = this.map.get(e.key) ?? { categoryId: e.categoryId, name: e.name, amountMinor: 0 };
    row.amountMinor += e.amountMinor;
    if (e.fullAmountMinor !== undefined) row.fullAmountMinor = (row.fullAmountMinor ?? 0) + e.fullAmountMinor;
    this.map.set(e.key, row);
  }
  rows() {
    return [...this.map.values()];
  }
}
