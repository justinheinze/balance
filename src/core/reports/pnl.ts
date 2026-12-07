// Monthly profit and loss, read from the canonical ledger through the
// effective_* views (so user overrides apply and voided rows are excluded).
//
// How amounts are treated follows the business's tax settings, which the
// owner set during onboarding. The report never decides a tax question; it
// shows which settings are still unconfirmed with the preparer.
//
// Payments count in the period they were received, refunds in the period
// they were given, expenses on their date. Any period works (see
// period.ts); monthlyPnl is the one-month shorthand.
//
// Cash or accrual follows the business's setting, and changes one thing:
// when gift cards, packages and memberships count as income.
//   Cash:    when they're sold. What's later paid with a gift card isn't
//            counted again, and package sessions used add nothing.
//   Accrual: when they're used. The sale is held as owed to the client; a
//            service paid with a gift card counts then, a package session
//            counts its share of the price when it's used, and a balance the
//            owner records as expired counts when it's recorded.

import type pg from "pg";

export interface PnlRow {
  categoryId: string | null;
  name: string;
  amountMinor: number;
  /** Expenses only: full amount before applying business-use %. */
  fullAmountMinor?: number;
}

export interface DateRange {
  /** First day, YYYY-MM-DD. */
  from: string;
  /** Day after the last day, YYYY-MM-DD. */
  to: string;
}

export interface PnlReport {
  from: string;
  to: string;
  currency: string;
  basis: "cash" | "accrual";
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
  sells_gift_cards: boolean | null;
  sells_packages: boolean | null;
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
  source: { type: "payment" | "refund" | "fee" | "expense" | "redemption" | "adjustment"; id: string };
}

/** Identifies a report row within its section; use it to ask for the row's entries. */
export function rowKey(row: { categoryId: string | null; name: string }): string {
  return row.categoryId ?? `name:${row.name}`;
}

const LINE_LABELS: Record<string, string> = {
  service: "Service", product: "Product", tip: "Tip", sales_tax: "Sales tax", discount: "Discount",
  gift_card_sale: "Gift card sale", package_sale: "Package sale", room_rent: "Room rent",
  digital_sale: "App or software sale", in_app_purchase: "In-app purchase", subscription: "Subscription", store_tax: "Tax the store collected",
};

export interface Loaded {
  s: Settings;
  cats: Map<string, { name: string; type: string; on_pnl: boolean; sort_order: number; tax_line_code: string | null; tax_line_label: string | null; tax_line_is_placeholder: boolean }>;
  entries: PnlEntry[];
}

function monthRange(month: string): DateRange {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("month must be YYYY-MM");
  const [y, m] = month.split("-").map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { from: `${month}-01`, to: next };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Every entry of the period, already placed in its section and row. The report
// and the drill-down both read from this, so they cannot disagree.
async function load(db: pg.ClientBase, businessId: string, range: DateRange): Promise<Loaded> {
  if (!ISO_DATE.test(range.from) || !ISO_DATE.test(range.to) || range.to <= range.from) throw new Error("range must be YYYY-MM-DD with to after from");

  const s: Settings = (
    await db.query(
      `SELECT t.*, b.currency, b.time_zone, p.sells_gift_cards, p.sells_packages
         FROM business_tax_settings t JOIN businesses b ON b.id = t.business_id
         LEFT JOIN business_profiles p ON p.business_id = t.business_id
        WHERE t.business_id = $1`,
      [businessId],
    )
  ).rows[0];
  if (!s) throw new Error("Business not found");

  // Lines received in the period (local time), plus refunds given in the period
  // as negative amounts against the original line's category.
  const lines = await db.query(
    `WITH period AS (
       SELECT ($2::date AT TIME ZONE $3) AS from_ts, ($4::date AT TIME ZONE $3) AS to_ts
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
    [businessId, range.from, s.time_zone, range.to],
  );

  const fees = await db.query(
    `SELECT f.id, f.category_id, f.amount_minor::bigint AS amount, to_char(f.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD') AS date
       FROM effective_fees f
      WHERE f.business_id = $1
        AND f.occurred_at >= ($2::date AT TIME ZONE $3) AND f.occurred_at < ($4::date AT TIME ZONE $3)
      ORDER BY f.occurred_at`,
    [businessId, range.from, s.time_zone, range.to],
  );

  // Business share rounds to the nearest cent per line.
  const expenses = await db.query(
    `SELECT e.expense_id, e.category_id, e.amount_minor::bigint AS amount,
            round(e.amount_minor * e.business_use_bps / 10000.0)::bigint AS business_amount,
            to_char(e.incurred_on, 'YYYY-MM-DD') AS date, pa.display_name AS vendor, x.memo
       FROM effective_expense_lines e
       JOIN expenses x ON x.id = e.expense_id
       LEFT JOIN parties pa ON pa.id = x.vendor_party_id
      WHERE e.business_id = $1 AND e.incurred_on >= $2::date AND e.incurred_on < $3::date
      ORDER BY e.incurred_on, x.created_at`,
    [businessId, range.from, range.to],
  );

  const cats: Loaded["cats"] = new Map(
    (await db.query(
      "SELECT id, name, type, on_pnl, sort_order, tax_line_code, tax_line_label, tax_line_is_placeholder FROM categories WHERE business_id = $1",
      [businessId],
    )).rows.map(
      (c) => [c.id, c],
    ),
  );
  // When collected sales tax counts in gross receipts, paying it to the state
  // is deducted; otherwise both stay off the P&L as a liability.
  const salesTaxCategory: string | null = (await db.query(
    "SELECT category_id FROM category_defaults WHERE business_id = $1 AND purpose = 'payment_line:sales_tax'",
    [businessId],
  )).rows[0]?.category_id ?? null;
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
    const deferred = (r.kind === "gift_card_sale" || r.kind === "package_sale") && (!cat || cat.type === "liability");
    if (deferred && s.accounting_basis === "cash")
      add("income", null, r.kind === "gift_card_sale" ? "Gift cards sold" : "Packages and memberships sold", amount, rest);
    else if (r.kind === "tip" && s.tips_in_gross_receipts) add("income", null, "Tips (reported as income)", amount, rest);
    else if (r.kind === "sales_tax" && s.sales_tax_in_gross_receipts) add("income", null, "Sales tax collected (in gross receipts)", amount, rest);
    else if (cat?.on_pnl && cat.type === "income") add("income", r.category_id, cat.name, amount, rest);
    else if (!cat) add("income", null, "Uncategorized income", amount, rest);
    else add("notOnPnl", r.category_id, cat.name, amount, rest);
  }
  if (s.accounting_basis === "cash") {
    // Counted when the card was sold, so not again when it's spent. Money
    // refunded back onto a card reverses that.
    const gc = await db.query(
      `SELECT 'payment' AS source_type, p.id AS source_id, -t.amount_minor::bigint AS amount,
              to_char(p.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD') AS date, pa.display_name AS party, p.occurred_at AS at
         FROM payment_tenders t JOIN payments p ON p.id = t.payment_id
         LEFT JOIN parties pa ON pa.id = p.party_id
        WHERE t.business_id = $1 AND t.tender = 'gift_card' AND t.voided_at IS NULL AND p.voided_at IS NULL AND p.status = 'completed'
          AND p.occurred_at >= ($2::date AT TIME ZONE $3) AND p.occurred_at < ($4::date AT TIME ZONE $3)
       UNION ALL
       SELECT 'refund', r.id, r.amount_minor::bigint, to_char(r.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD'), pa.display_name, r.occurred_at
         FROM refunds r JOIN payments p ON p.id = r.payment_id LEFT JOIN parties pa ON pa.id = p.party_id
        WHERE r.business_id = $1 AND r.voided_at IS NULL AND r.tender = 'gift_card'
          AND r.occurred_at >= ($2::date AT TIME ZONE $3) AND r.occurred_at < ($4::date AT TIME ZONE $3)
        ORDER BY at`,
      [businessId, range.from, s.time_zone, range.to],
    );
    for (const r of gc.rows) {
      add("income", null, "Less: paid with gift cards (counted when sold)", Number(r.amount), {
        date: r.date, description: `${r.source_type === "refund" ? "Refunded to a gift card" : "Paid with a gift card"}, ${r.party ?? "walk-in"}`,
        source: { type: r.source_type, id: r.source_id },
      });
    }
  } else {
    const used = await db.query(
      `SELECT pr.id, cp.id AS package_id, pr.category_id, pr.value_minor::bigint AS amount, pr.sessions, cp.name,
              to_char(pr.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD') AS date, pa.display_name AS party
         FROM package_redemptions pr JOIN client_packages cp ON cp.id = pr.client_package_id
         LEFT JOIN parties pa ON pa.id = cp.party_id
        WHERE pr.business_id = $1 AND pr.voided_at IS NULL
          AND pr.occurred_at >= ($2::date AT TIME ZONE $3) AND pr.occurred_at < ($4::date AT TIME ZONE $3)
        ORDER BY pr.occurred_at`,
      [businessId, range.from, s.time_zone, range.to],
    );
    for (const r of used.rows) {
      const cat = r.category_id ? cats.get(r.category_id) : undefined;
      const rest = {
        date: r.date, description: `${r.sessions === 1 ? "Session" : `${r.sessions} sessions`} used: ${r.name}, ${r.party ?? "no client"}`,
        source: { type: "redemption" as const, id: r.package_id },
      };
      if (cat) add("income", r.category_id, cat.name, Number(r.amount), rest);
      else add("income", null, "Package sessions used", Number(r.amount), rest);
    }
    const expired = await db.query(
      `SELECT a.id, a.kind, -a.amount_minor::bigint AS amount, to_char(a.occurred_on, 'YYYY-MM-DD') AS date, a.note
         FROM liability_adjustments a
        WHERE a.business_id = $1 AND a.voided_at IS NULL AND a.reason = 'expired'
          AND a.occurred_on >= $2::date AND a.occurred_on < $3::date
        ORDER BY a.occurred_on`,
      [businessId, range.from, range.to],
    );
    for (const r of expired.rows) {
      add("income", null, "Expired gift cards and packages", Number(r.amount), {
        date: r.date, description: [r.kind === "gift_card" ? "Gift card balance expired" : "Package balance expired", r.note].filter(Boolean).join(", "),
        source: { type: "adjustment", id: r.id },
      });
    }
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
    if (s.sales_tax_in_gross_receipts && salesTaxCategory && r.category_id === salesTaxCategory)
      add("expenses", null, "Sales tax paid (deducted from gross receipts)", full, { ...rest, fullAmountMinor: full });
    else if (cat && !cat.on_pnl) add("notOnPnl", r.category_id, cat.name, full, rest);
    else add("expenses", r.category_id, catName(r.category_id), shown, { ...rest, fullAmountMinor: full });
  }
  return { s, cats, entries };
}

/** The entries behind one report row, for a month (YYYY-MM) or a date range. Must run inside a transaction with the user's RLS context set. */
export async function pnlEntries(db: pg.ClientBase, businessId: string, period: string | DateRange, section: PnlSection, key: string): Promise<PnlEntry[]> {
  const range = typeof period === "string" ? monthRange(period) : period;
  return (await load(db, businessId, range)).entries.filter((e) => e.section === section && e.key === key);
}

/** Every entry of the period, placed in its section and row. For reports built on the P&L (tax lines, estimates). */
export async function pnlLedger(db: pg.ClientBase, businessId: string, range: DateRange) {
  return load(db, businessId, range);
}

/** One month. Must run inside a transaction with the user's RLS context set. */
export async function monthlyPnl(db: pg.ClientBase, businessId: string, month: string): Promise<PnlReport> {
  return pnlReport(db, businessId, monthRange(month));
}

/** Any period. Must run inside a transaction with the user's RLS context set. */
export async function pnlReport(db: pg.ClientBase, businessId: string, range: DateRange): Promise<PnlReport> {
  const { s, cats, entries } = await load(db, businessId, range);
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
  // Only a business that sells gift cards or packages (or hasn't said) needs to know when they count.
  const prepaid = s.sells_gift_cards !== false || s.sells_packages !== false;
  notes.push(s.accounting_basis === "accrual"
    ? prepaid ? "Accrual basis: gift cards and packages count as income when they're used." : "Accrual basis."
    : prepaid ? "Cash basis: gift cards and packages count as income when they're sold." : "Cash basis: income counts when it's received.");
  if (s.apply_business_use_pct) notes.push("Expenses show the business-use share; the full amount is shown alongside.");
  const unconfirmed = ["accounting_basis", "tips_in_gross_receipts", "revenue_presentation", "sales_tax_in_gross_receipts", "apply_business_use_pct"]
    .filter((k) => s.ask_preparer.includes(k) || !s.confirmed_by_preparer[k]);

  return {
    from: range.from,
    to: range.to,
    currency: s.currency,
    basis: s.accounting_basis,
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
