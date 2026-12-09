// Profit by marketplace and by item, for a business that sells on online
// marketplaces. Built on the profit and loss's own entries, like the by-app
// report, so the columns add up to the P&L and can't disagree with it.
//
// A marketplace sale is a payment that came in through a marketplace (its
// tender is the marketplace). What ties an entry to a marketplace:
//   * a sale, through the source it came from;
//   * a refund or fee, through its sale; a fee with no sale (listing fees,
//     labels, ads), through the source it came from;
//   * the cost of an item, through the sale it left with.
// Everything else (supplies, mileage, items kept or given away) stays with
// "Not tied to a marketplace". A source is labelled by its connection's name;
// a marketplace brought in both from reports and from its feed is one
// marketplace.
//
// Profit by item splits a sale, its refunds and its fees evenly between the
// items that left with it (a bundle), and gives each item its own cost.
//
// Must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { DEMO_SOURCE } from "../demo/generate";
import { pnlLedger, type DateRange, type PnlEntry, type PnlRow, type PnlSection } from "./pnl";

export const NOT_TIED = "none";
/** The tender key marketplace sales carry. */
export const MARKETPLACE_TENDER = "marketplace";

export interface MarketplacePnl {
  /** The marketplace's key, or NOT_TIED. */
  key: string;
  name: string;
  income: PnlRow[];
  expenses: PnlRow[];
  /** Sales recorded in the period. */
  salesCount: number;
  totals: { incomeMinor: number; expensesMinor: number; netMinor: number };
}

export interface MarketplacesPnlReport {
  from: string;
  to: string;
  currency: string;
  basis: "cash" | "accrual";
  /** Marketplaces with activity in the period, by name; "not tied" last. */
  marketplaces: MarketplacePnl[];
  totals: { incomeMinor: number; expensesMinor: number; netMinor: number };
  notes: string[];
}

export interface ItemProfitRow {
  itemId: string;
  name: string;
  sku: string | null;
  /** The day the sale counted. */
  soldOn: string;
  paymentId: string;
  marketplace: string | null;
  /** Its share of what the sale brought in, less refunds. Sales tax isn't in it. */
  saleMinor: number;
  /** Its share of the fees and labels on the sale. */
  feesMinor: number;
  costMinor: number;
  profitMinor: number;
  /** Sold with other items in one sale. */
  bundle: boolean;
}

export interface ItemProfitReport {
  from: string;
  to: string;
  currency: string;
  items: ItemProfitRow[];
  totals: { saleMinor: number; feesMinor: number; costMinor: number; profitMinor: number };
  /** Marketplace sales in the period with no item linked (royalties left out). */
  salesWithoutItems: number;
}

interface Owners {
  /** Entry key ("payment:<id>") to its marketplace key. */
  marketplaceOf: Map<string, string>;
  /** Entry key to the sale it belongs to. */
  saleOf: Map<string, string>;
  names: Map<string, string>;
}

/** Which marketplace, and which sale, each payment, refund, fee and item belongs to. */
async function owners(db: pg.ClientBase, businessId: string): Promise<Owners> {
  const { rows } = await db.query(
    `WITH src AS (
       -- A marketplace is a kind of source: the reports and the feed of one are one marketplace.
       -- Sample books keep each source apart, since they all come from one sample source.
       SELECT c.id, CASE WHEN c.adapter_key = $2 THEN c.id::text ELSE c.adapter_key END AS key, c.display_name, c.created_at
         FROM connections c WHERE c.business_id = $1
     ), sold AS (
       SELECT p.id, s.key FROM payments p
         JOIN raw_events re ON re.id = p.raw_event_id
         JOIN src s ON s.id = re.connection_id
        WHERE p.business_id = $1
          AND EXISTS (SELECT 1 FROM payment_tenders t WHERE t.payment_id = p.id AND t.tender_key = $3 AND t.voided_at IS NULL)
     ), markets AS (SELECT DISTINCT key FROM sold)
     SELECT 'payment:' || id AS entry, key, id AS sale FROM sold
     UNION ALL SELECT 'refund:' || r.id, s.key, s.id FROM refunds r JOIN sold s ON s.id = r.payment_id WHERE r.business_id = $1
     UNION ALL SELECT 'fee:' || f.id, s.key, s.id FROM fees f JOIN sold s ON s.id = f.payment_id WHERE f.business_id = $1
     UNION ALL SELECT 'fee:' || f.id, src.key, NULL FROM fees f
                JOIN raw_events re ON re.id = f.raw_event_id JOIN src ON src.id = re.connection_id
               WHERE f.business_id = $1 AND f.payment_id IS NULL AND src.key IN (SELECT key FROM markets)
     UNION ALL SELECT 'item:' || i.id, s.key, s.id FROM items i JOIN sold s ON s.id = i.sold_payment_id WHERE i.business_id = $1
     UNION ALL SELECT 'name:' || m.key, (SELECT display_name FROM src WHERE src.key = m.key ORDER BY created_at DESC LIMIT 1), NULL FROM markets m`,
    [businessId, DEMO_SOURCE, MARKETPLACE_TENDER],
  );
  const marketplaceOf = new Map<string, string>();
  const saleOf = new Map<string, string>();
  const names = new Map<string, string>();
  for (const r of rows) {
    if (r.entry.startsWith("name:")) names.set(r.entry.slice(5), r.key ?? "Marketplace");
    else {
      marketplaceOf.set(r.entry, r.key);
      if (r.sale) saleOf.set(r.entry, r.sale);
    }
  }
  return { marketplaceOf, saleOf, names };
}

const entryKey = (e: PnlEntry) => `${e.source.type}:${e.source.id}`;

/** The entries behind one row of one marketplace's column (or NOT_TIED), with that column's name. */
export async function marketplaceEntries(
  db: pg.ClientBase, businessId: string, range: DateRange, key: string, section: PnlSection, row: string,
): Promise<{ name: string | null; entries: PnlEntry[] }> {
  const { entries } = await pnlLedger(db, businessId, range);
  const o = await owners(db, businessId);
  const name = key === NOT_TIED ? "Not tied to a marketplace" : o.names.get(key) ?? null;
  return { name, entries: entries.filter((e) => e.section === section && e.key === row && (o.marketplaceOf.get(entryKey(e)) ?? NOT_TIED) === key) };
}

export async function marketplacesPnl(db: pg.ClientBase, businessId: string, range: DateRange): Promise<MarketplacesPnlReport> {
  const { s, cats, entries } = await pnlLedger(db, businessId, range);
  const o = await owners(db, businessId);

  const groups = new Map<string, PnlEntry[]>();
  const sales = new Map<string, Set<string>>();
  for (const e of entries) {
    if (e.section === "notOnPnl") continue;
    const key = o.marketplaceOf.get(entryKey(e)) ?? NOT_TIED;
    const list = groups.get(key) ?? [];
    list.push(e);
    groups.set(key, list);
    if (e.source.type === "payment" && key !== NOT_TIED) sales.set(key, (sales.get(key) ?? new Set()).add(e.source.id));
  }

  const order = (rows: PnlRow[]) =>
    rows.sort((a, b) => (cats.get(a.categoryId ?? "")?.sort_order ?? 9999) - (cats.get(b.categoryId ?? "")?.sort_order ?? 9999) || a.name.localeCompare(b.name));
  const build = (key: string, name: string): MarketplacePnl => {
    const income = new Map<string, PnlRow>();
    const expenses = new Map<string, PnlRow>();
    for (const e of groups.get(key) ?? []) {
      const into = e.section === "income" ? income : expenses;
      const row = into.get(e.key) ?? { categoryId: e.categoryId, name: e.name, amountMinor: 0 };
      row.amountMinor += e.amountMinor;
      into.set(e.key, row);
    }
    const incomeRows = order([...income.values()]);
    const expenseRows = order([...expenses.values()]);
    const incomeMinor = incomeRows.reduce((t, r) => t + r.amountMinor, 0);
    const expensesMinor = expenseRows.reduce((t, r) => t + r.amountMinor, 0);
    return {
      key, name, income: incomeRows, expenses: expenseRows, salesCount: sales.get(key)?.size ?? 0,
      totals: { incomeMinor, expensesMinor, netMinor: incomeMinor - expensesMinor },
    };
  };

  const out = [...groups.keys()].filter((k) => k !== NOT_TIED)
    .map((k) => build(k, o.names.get(k) ?? "Marketplace"))
    .sort((a, b) => a.name.localeCompare(b.name));
  out.push(build(NOT_TIED, "Not tied to a marketplace"));
  const incomeMinor = out.reduce((t, m) => t + m.totals.incomeMinor, 0);
  const expensesMinor = out.reduce((t, m) => t + m.totals.expensesMinor, 0);

  const notes: string[] = [];
  if (out.length === 1) notes.push("No marketplace sales in this period. They show here once a marketplace's reports come in or its feed syncs.");
  notes.push("A marketplace's column has its sales, refunds, fees and labels, and the cost of the items that sold there. Other costs stay apart; they aren't split between marketplaces.");
  return {
    from: range.from, to: range.to, currency: s.currency, basis: s.accounting_basis, marketplaces: out,
    totals: { incomeMinor, expensesMinor, netMinor: incomeMinor - expensesMinor }, notes,
  };
}

/** Splits an amount evenly into n parts that add up to it; the first parts take the odd cents. */
function split(amount: number, n: number): number[] {
  const base = Math.trunc(amount / n);
  const rest = amount - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < Math.abs(rest) ? Math.sign(rest) : 0));
}

export async function itemProfit(db: pg.ClientBase, businessId: string, range: DateRange): Promise<ItemProfitReport> {
  const { s, entries } = await pnlLedger(db, businessId, range);
  const o = await owners(db, businessId);

  // Items can also sell outside a marketplace (a sale entered by hand): their sale's entries count too.
  const direct = new Map<string, string>((await db.query(
    `WITH linked AS (SELECT DISTINCT sold_payment_id AS id FROM items WHERE business_id = $1 AND sold_payment_id IS NOT NULL AND voided_at IS NULL)
     SELECT 'payment:' || id AS entry, id AS sale FROM linked
     UNION ALL SELECT 'refund:' || r.id, r.payment_id FROM refunds r JOIN linked l ON l.id = r.payment_id WHERE r.business_id = $1
     UNION ALL SELECT 'fee:' || f.id, f.payment_id FROM fees f JOIN linked l ON l.id = f.payment_id WHERE f.business_id = $1`,
    [businessId],
  )).rows.map((r) => [r.entry, r.sale]));

  // Each sale's income (sales less refunds) and fees in the period.
  const sale = new Map<string, { income: number; fees: number; on: string | null }>();
  const costs = new Map<string, number>();
  for (const e of entries) {
    if (e.section === "notOnPnl") continue;
    const key = entryKey(e);
    if (e.source.type === "item") {
      costs.set(e.source.id, (costs.get(e.source.id) ?? 0) + e.amountMinor);
      continue;
    }
    const id = o.saleOf.get(key) ?? direct.get(key);
    if (!id) continue;
    const x = sale.get(id) ?? { income: 0, fees: 0, on: null };
    if (e.section === "income") x.income += e.amountMinor;
    else x.fees += e.amountMinor;
    if (e.source.type === "payment") x.on = e.date;
    sale.set(id, x);
  }

  const { rows } = await db.query(
    `SELECT i.id, i.name, i.sku, i.sold_payment_id, i.left_on::text AS left_on
       FROM items i
      WHERE i.business_id = $1 AND i.voided_at IS NULL AND i.status = 'sold' AND i.sold_payment_id IS NOT NULL
      ORDER BY i.left_on, lower(i.name)`,
    [businessId],
  );
  const bySale = new Map<string, typeof rows>();
  for (const r of rows) bySale.set(r.sold_payment_id, [...(bySale.get(r.sold_payment_id) ?? []), r]);

  const items: ItemProfitRow[] = [];
  for (const [paymentId, list] of bySale) {
    const x = sale.get(paymentId);
    const anyCost = list.some((r) => costs.has(r.id));
    // An item belongs to the period its sale or its cost falls in.
    if (!x && !anyCost) continue;
    const incomes = split(x?.income ?? 0, list.length);
    const fees = split(x?.fees ?? 0, list.length);
    const key = o.marketplaceOf.get(`payment:${paymentId}`);
    list.forEach((r, i) => {
      const cost = costs.get(r.id) ?? 0;
      items.push({
        itemId: r.id, name: r.name, sku: r.sku, soldOn: x?.on ?? r.left_on, paymentId,
        marketplace: key ? o.names.get(key) ?? null : null,
        saleMinor: incomes[i]!, feesMinor: fees[i]!, costMinor: cost, profitMinor: incomes[i]! - fees[i]! - cost, bundle: list.length > 1,
      });
    });
  }
  items.sort((a, b) => b.soldOn.localeCompare(a.soldOn) || a.name.localeCompare(b.name));
  const sum = (f: (r: ItemProfitRow) => number) => items.reduce((t, r) => t + f(r), 0);
  const linked = new Set(rows.map((r) => r.sold_payment_id as string));
  // Royalties are paid on work the marketplace sold; there is no item to link.
  for (const r of (await db.query(
    "SELECT payment_id FROM payment_lines WHERE business_id = $1 GROUP BY payment_id HAVING bool_and(kind = 'royalty')", [businessId],
  )).rows) linked.add(r.payment_id);
  const salesWithoutItems = [...new Set(entries.filter((e) => e.source.type === "payment" && o.saleOf.has(entryKey(e))).map((e) => e.source.id))]
    .filter((id) => !linked.has(id)).length;
  return {
    from: range.from, to: range.to, currency: s.currency, items,
    totals: { saleMinor: sum((r) => r.saleMinor), feesMinor: sum((r) => r.feesMinor), costMinor: sum((r) => r.costMinor), profitMinor: sum((r) => r.profitMinor) },
    salesWithoutItems,
  };
}
