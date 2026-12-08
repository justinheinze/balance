// Profit and loss by app, for a business that sells several apps (or other
// products it wants to see apart). Built on the P&L's own entries, so each
// app's numbers and the business's P&L can't disagree: every entry lands in
// one app or in "shared", and the columns add up to the P&L.
//
// What ties an entry to an app:
//   * a sale, through the product it was for (app_products);
//   * a refund or a fee, through the sale it belongs to;
//   * an expense, when the owner tied it to the app, or its vendor belongs
//     to the app (parties.default_app_id, applied as the expense is recorded).
// Everything else is shared. Shared costs are never split between apps.
//
// Must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { pnlLedger, type DateRange, type PnlEntry, type PnlRow, type PnlSection } from "./pnl";

export const SHARED = "shared";

export interface AppPnl {
  /** An app's id, or SHARED for what isn't tied to one app. */
  appId: string;
  name: string;
  income: PnlRow[];
  expenses: PnlRow[];
  totals: { incomeMinor: number; expensesMinor: number; netMinor: number };
}

export interface AppsPnlReport {
  from: string;
  to: string;
  currency: string;
  basis: "cash" | "accrual";
  /** Apps with activity in the period (or not archived), by name; shared last. */
  apps: AppPnl[];
  totals: { incomeMinor: number; expensesMinor: number; netMinor: number };
  notes: string[];
}

export interface AppSummary {
  id: string;
  name: string;
  archived: boolean;
  products: { source: string; productKey: string; title: string }[];
  expenseCount: number;
  /** Vendors whose new expenses are tied to this app as they are recorded. */
  vendors: { id: string; name: string }[];
}

/** Which app each payment, refund, fee and expense of the business belongs to. */
async function appOf(db: pg.ClientBase, businessId: string): Promise<Map<string, string>> {
  const { rows } = await db.query(
    `WITH sold AS (
       SELECT p.id, ap.app_id FROM payments p
         JOIN app_products ap ON ap.business_id = p.business_id AND ap.source = p.source AND ap.product_key = p.product_key
        WHERE p.business_id = $1 AND p.product_key IS NOT NULL
     )
     SELECT 'payment:' || id AS key, app_id FROM sold
     UNION ALL SELECT 'refund:' || r.id, s.app_id FROM refunds r JOIN sold s ON s.id = r.payment_id WHERE r.business_id = $1
     UNION ALL SELECT 'fee:' || f.id, s.app_id FROM fees f JOIN sold s ON s.id = f.payment_id WHERE f.business_id = $1
     UNION ALL SELECT 'expense:' || e.id, e.app_id FROM expenses e WHERE e.business_id = $1 AND e.app_id IS NOT NULL`,
    [businessId],
  );
  return new Map(rows.map((r) => [r.key as string, r.app_id as string]));
}

/**
 * The entries behind one row of one app's column (appId, or SHARED). Together
 * the apps' entries for a row are the profit and loss's entries for it.
 */
export async function appEntries(
  db: pg.ClientBase, businessId: string, range: DateRange, appId: string, section: PnlSection, key: string,
): Promise<PnlEntry[]> {
  const { entries } = await pnlLedger(db, businessId, range);
  const owner = await appOf(db, businessId);
  return entries.filter((e) => e.section === section && e.key === key && (owner.get(`${e.source.type}:${e.source.id}`) ?? SHARED) === appId);
}

export async function appsPnl(db: pg.ClientBase, businessId: string, range: DateRange): Promise<AppsPnlReport> {
  const { s, cats, entries } = await pnlLedger(db, businessId, range);
  const owner = await appOf(db, businessId);
  const apps = (await db.query("SELECT id, name, archived_at IS NOT NULL AS archived FROM apps WHERE business_id = $1 ORDER BY lower(name)", [businessId])).rows;

  const groups = new Map<string, PnlEntry[]>();
  for (const e of entries) {
    if (e.section === "notOnPnl") continue;
    const key = owner.get(`${e.source.type}:${e.source.id}`) ?? SHARED;
    const list = groups.get(key) ?? [];
    list.push(e);
    groups.set(key, list);
  }

  const order = (rows: PnlRow[]) =>
    rows.sort((a, b) => (cats.get(a.categoryId ?? "")?.sort_order ?? 9999) - (cats.get(b.categoryId ?? "")?.sort_order ?? 9999) || a.name.localeCompare(b.name));
  const build = (appId: string, name: string): AppPnl => {
    const income = new Map<string, PnlRow>();
    const expenses = new Map<string, PnlRow>();
    for (const e of groups.get(appId) ?? []) {
      const into = e.section === "income" ? income : expenses;
      const row = into.get(e.key) ?? { categoryId: e.categoryId, name: e.name, amountMinor: 0 };
      row.amountMinor += e.amountMinor;
      into.set(e.key, row);
    }
    const incomeRows = order([...income.values()]);
    const expenseRows = order([...expenses.values()]);
    const incomeMinor = incomeRows.reduce((t, r) => t + r.amountMinor, 0);
    const expensesMinor = expenseRows.reduce((t, r) => t + r.amountMinor, 0);
    return { appId, name, income: incomeRows, expenses: expenseRows, totals: { incomeMinor, expensesMinor, netMinor: incomeMinor - expensesMinor } };
  };

  const out = apps.filter((a) => !a.archived || groups.has(a.id)).map((a) => build(a.id, a.name));
  out.push(build(SHARED, "Shared, not tied to one app"));
  const incomeMinor = out.reduce((t, a) => t + a.totals.incomeMinor, 0);
  const expensesMinor = out.reduce((t, a) => t + a.totals.expensesMinor, 0);

  const notes: string[] = [];
  if (apps.length === 0) notes.push("No apps yet. An app appears here the first time a store or reseller report names one of its products.");
  notes.push("Costs not tied to an app stay shared. They aren't split between apps.");
  return {
    from: range.from, to: range.to, currency: s.currency, basis: s.accounting_basis, apps: out,
    totals: { incomeMinor, expensesMinor, netMinor: incomeMinor - expensesMinor }, notes,
  };
}

/** The business's apps with the products and expenses tied to each. */
export async function listApps(db: pg.ClientBase, businessId: string): Promise<AppSummary[]> {
  const apps = (await db.query(
    `SELECT a.id, a.name, a.archived_at IS NOT NULL AS archived,
            (SELECT count(*) FROM expenses e WHERE e.app_id = a.id AND e.voided_at IS NULL)::int AS expenses
       FROM apps a WHERE a.business_id = $1 ORDER BY a.archived_at IS NOT NULL, lower(a.name)`,
    [businessId],
  )).rows;
  const products = (await db.query(
    "SELECT app_id, source, product_key, title FROM app_products WHERE business_id = $1 ORDER BY lower(title)",
    [businessId],
  )).rows;
  const vendors = (await db.query(
    "SELECT id, display_name, default_app_id FROM parties WHERE business_id = $1 AND default_app_id IS NOT NULL AND voided_at IS NULL ORDER BY lower(display_name)",
    [businessId],
  )).rows;
  return apps.map((a) => ({
    id: a.id, name: a.name, archived: a.archived, expenseCount: a.expenses,
    vendors: vendors.filter((v) => v.default_app_id === a.id).map((v) => ({ id: v.id, name: v.display_name })),
    products: products.filter((p) => p.app_id === a.id).map((p) => ({ source: p.source, productKey: p.product_key, title: p.title })),
  }));
}

/** Renames an app. Owner or bookkeeper. */
export async function renameApp(db: pg.ClientBase, businessId: string, appId: string, name: string): Promise<void> {
  const n = name.trim();
  if (n.length < 1 || n.length > 80) throw new Error("Give the app a name of up to 80 characters");
  try {
    const r = await db.query("UPDATE apps SET name = $3 WHERE business_id = $1 AND id = $2", [businessId, appId, n]);
    if (r.rowCount !== 1) throw new Error("App not found");
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new Error("Another app already has that name");
    throw e;
  }
}

/**
 * Moves a product (and so every sale of it) to another app. An app left with
 * no products and no expenses is archived, so merging two apps is moving one's
 * products into the other.
 */
export async function moveProduct(
  db: pg.ClientBase, businessId: string, product: { source: string; productKey: string }, toAppId: string,
): Promise<void> {
  const from = (await db.query(
    "SELECT app_id FROM app_products WHERE business_id = $1 AND source = $2 AND product_key = $3",
    [businessId, product.source, product.productKey],
  )).rows[0];
  if (!from) throw new Error("Product not found");
  const to = (await db.query("SELECT id FROM apps WHERE business_id = $1 AND id = $2", [businessId, toAppId])).rows[0];
  if (!to) throw new Error("App not found");
  if (from.app_id === toAppId) return;
  await db.query(
    "UPDATE app_products SET app_id = $4 WHERE business_id = $1 AND source = $2 AND product_key = $3",
    [businessId, product.source, product.productKey, toAppId],
  );
  await db.query(
    `UPDATE apps SET archived_at = now()
      WHERE business_id = $1 AND id = $2 AND archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM app_products WHERE app_id = $2)
        AND NOT EXISTS (SELECT 1 FROM expenses WHERE app_id = $2 AND voided_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM parties WHERE default_app_id = $2 AND voided_at IS NULL)`,
    [businessId, from.app_id],
  );
  await db.query("UPDATE apps SET archived_at = NULL WHERE business_id = $1 AND id = $2 AND archived_at IS NOT NULL", [businessId, toAppId]);
}

/** Ties an expense to an app, or (appId null) makes it shared. */
export async function setExpenseApp(db: pg.ClientBase, businessId: string, expenseId: string, appId: string | null): Promise<void> {
  if (appId) {
    const a = (await db.query("SELECT 1 FROM apps WHERE business_id = $1 AND id = $2", [businessId, appId])).rows[0];
    if (!a) throw new Error("App not found");
  }
  const r = await db.query("UPDATE expenses SET app_id = $3 WHERE business_id = $1 AND id = $2", [businessId, expenseId, appId]);
  if (r.rowCount !== 1) throw new Error("Expense not found");
}

/**
 * Makes a vendor belong to an app (or, with appId null, to none). From then
 * on each new expense from the vendor is tied to the app as it is recorded.
 * Earlier expenses from the vendor that aren't tied to any app move too;
 * ones already tied to another app stay where they are. Returns how many moved.
 */
export async function setVendorApp(db: pg.ClientBase, businessId: string, vendorPartyId: string, appId: string | null): Promise<number> {
  if (appId) {
    const a = (await db.query("SELECT 1 FROM apps WHERE business_id = $1 AND id = $2 AND archived_at IS NULL", [businessId, appId])).rows[0];
    if (!a) throw new Error("App not found");
  }
  const r = await db.query(
    "UPDATE parties SET default_app_id = $3 WHERE business_id = $1 AND id = $2 AND type = 'vendor' AND voided_at IS NULL",
    [businessId, vendorPartyId, appId],
  );
  if (r.rowCount !== 1) throw new Error("Vendor not found");
  if (!appId) return 0;
  const moved = await db.query(
    "UPDATE expenses SET app_id = $3 WHERE business_id = $1 AND vendor_party_id = $2 AND app_id IS NULL AND voided_at IS NULL",
    [businessId, vendorPartyId, appId],
  );
  return moved.rowCount ?? 0;
}
