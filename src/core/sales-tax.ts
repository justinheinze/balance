// A business's named sales tax rates. Which rate applies to what is a tax
// rule, so the owner names the rates and picks one on each taxable line; the
// app never looks a rate up or applies one by itself.
//
// A rate that has been used can't change its percentage, because the sales
// tax report compares what was collected against taxable sales × rate. To
// change a rate, add the new one and retire the old one: old sales keep the
// rate they were taxed at.
//
// Must run inside a transaction with the user's RLS context set. Adding,
// renaming and retiring are owner-only (enforced by RLS too).

import type pg from "pg";

export interface SalesTaxRate {
  id: string;
  name: string;
  /** Thousandths of a percent: 8.375% is 8375. */
  milliPct: number;
  archived: boolean;
  /** Lines recorded at this rate. */
  usedCount: number;
}

const PERCENT = /^(\d{1,2}(\.\d{1,3})?|100(\.0{1,3})?)$/;

/** "8.375" or "8.375%" to 8375, without floats. */
export function parseRatePercent(raw: string): number {
  const v = raw.trim().replace(/%$/, "").trim();
  if (!PERCENT.test(v)) throw new Error("Enter the rate as a percentage with up to three decimals, like 8.25 or 9.375");
  const [w, f = ""] = v.split(".");
  return Number(w) * 1000 + Number((f + "000").slice(0, 3));
}

/** 8375 to "8.375%", 8250 to "8.25%", 8000 to "8%". */
export function formatRate(milliPct: number): string {
  return `${Number((milliPct / 1000).toFixed(3))}%`;
}

/** Tax on an amount at a rate, rounded half away from zero to the minor unit. */
export function taxAt(amountMinor: number, milliPct: number): number {
  const t = (Math.abs(amountMinor) * milliPct) / 100000;
  return Math.sign(amountMinor) * Math.round(t);
}

function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > 60) throw new Error("Give the rate a name of up to 60 characters, like State or City and county");
  return name;
}

export async function listSalesTaxRates(db: pg.ClientBase, businessId: string, opts: { includeArchived?: boolean } = {}): Promise<SalesTaxRate[]> {
  const { rows } = await db.query(
    `SELECT r.id, r.name, r.rate_milli_pct, r.archived_at IS NOT NULL AS archived,
            (SELECT count(*) FROM payment_lines pl WHERE pl.sales_tax_rate_id = r.id AND pl.voided_at IS NULL)::int AS used
       FROM sales_tax_rates r
      WHERE r.business_id = $1 AND ($2 OR r.archived_at IS NULL)
      ORDER BY r.archived_at IS NOT NULL, r.sort_order, r.rate_milli_pct, r.name`,
    [businessId, Boolean(opts.includeArchived)],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, milliPct: Number(r.rate_milli_pct), archived: r.archived, usedCount: r.used }));
}

export async function addSalesTaxRate(db: pg.ClientBase, businessId: string, v: { name: string; percent: string }): Promise<string> {
  const name = cleanName(v.name);
  const milli = parseRatePercent(v.percent);
  try {
    const { rows } = await db.query(
      `INSERT INTO sales_tax_rates (business_id, name, rate_milli_pct, sort_order)
       VALUES ($1, $2, $3, (SELECT coalesce(max(sort_order) + 1, 0) FROM sales_tax_rates WHERE business_id = $1))
       RETURNING id`,
      [businessId, name, milli],
    );
    return rows[0].id;
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new Error(`There's already a rate named ${name}`);
    throw e;
  }
}

/** Renames a rate, or changes its percentage if no line has used it yet. */
export async function updateSalesTaxRate(db: pg.ClientBase, businessId: string, id: string, v: { name: string; percent: string }): Promise<void> {
  const name = cleanName(v.name);
  const milli = parseRatePercent(v.percent);
  const cur = (await db.query(
    `SELECT r.rate_milli_pct, EXISTS (SELECT 1 FROM payment_lines pl WHERE pl.sales_tax_rate_id = r.id) AS used
       FROM sales_tax_rates r WHERE r.business_id = $1 AND r.id = $2`,
    [businessId, id],
  )).rows[0];
  if (!cur) throw new Error("That rate wasn't found");
  if (cur.used && Number(cur.rate_milli_pct) !== milli) {
    throw new Error("This rate is already on recorded sales, so its percentage can't change. Add the new rate and retire this one.");
  }
  try {
    const r = await db.query("UPDATE sales_tax_rates SET name = $3, rate_milli_pct = $4 WHERE business_id = $1 AND id = $2", [businessId, id, name, milli]);
    if (r.rowCount === 0) throw new Error("Only an owner can change sales tax rates");
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new Error(`There's already a rate named ${name}`);
    throw e;
  }
}

/** Retires a rate: it leaves the payment form, and past sales keep it. Or brings it back. */
export async function setSalesTaxRateArchived(db: pg.ClientBase, businessId: string, id: string, archived: boolean): Promise<void> {
  try {
    const r = await db.query(
      "UPDATE sales_tax_rates SET archived_at = CASE WHEN $3 THEN now() ELSE NULL END WHERE business_id = $1 AND id = $2",
      [businessId, id, archived],
    );
    if (r.rowCount === 0) throw new Error("Only an owner can change sales tax rates");
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new Error("An active rate already has this name. Rename one first.");
    throw e;
  }
}
