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

/** Must run inside a transaction with the user's RLS context set. */
export async function monthlyPnl(db: pg.ClientBase, businessId: string, month: string): Promise<PnlReport> {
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
     SELECT l.kind, l.category_id, sum(l.amount_minor)::bigint AS amount
       FROM effective_payment_lines l, period
      WHERE l.business_id = $1 AND l.status = 'completed'
        AND l.occurred_at >= period.from_ts AND l.occurred_at < period.to_ts
      GROUP BY 1, 2
     UNION ALL
     SELECT l.kind, l.category_id, -sum(rl.amount_minor)::bigint
       FROM refund_lines rl
       JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
       JOIN effective_payment_lines l ON l.id = rl.payment_line_id, period
      WHERE r.business_id = $1 AND rl.voided_at IS NULL
        AND r.occurred_at >= period.from_ts AND r.occurred_at < period.to_ts
      GROUP BY 1, 2`,
    [businessId, start, s.time_zone],
  );

  const fees = await db.query(
    `SELECT f.category_id, sum(f.amount_minor)::bigint AS amount
       FROM effective_fees f
      WHERE f.business_id = $1
        AND f.occurred_at >= ($2::date AT TIME ZONE $3) AND f.occurred_at < (($2::date + interval '1 month') AT TIME ZONE $3)
      GROUP BY 1`,
    [businessId, start, s.time_zone],
  );

  // Business share rounds to the nearest cent per line.
  const expenses = await db.query(
    `SELECT e.category_id, sum(e.amount_minor)::bigint AS amount,
            sum(round(e.amount_minor * e.business_use_bps / 10000.0))::bigint AS business_amount
       FROM effective_expense_lines e
      WHERE e.business_id = $1 AND e.incurred_on >= $2::date AND e.incurred_on < ($2::date + interval '1 month')
      GROUP BY 1`,
    [businessId, start],
  );

  const cats = new Map<string, { name: string; type: string; on_pnl: boolean; sort_order: number }>(
    (await db.query("SELECT id, name, type, on_pnl, sort_order FROM categories WHERE business_id = $1", [businessId])).rows.map(
      (c) => [c.id, c],
    ),
  );
  const catName = (id: string | null) => (id ? cats.get(id)?.name ?? "Unknown category" : "Uncategorized");

  const income = new Bucket(catName);
  const expense = new Bucket(catName);
  const memo = new Bucket(catName);

  for (const r of lines.rows) {
    const amount = Number(r.amount);
    const cat = r.category_id ? cats.get(r.category_id) : undefined;
    if (r.kind === "tip" && s.tips_in_gross_receipts) income.add(null, "Tips (reported as income)", amount);
    else if (r.kind === "sales_tax" && s.sales_tax_in_gross_receipts) income.add(null, "Sales tax collected (in gross receipts)", amount);
    else if (cat?.on_pnl && cat.type === "income") income.add(r.category_id, cat.name, amount);
    else if (!cat) income.add(null, "Uncategorized income", amount);
    else memo.add(r.category_id, cat.name, amount);
  }
  for (const r of fees.rows) {
    const amount = Number(r.amount);
    if (s.revenue_presentation === "net_of_fees") income.add(null, "Less: processing fees", -amount);
    else expense.add(r.category_id, catName(r.category_id), amount, amount);
  }
  for (const r of expenses.rows) {
    const full = Number(r.amount);
    const shown = s.apply_business_use_pct ? Number(r.business_amount) : full;
    const cat = r.category_id ? cats.get(r.category_id) : undefined;
    if (cat && !cat.on_pnl) memo.add(r.category_id, cat.name, full);
    else expense.add(r.category_id, catName(r.category_id), shown, full);
  }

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
  constructor(private readonly name: (id: string | null) => string) {}
  add(categoryId: string | null, name: string, amount: number, full?: number) {
    const k = categoryId ?? `name:${name}`;
    const row = this.map.get(k) ?? { categoryId, name: categoryId ? this.name(categoryId) : name, amountMinor: 0 };
    row.amountMinor += amount;
    if (full !== undefined) row.fullAmountMinor = (row.fullAmountMinor ?? 0) + full;
    this.map.set(k, row);
  }
  rows() {
    return [...this.map.values()];
  }
}
