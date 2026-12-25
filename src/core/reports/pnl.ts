// Monthly profit and loss, read from the canonical ledger through the
// effective_* views (so user overrides apply and voided rows are excluded).
//
// How amounts are treated follows the business's tax settings, which the
// owner set during onboarding. The report never decides a tax question; it
// shows which settings are still unconfirmed with the preparer.
//
// Payments count in the period they were received, refunds in the period
// they were given, expenses on their date. Money an app store or reseller
// collected for the business is the exception on a cash basis: the sales,
// refunds and what the store kept all count on the date their payout
// arrives, because that's when the business received anything. Any period works (see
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
//
// Invoices follow the same setting. On cash they add nothing of their own:
// the payments against them count when they come in. On accrual an issued
// invoice counts on the day it was issued, the payments against it are held
// off the P&L (they settle what the client owed), and a balance the owner
// writes off as never coming is listed as an expense on that day.
//
// A journal entry posted by hand (src/core/journal.ts) counts on its date,
// on either basis, for each of its lines on an income or expense category.

import type pg from "pg";
import { onlyThroughStores } from "../sources";
import { isSellingType } from "../business-types";
import { spreadSteps, type SpreadStep } from "./spread";
import { costOfItemsLeaving } from "../items";
import { atOnce } from "../ahead";

/** The answer to a question that did not need asking. */
const NONE: Pick<pg.QueryResult, "rows"> = { rows: [] };

/** On accrual, the held row for payments against invoices: the invoice was counted when it was issued. */
export const INVOICE_PAYMENTS = "Paid on invoices (counted when invoiced)";
/** On accrual, the expense row for invoices written off as never to be paid. */
export const WRITTEN_OFF = "Unpaid invoices written off";

/** The held row for the owner's own things sold on a business account, and the fees on them. */
export const PERSONAL_SALES = "Personal things sold (not business income)";
/** The expense row for items that left the inventory, when the business has no cost of goods category. */
export const COST_OF_ITEMS = "Cost of items sold";

/** The held row for sales counted a month at a time: what isn't counted yet. */
export const PAID_AHEAD = "Paid ahead by subscribers";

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
  /** What the "held, not income or expense" section can hold for this business, in plain words. */
  heldNote: string;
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
  business_type: string | null;
  payment_channels: string[] | null;
  collects_sales_tax: boolean | null;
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
  source: { type: "payment" | "refund" | "fee" | "expense" | "redemption" | "adjustment" | "invoice" | "item" | "journal"; id: string };
}

/** Identifies a report row within its section; use it to ask for the row's entries. */
export function rowKey(row: { categoryId: string | null; name: string }): string {
  return row.categoryId ?? `name:${row.name}`;
}

const LINE_LABELS: Record<string, string> = {
  service: "Service", product: "Product", tip: "Tip", sales_tax: "Sales tax", discount: "Discount",
  gift_card_sale: "Gift card sale", package_sale: "Package sale", room_rent: "Room rent",
  digital_sale: "App or software sale", in_app_purchase: "In-app purchase", subscription: "Subscription", store_tax: "Tax the store collected",
  shipping: "Shipping charged", royalty: "Royalty",
};

export interface Loaded {
  /** True when a sale in the period is being counted a month at a time. */
  spread: boolean;
  /** True when an invoice in the period counts on its issue date (accrual). */
  invoices?: boolean;
  s: Settings & { has_store_sales: boolean };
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

  const s: Settings & { has_store_sales: boolean } = (
    await db.query(
      `SELECT t.*, b.currency, b.time_zone, p.sells_gift_cards, p.sells_packages, p.business_type::text, p.payment_channels, p.collects_sales_tax,
                EXISTS (SELECT 1 FROM payments x WHERE x.business_id = t.business_id AND x.sold_for_you AND x.voided_at IS NULL) AS has_store_sales
         FROM business_tax_settings t JOIN businesses b ON b.id = t.business_id
         LEFT JOIN business_profiles p ON p.business_id = t.business_id
        WHERE t.business_id = $1`,
      [businessId],
    )
  ).rows[0];
  if (!s) throw new Error("Business not found");

  // Lines received in the period (local time), plus refunds given in the period
  // as negative amounts against the original line's category. On a cash basis,
  // money a store or reseller collected for the business counts when its payout
  // arrives (and not at all until then), so it's dated by that payout instead.
  const cashDeposit = s.accounting_basis === "cash";
  const accrual = s.accounting_basis === "accrual";
  // The rest of what the report is built from is asked for at once: none of
  // it waits on another answer, only on the settings above. The answers are
  // then worked through in the same order as ever.
  const [lines, fees, expenses, catRows, salesTaxRows, spreadRows, inv, off, gc, used, expired, cogsRows, leaving, posted] = await atOnce(db, [
    () => db.query(
      `WITH period AS (
         SELECT ($2::date::timestamp AT TIME ZONE $3) AS from_ts, ($4::date::timestamp AT TIME ZONE $3) AS to_ts
       ),
       paid AS (
         SELECT i.payment_id, i.refund_id, min(o.arrival_on) AS arrival_on
           FROM payout_items i JOIN payouts o ON o.id = i.payout_id
          WHERE i.business_id = $1 AND o.voided_at IS NULL AND o.status <> 'failed'
          GROUP BY i.payment_id, i.refund_id
       ),
       dated AS (
         SELECT 'payment' AS source_type, l.payment_id AS source_id, l.kind, l.category_id, l.amount_minor::bigint AS amount, l.term_months,
                CASE WHEN $5 AND p.sold_for_you
                     THEN (SELECT min(x.arrival_on) FROM paid x WHERE x.payment_id = p.id)
                     ELSE (l.occurred_at AT TIME ZONE $3)::date END AS day,
                pa.display_name AS party, l.occurred_at AS at,
                EXISTS (SELECT 1 FROM invoice_payments ip WHERE ip.payment_id = p.id AND ip.voided_at IS NULL) AS invoiced, p.personal
           FROM effective_payment_lines l
           JOIN payments p ON p.id = l.payment_id
           LEFT JOIN parties pa ON pa.id = p.party_id, period
          WHERE l.business_id = $1 AND l.status = 'completed'
            AND (($5 AND p.sold_for_you) OR (l.occurred_at >= period.from_ts AND l.occurred_at < period.to_ts))
         UNION ALL
         SELECT 'refund', r.id, l.kind, l.category_id, -rl.amount_minor::bigint, l.term_months,
                CASE WHEN $5 AND p.sold_for_you
                     THEN coalesce((SELECT min(x.arrival_on) FROM paid x WHERE x.refund_id = r.id),
                                   (SELECT min(x.arrival_on) FROM paid x WHERE x.payment_id = p.id))
                     ELSE (r.occurred_at AT TIME ZONE $3)::date END,
                pa.display_name, r.occurred_at,
                EXISTS (SELECT 1 FROM invoice_payments ip WHERE ip.payment_id = p.id AND ip.voided_at IS NULL), p.personal
           FROM refund_lines rl
           JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
           JOIN effective_payment_lines l ON l.id = rl.payment_line_id
           JOIN payments p ON p.id = l.payment_id
           LEFT JOIN parties pa ON pa.id = p.party_id, period
          WHERE r.business_id = $1 AND rl.voided_at IS NULL
            AND (($5 AND p.sold_for_you) OR (r.occurred_at >= period.from_ts AND r.occurred_at < period.to_ts))
       )
       SELECT source_type, source_id, kind, category_id, amount, term_months, to_char(day, 'YYYY-MM-DD') AS date, party, at, invoiced, personal
         FROM dated
        WHERE day >= $2::date AND day < $4::date
        ORDER BY day, at`,
      [businessId, range.from, s.time_zone, range.to, cashDeposit],
    ),
    () => db.query(
      `WITH dated AS (
         SELECT f.id, f.category_id, f.amount_minor::bigint AS amount, f.occurred_at,
                coalesce(p.sold_for_you, false) OR coalesce(o.sold_for_you, false) AS sold_for_you, coalesce(p.personal, false) AS personal,
                CASE WHEN $5 AND (coalesce(p.sold_for_you, false) OR coalesce(o.sold_for_you, false))
                     THEN CASE WHEN o.voided_at IS NULL AND o.status <> 'failed' THEN o.arrival_on END
                     ELSE (f.occurred_at AT TIME ZONE $3)::date END AS day
           FROM effective_fees f
           LEFT JOIN payments p ON p.id = f.payment_id
           LEFT JOIN payouts o ON o.id = f.payout_id
          WHERE f.business_id = $1
            AND (($5 AND (coalesce(p.sold_for_you, false) OR coalesce(o.sold_for_you, false)))
                 OR (f.occurred_at >= ($2::date::timestamp AT TIME ZONE $3) AND f.occurred_at < ($4::date::timestamp AT TIME ZONE $3)))
       )
       SELECT id, category_id, amount, sold_for_you, personal, to_char(day, 'YYYY-MM-DD') AS date
         FROM dated
        WHERE day >= $2::date AND day < $4::date
        ORDER BY day, occurred_at`,
      [businessId, range.from, s.time_zone, range.to, cashDeposit],
    ),
    // Business share rounds to the nearest cent per line.
    () => db.query(
      `SELECT e.expense_id, e.category_id, e.amount_minor::bigint AS amount,
              round(e.amount_minor * e.business_use_bps / 10000.0)::bigint AS business_amount,
              to_char(e.incurred_on, 'YYYY-MM-DD') AS date, pa.display_name AS vendor, x.memo
         FROM effective_expense_lines e
         JOIN expenses x ON x.id = e.expense_id
         LEFT JOIN parties pa ON pa.id = x.vendor_party_id
        WHERE e.business_id = $1 AND e.incurred_on >= $2::date AND e.incurred_on < $3::date
        ORDER BY e.incurred_on, x.created_at`,
      [businessId, range.from, range.to],
    ),
    () => db.query("SELECT id, name, type, on_pnl, sort_order, tax_line_code, tax_line_label, tax_line_is_placeholder FROM categories WHERE business_id = $1", [businessId]),
    () => db.query("SELECT category_id FROM category_defaults WHERE business_id = $1 AND purpose = 'payment_line:sales_tax'", [businessId]),
    async () => (accrual ? spreadLines(db, businessId, s.time_zone, range.to) : []),
    async () => (accrual ? db.query(
      `SELECT i.id, i.number, to_char(i.issued_on, 'YYYY-MM-DD') AS date, pa.display_name AS party, l.kind::text AS kind, l.category_id,
              l.amount_minor::bigint AS amount, l.position
         FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id JOIN parties pa ON pa.id = i.party_id
        WHERE i.business_id = $1 AND i.issued_at IS NOT NULL AND i.voided_at IS NULL AND i.issued_on >= $2::date AND i.issued_on < $3::date
       UNION ALL
       SELECT i.id, i.number, to_char(i.issued_on, 'YYYY-MM-DD'), pa.display_name, 'sales_tax', NULL, i.tax_minor::bigint, 10000
         FROM invoices i JOIN parties pa ON pa.id = i.party_id
        WHERE i.business_id = $1 AND i.issued_at IS NOT NULL AND i.voided_at IS NULL AND i.tax_minor > 0 AND i.issued_on >= $2::date AND i.issued_on < $3::date
        ORDER BY date, number, position`,
      [businessId, range.from, range.to],
    ) : NONE),
    async () => (accrual ? db.query(
      `SELECT i.id, i.number, to_char(i.written_off_on, 'YYYY-MM-DD') AS date, pa.display_name AS party, i.written_off_minor::bigint AS amount, i.write_off_note
         FROM invoices i JOIN parties pa ON pa.id = i.party_id
        WHERE i.business_id = $1 AND i.issued_at IS NOT NULL AND i.voided_at IS NULL AND i.written_off_on >= $2::date AND i.written_off_on < $3::date
        ORDER BY i.written_off_on, i.number`,
      [businessId, range.from, range.to],
    ) : NONE),
    async () => (cashDeposit ? db.query(
      `SELECT 'payment' AS source_type, p.id AS source_id, -t.amount_minor::bigint AS amount,
              to_char(p.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD') AS date, pa.display_name AS party, p.occurred_at AS at
         FROM payment_tenders t JOIN payments p ON p.id = t.payment_id
         LEFT JOIN parties pa ON pa.id = p.party_id
        WHERE t.business_id = $1 AND t.tender = 'gift_card' AND t.voided_at IS NULL AND p.voided_at IS NULL AND p.status = 'completed'
          AND p.occurred_at >= ($2::date::timestamp AT TIME ZONE $3) AND p.occurred_at < ($4::date::timestamp AT TIME ZONE $3)
       UNION ALL
       SELECT 'refund', r.id, r.amount_minor::bigint, to_char(r.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD'), pa.display_name, r.occurred_at
         FROM refunds r JOIN payments p ON p.id = r.payment_id LEFT JOIN parties pa ON pa.id = p.party_id
        WHERE r.business_id = $1 AND r.voided_at IS NULL AND r.tender = 'gift_card'
          AND r.occurred_at >= ($2::date::timestamp AT TIME ZONE $3) AND r.occurred_at < ($4::date::timestamp AT TIME ZONE $3)
        ORDER BY at`,
      [businessId, range.from, s.time_zone, range.to],
    ) : NONE),
    async () => (!cashDeposit ? db.query(
      `SELECT pr.id, cp.id AS package_id, pr.category_id, pr.value_minor::bigint AS amount, pr.sessions, cp.name,
              to_char(pr.occurred_at AT TIME ZONE $3, 'YYYY-MM-DD') AS date, pa.display_name AS party
         FROM package_redemptions pr JOIN client_packages cp ON cp.id = pr.client_package_id
         LEFT JOIN parties pa ON pa.id = cp.party_id
        WHERE pr.business_id = $1 AND pr.voided_at IS NULL
          AND pr.occurred_at >= ($2::date::timestamp AT TIME ZONE $3) AND pr.occurred_at < ($4::date::timestamp AT TIME ZONE $3)
        ORDER BY pr.occurred_at`,
      [businessId, range.from, s.time_zone, range.to],
    ) : NONE),
    async () => (!cashDeposit ? db.query(
      `SELECT a.id, a.kind, -a.amount_minor::bigint AS amount, to_char(a.occurred_on, 'YYYY-MM-DD') AS date, a.note
         FROM liability_adjustments a
        WHERE a.business_id = $1 AND a.voided_at IS NULL AND a.reason = 'expired'
          AND a.occurred_on >= $2::date AND a.occurred_on < $3::date
        ORDER BY a.occurred_on`,
      [businessId, range.from, range.to],
    ) : NONE),
    () => db.query("SELECT id FROM categories WHERE business_id = $1 AND template_key = 'cogs_retail' AND archived_at IS NULL", [businessId]),
    () => costOfItemsLeaving(db, businessId, range.from, range.to),
    // Lines posted by hand to an income or expense category. Whoever can't read the journal gets none.
    () => db.query(
      `SELECT e.id, to_char(e.entry_on, 'YYYY-MM-DD') AS date, e.memo, l.note, l.category_id, c.type::text AS type,
              l.debit_minor::bigint AS debit, l.credit_minor::bigint AS credit
         FROM journal_entries e
         JOIN journal_lines l ON l.entry_id = e.id
         JOIN categories c ON c.id = l.category_id
        WHERE e.business_id = $1 AND e.voided_at IS NULL AND e.entry_on >= $2::date AND e.entry_on < $3::date
          AND c.on_pnl AND c.type IN ('income', 'expense')
        ORDER BY e.entry_on, e.created_at, e.id, l.position`,
      [businessId, range.from, range.to],
    ),
  ]);

  const cats: Loaded["cats"] = new Map(catRows.rows.map((c) => [c.id, c]));
  // When collected sales tax counts in gross receipts, paying it to the state
  // is deducted; otherwise both stay off the P&L as a liability.
  const salesTaxCategory: string | null = salesTaxRows.rows[0]?.category_id ?? null;
  const catName = (id: string | null) => (id ? cats.get(id)?.name ?? "Unknown category" : "Uncategorized");

  const entries: PnlEntry[] = [];
  const add = (
    section: PnlSection, categoryId: string | null, name: string, amountMinor: number,
    rest: Pick<PnlEntry, "date" | "description" | "source"> & { fullAmountMinor?: number },
  ) => entries.push({ section, key: rowKey({ categoryId, name }), categoryId, name, amountMinor, ...rest });

  // On accrual, an income line that pays for several months counts a month at a time.
  const spreads = (term: unknown, cat: { on_pnl: boolean; type: string } | undefined) =>
    s.accounting_basis === "accrual" && Number(term) >= 2 && Boolean(cat?.on_pnl) && cat?.type === "income";
  let spread = false;
  if (s.accounting_basis === "accrual") {
    for (const l of spreadRows) {
      const cat = l.categoryId ? cats.get(l.categoryId) : undefined;
      if (!spreads(l.months, cat)) continue;
      const label = LINE_LABELS[l.kind] ?? l.kind;
      for (const st of l.steps) {
        if (st.date < range.from || st.date >= range.to) continue;
        spread = true;
        const source = st.kind === "refund" ? { type: "refund" as const, id: st.refundId! } : { type: "payment" as const, id: l.paymentId };
        const what = st.kind === "refund" ? `Refund: ${label.toLowerCase()}, ${st.month} of ${l.months} months counted` : `${label}, month ${st.month} of ${l.months}`;
        const rest = { date: st.date, description: `${what}, ${l.party ?? "walk-in"}`, source };
        if (st.earnedMinor !== 0) add("income", l.categoryId, cat!.name, st.earnedMinor, rest);
        if (st.heldMinor !== 0) add("notOnPnl", null, PAID_AHEAD, st.heldMinor, rest);
      }
    }
  }

  for (const r of lines.rows) {
    const amount = Number(r.amount);
    const cat = r.category_id ? cats.get(r.category_id) : undefined;
    const label = LINE_LABELS[r.kind] ?? r.kind;
    const rest = {
      date: r.date,
      description: `${r.source_type === "refund" ? `Refund: ${label.toLowerCase()}` : label}, ${r.party ?? "walk-in"}`,
      source: { type: r.source_type, id: r.source_id },
    };
    // The owner's own things, sold on a business account: not business income.
    if (r.personal) {
      add("notOnPnl", null, PERSONAL_SALES, amount, rest);
      continue;
    }
    // On accrual the invoice was counted when it was issued; its payments settle what was owed.
    if (s.accounting_basis === "accrual" && r.invoiced) {
      add("notOnPnl", null, INVOICE_PAYMENTS, amount, rest);
      continue;
    }
    // Counted a month at a time below, not on the day it was sold.
    if (spreads(r.term_months, cat)) continue;
    saleLine(r.kind, r.category_id, amount, rest);
  }
  function saleLine(kind: string, categoryId: string | null, amount: number, rest: Pick<PnlEntry, "date" | "description" | "source">) {
    const r = { kind, category_id: categoryId };
    const cat = categoryId ? cats.get(categoryId) : undefined;
    const deferred = (r.kind === "gift_card_sale" || r.kind === "package_sale") && (!cat || cat.type === "liability");
    if (deferred && s.accounting_basis === "cash")
      add("income", null, r.kind === "gift_card_sale" ? "Gift cards sold" : "Packages and memberships sold", amount, rest);
    else if (r.kind === "tip" && s.tips_in_gross_receipts) add("income", null, "Tips (reported as income)", amount, rest);
    else if (r.kind === "sales_tax" && s.sales_tax_in_gross_receipts) add("income", null, "Sales tax collected (in gross receipts)", amount, rest);
    else if (cat?.on_pnl && cat.type === "income") add("income", r.category_id, cat.name, amount, rest);
    else if (!cat) add("income", null, "Uncategorized income", amount, rest);
    else add("notOnPnl", r.category_id, cat.name, amount, rest);
  }
  let invoiced = false;
  if (s.accounting_basis === "accrual") {
    // Issued invoices count on the day they were issued: each line, and the sales tax.
    for (const r of inv.rows) {
      invoiced = true;
      const amount = Number(r.amount);
      if (amount === 0) continue;
      const rest = { date: r.date, description: `Invoice ${r.number}: ${(LINE_LABELS[r.kind] ?? r.kind).toLowerCase()}, ${r.party}`, source: { type: "invoice" as const, id: r.id } };
      saleLine(r.kind, r.kind === "sales_tax" ? salesTaxCategory : r.category_id, amount, rest);
    }
    for (const r of off.rows) {
      invoiced = true;
      const amount = Number(r.amount);
      add("expenses", null, WRITTEN_OFF, amount, {
        date: r.date, description: [`Invoice ${r.number}, ${r.party}`, r.write_off_note].filter(Boolean).join(", "),
        source: { type: "invoice", id: r.id }, fullAmountMinor: amount,
      });
    }
  }
  if (s.accounting_basis === "cash") {
    // Counted when the card was sold, so not again when it's spent. Money
    // refunded back onto a card reverses that.
    for (const r of gc.rows) {
      add("income", null, "Less: paid with gift cards (counted when sold)", Number(r.amount), {
        date: r.date, description: `${r.source_type === "refund" ? "Refunded to a gift card" : "Paid with a gift card"}, ${r.party ?? "walk-in"}`,
        source: { type: r.source_type, id: r.source_id },
      });
    }
  } else {
    for (const r of used.rows) {
      const cat = r.category_id ? cats.get(r.category_id) : undefined;
      const rest = {
        date: r.date, description: `${r.sessions === 1 ? "Session" : `${r.sessions} sessions`} used: ${r.name}, ${r.party ?? "no client"}`,
        source: { type: "redemption" as const, id: r.package_id },
      };
      if (cat) add("income", r.category_id, cat.name, Number(r.amount), rest);
      else add("income", null, "Package sessions used", Number(r.amount), rest);
    }
    for (const r of expired.rows) {
      add("income", null, "Expired gift cards and packages", Number(r.amount), {
        date: r.date, description: [r.kind === "gift_card" ? "Gift card balance expired" : "Package balance expired", r.note].filter(Boolean).join(", "),
        source: { type: "adjustment", id: r.id },
      });
    }
  }

  for (const r of fees.rows) {
    const amount = Number(r.amount);
    const rest = { date: r.date, description: r.sold_for_you ? "Kept by the store or reseller" : "Processing fee", source: { type: "fee" as const, id: r.id } };
    const cat = r.category_id ? cats.get(r.category_id) : undefined;
    if (r.personal) {
      add("notOnPnl", null, PERSONAL_SALES, -amount, rest);
      continue;
    }
    // Tax a store kept to pay itself clears the tax it collected on the sale,
    // which is held off the P&L, so it's held off too.
    if (cat && !cat.on_pnl) add("notOnPnl", r.category_id, cat.name, -amount, rest);
    else if (s.revenue_presentation === "net_of_fees") add("income", null, "Less: processing fees", -amount, rest);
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
  // Items that left the inventory: their cost moves from on hand to cost of
  // goods sold on that day. Kept items come out of purchases instead.
  const cogsCategory: string | null = cogsRows.rows[0]?.id ?? null;
  const how: Record<string, string> = { sold: "Sold", donated: "Donated", lost: "Lost or damaged" };
  for (const it of leaving) {
    add("expenses", cogsCategory, cogsCategory ? catName(cogsCategory) : COST_OF_ITEMS, it.costMinor, {
      date: it.date, description: `${how[it.status] ?? it.status}: ${it.name}`, source: { type: "item", id: it.id }, fullAmountMinor: it.costMinor,
    });
  }
  for (const r of posted.rows) {
    const rest = { date: r.date, description: [r.memo, r.note].filter(Boolean).join(": "), source: { type: "journal" as const, id: r.id as string } };
    const debit = Number(r.debit) - Number(r.credit);
    if (r.type === "income") add("income", r.category_id, catName(r.category_id), -debit, rest);
    else add("expenses", r.category_id, catName(r.category_id), debit, { ...rest, fullAmountMinor: debit });
  }
  return { s, cats, entries, spread, invoices: invoiced };
}

interface SpreadLoaded {
  paymentId: string;
  kind: string;
  categoryId: string | null;
  months: number;
  party: string | null;
  steps: SpreadStep[];
}

/** Lines that pay for several months, sold before `before` and recent enough to still be counting, with their schedules. */
async function spreadLines(db: pg.ClientBase, businessId: string, tz: string, before: string): Promise<SpreadLoaded[]> {
  const { rows } = await db.query(
    `SELECT l.payment_id, l.kind, l.category_id, l.amount_minor::bigint AS amount, l.term_months,
            to_char((l.occurred_at AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS sold_on, pa.display_name AS party,
            coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'amount', rl.amount_minor,
                                                          'on', to_char((r.occurred_at AT TIME ZONE $2)::date, 'YYYY-MM-DD')))
                        FROM refund_lines rl JOIN refunds r ON r.id = rl.refund_id AND r.voided_at IS NULL
                       WHERE rl.payment_line_id = l.id AND rl.voided_at IS NULL), '[]') AS refunds
       FROM effective_payment_lines l
       JOIN payments p ON p.id = l.payment_id
       LEFT JOIN parties pa ON pa.id = p.party_id
      WHERE l.business_id = $1 AND l.status = 'completed' AND l.term_months >= 2 AND NOT p.personal
        AND l.occurred_at < ($3::date::timestamp AT TIME ZONE $2)
        AND l.occurred_at >= (($3::date - interval '8 years') AT TIME ZONE $2)
      ORDER BY l.occurred_at`,
    [businessId, tz, before],
  );
  return rows.map((r) => ({
    paymentId: r.payment_id as string, kind: r.kind as string, categoryId: r.category_id as string | null, months: Number(r.term_months), party: r.party as string | null,
    steps: spreadSteps({
      amountMinor: Number(r.amount), months: Number(r.term_months), soldOn: r.sold_on,
      refunds: (r.refunds as { id: string; amount: number | string; on: string }[]).map((x) => ({ id: x.id, amountMinor: Number(x.amount), on: x.on })),
    }),
  }));
}

/**
 * What subscribers have paid ahead as of the start of a day: the part of
 * sales counted a month at a time that isn't counted yet. Zero on a cash
 * basis, where a sale counts in full when the money comes in.
 */
export async function paidAheadAt(db: pg.ClientBase, businessId: string, asOf: string): Promise<number> {
  const b = (await db.query(
    "SELECT t.accounting_basis, b.time_zone FROM business_tax_settings t JOIN businesses b ON b.id = t.business_id WHERE t.business_id = $1",
    [businessId],
  )).rows[0];
  if (!b || b.accounting_basis !== "accrual") return 0;
  const cats = new Map((await db.query("SELECT id, type, on_pnl FROM categories WHERE business_id = $1", [businessId])).rows.map((c) => [c.id as string, c]));
  let held = 0;
  for (const l of await spreadLines(db, businessId, b.time_zone, asOf)) {
    const cat = l.categoryId ? cats.get(l.categoryId) : undefined;
    if (!cat?.on_pnl || cat.type !== "income") continue;
    for (const st of l.steps) if (st.date < asOf) held += st.heldMinor;
  }
  return held;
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
  return build(await load(db, businessId, range), range);
}

/**
 * Several periods from one read of the books, for comparing them side by side:
 * the entries from the earliest start to the latest end are loaded once, and
 * each period keeps the ones dated inside it. Each report has the same rows
 * and totals as `pnlReport` for that period alone.
 */
export async function pnlSeries(db: pg.ClientBase, businessId: string, ranges: DateRange[]): Promise<PnlReport[]> {
  if (ranges.length === 0) return [];
  const from = ranges.reduce((a, r) => (r.from < a ? r.from : a), ranges[0]!.from);
  const to = ranges.reduce((a, r) => (r.to > a ? r.to : a), ranges[0]!.to);
  const loaded = await load(db, businessId, { from, to });
  return ranges.map((r) => build({ ...loaded, entries: loaded.entries.filter((e) => e.date >= r.from && e.date < r.to) }, r));
}

function build({ s, cats, entries, spread, invoices }: Loaded, range: DateRange): PnlReport {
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
  if (s.has_store_sales)
    notes.push(s.accounting_basis === "accrual"
      ? "Sales through app stores and resellers count in the month the store reports them."
      : "Sales through app stores and resellers count when their payout arrives, along with what the store kept. A month the store hasn't paid out yet isn't counted.");
  if (invoices || entries.some((e) => e.name === INVOICE_PAYMENTS))
    notes.push("Invoices count as income on the day they're issued; payments against them aren't counted again. Ask your preparer about any you wrote off.");
  if (spread) notes.push("A subscription paid for several months at once counts a month at a time. What isn't counted yet is held as paid ahead.");
  if (s.apply_business_use_pct) notes.push("Expenses show the business-use share; the full amount is shown alongside.");
  const unconfirmed = pnlSettingKeys(s).filter((k) => s.ask_preparer.includes(k) || !s.confirmed_by_preparer[k]);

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
    heldNote: heldNote(s),
  };
}

/**
 * The settings that shape this report, leaving out ones that can't matter to
 * this business: tips for an app business, and sales tax for one that sells
 * only through stores and resellers (they collect and pay it) or said it
 * collects none.
 */
function pnlSettingKeys(s: Pick<Settings, "business_type" | "payment_channels" | "collects_sales_tax">): string[] {
  // Apps and marketplace selling: no tips, and stores and marketplaces may collect the sales tax.
  const apps = isSellingType(s.business_type);
  return ["accounting_basis", "tips_in_gross_receipts", "revenue_presentation", "sales_tax_in_gross_receipts", "apply_business_use_pct"].filter((k) => {
    if (k === "tips_in_gross_receipts") return !apps;
    if (k === "sales_tax_in_gross_receipts") return !(apps && onlyThroughStores(s.payment_channels)) && s.collects_sales_tax !== false;
    return true;
  });
}

function heldNote(s: Pick<Settings, "business_type" | "payment_channels" | "collects_sales_tax">): string {
  if (!isSellingType(s.business_type)) return "Tips owed, sales tax collected, gift cards, transfers and owner draws, under your current settings.";
  const salesTax = !onlyThroughStores(s.payment_channels) && s.collects_sales_tax !== false;
  const who = s.business_type === "marketplace" ? "marketplaces" : "stores";
  const stock = s.business_type === "marketplace" ? ", inventory not yet sold" : "";
  return `Tax the ${who} collected${salesTax ? ", sales tax you collected" : ""}${stock}, transfers and owner draws, under your current settings.`;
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
