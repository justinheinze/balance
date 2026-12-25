// Items a business buys or makes to sell, and what each one cost.
//
// An item is inventory from the day it comes in until it leaves: sold, kept
// for personal use, donated, or lost or damaged. Its cost is kept off the
// profit and loss while it's on hand (an inventory purchase is an asset), and
// moves to "Cost of items sold" on the day it leaves, except when the owner
// keeps it, which takes it out of the year's purchases instead.
//
// The year's inventory figures follow from the items alone:
//   start     cost of items on hand at the start of the year
//   purchases cost of items that came in during the year, less the cost of
//             items the owner took for personal use during the year
//   end       cost of items on hand at the end of the year
//   cost of goods sold = start + purchases - end
// which is the same as the cost of every item sold, donated or lost in the
// year. two pans shows these figures; which inventory method applies is the
// preparer's call.
//
// A personal item is the owner's own thing sold on the same account. It was
// never inventory, so it carries no cost, and the payment it sold in is
// marked personal: off the profit and loss, listed for the preparer.

import type pg from "pg";
import { z } from "zod";

export const ITEM_STATUSES = ["in_stock", "sold", "kept", "donated", "lost"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
/** Ways an item leaves other than selling, which a sale link sets. */
export const LEAVE_STATUSES = ["kept", "donated", "lost"] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

export const STATUS_LABELS: Record<ItemStatus, string> = {
  in_stock: "On hand",
  sold: "Sold",
  kept: "Kept for personal use",
  donated: "Donated",
  lost: "Lost, damaged or thrown out",
};

export interface Item {
  id: string;
  name: string;
  sku: string | null;
  lotId: string | null;
  lotName: string | null;
  expenseId: string | null;
  costMinor: number;
  acquiredOn: string;
  source: string | null;
  status: ItemStatus;
  leftOn: string | null;
  soldPaymentId: string | null;
  personal: boolean;
  note: string | null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const day = z.string().regex(ISO, "enter a date");
const money = z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/, "enter an amount like 12 or 12.50");
const optional = (max: number) => z.string().trim().max(max).transform((v) => v || null);

/** Amount string ("12.50") to minor units (1250), without floats. Two-decimal currencies only. */
export function toMinor(a: string): number {
  const [w, f = ""] = a.split(".");
  return Number(w) * 100 + Number((f + "00").slice(0, 2));
}

export const ItemInput = z.object({
  name: z.string().trim().min(1, "name the item").max(200),
  sku: optional(80),
  cost: money,
  acquiredOn: day,
  source: optional(120),
  note: optional(500),
  personal: z.boolean().default(false),
});
export type ItemInput = z.infer<typeof ItemInput>;

/**
 * One line of a lot's item list: "Name", "Name | SKU", or with a weight,
 * "Name | SKU | 3" (blank SKU allowed: "Name || 3").
 */
export interface LotLine { name: string; sku: string | null; weight: number }

export function parseLotLines(text: string): LotLine[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [name = "", sku = "", w = ""] = l.split("|").map((x) => x.trim());
    const weight = w === "" ? 1 : Number(w);
    if (!name) throw new Error("Each line needs an item name.");
    if (name.length > 200) throw new Error("An item name is too long.");
    if (sku.length > 80) throw new Error("A code is too long.");
    if (!Number.isFinite(weight) || weight <= 0 || weight > 1000) throw new Error(`"${name}" has a weight that isn't a positive number.`);
    return { name, sku: sku || null, weight };
  });
}

export const LotInput = z.object({
  name: z.string().trim().min(1, "name the lot").max(120),
  total: money,
  acquiredOn: day,
  source: optional(120),
  lines: z.string().max(20000),
});

/**
 * Splits a total over weights, in whole minor units, so the parts add up to
 * the total exactly. Leftover cents go to the parts with the largest
 * remainders, earliest first.
 */
export function splitCost(totalMinor: number, weights: readonly number[]): number[] {
  if (!weights.length) return [];
  const sum = weights.reduce((s, w) => s + w, 0);
  const exact = weights.map((w) => (totalMinor * w) / sum);
  const parts = exact.map(Math.floor);
  let left = totalMinor - parts.reduce((s, p) => s + p, 0);
  const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    parts[i]! += 1;
    left -= 1;
  }
  return parts;
}

const COLUMNS = `i.id, i.name, i.sku, i.lot_id, l.name AS lot_name, i.expense_id, i.cost_minor::bigint AS cost, to_char(i.acquired_on, 'YYYY-MM-DD') AS acquired_on,
  i.source, i.status::text AS status, to_char(i.left_on, 'YYYY-MM-DD') AS left_on, i.sold_payment_id, i.personal, i.note`;

const toItem = (r: Record<string, any>): Item => ({
  id: r.id, name: r.name, sku: r.sku, lotId: r.lot_id, lotName: r.lot_name, expenseId: r.expense_id, costMinor: Number(r.cost),
  acquiredOn: r.acquired_on, source: r.source, status: r.status, leftOn: r.left_on, soldPaymentId: r.sold_payment_id, personal: r.personal, note: r.note,
});

export type ItemFilter = "in_stock" | "left" | "all";

/** Items, newest first. `q` matches the name or code. */
export async function listItems(db: pg.ClientBase, businessId: string, opts: { filter?: ItemFilter; q?: string; limit?: number } = {}): Promise<Item[]> {
  const filter = opts.filter ?? "in_stock";
  const q = opts.q?.trim() ?? "";
  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM items i LEFT JOIN item_lots l ON l.id = i.lot_id
      WHERE i.business_id = $1 AND i.voided_at IS NULL
        AND ($2 = 'all' OR ($2 = 'in_stock') = (i.status = 'in_stock'))
        AND ($3 = '' OR i.name ILIKE '%' || $3 || '%' OR i.sku ILIKE '%' || $3 || '%')
      ORDER BY i.acquired_on DESC, i.created_at DESC
      LIMIT $4`,
    [businessId, filter, q.replace(/[%_\\]/g, (c) => `\\${c}`), opts.limit ?? 500],
  );
  return rows.map(toItem);
}

export async function getItem(db: pg.ClientBase, businessId: string, itemId: string): Promise<Item | null> {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM items i LEFT JOIN item_lots l ON l.id = i.lot_id WHERE i.business_id = $1 AND i.id = $2 AND i.voided_at IS NULL`, [businessId, itemId]);
  return rows[0] ? toItem(rows[0]) : null;
}

/** The items a payment sold. */
export async function itemsSoldIn(db: pg.ClientBase, businessId: string, paymentId: string): Promise<Item[]> {
  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM items i LEFT JOIN item_lots l ON l.id = i.lot_id WHERE i.business_id = $1 AND i.sold_payment_id = $2 AND i.voided_at IS NULL ORDER BY i.name`,
    [businessId, paymentId],
  );
  return rows.map(toItem);
}

export async function addItem(db: pg.ClientBase, businessId: string, x: ItemInput & { expenseId?: string | null }): Promise<string> {
  const { rows } = await db.query(
    `INSERT INTO items (business_id, name, sku, cost_minor, acquired_on, source, note, personal, expense_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [businessId, x.name, x.sku, x.personal ? 0 : toMinor(x.cost), x.acquiredOn, x.source, x.note, x.personal, x.expenseId ?? null],
  );
  return rows[0].id;
}

/** Adds a lot and its items, with the lot's price split over them by weight. Returns the number of items. */
export async function addLot(
  db: pg.ClientBase, businessId: string,
  x: { name: string; totalMinor: number; acquiredOn: string; source: string | null; lines: LotLine[]; expenseId?: string | null },
): Promise<number> {
  if (!x.lines.length) throw new Error("List at least one item in the lot.");
  if (x.lines.length > 500) throw new Error("A lot can hold at most 500 items.");
  const lot = (await db.query(
    "INSERT INTO item_lots (business_id, name, total_minor, acquired_on, expense_id) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [businessId, x.name, x.totalMinor, x.acquiredOn, x.expenseId ?? null],
  )).rows[0].id as string;
  const costs = splitCost(x.totalMinor, x.lines.map((l) => l.weight));
  for (const [i, l] of x.lines.entries()) {
    await db.query(
      `INSERT INTO items (business_id, name, sku, cost_minor, acquired_on, source, lot_id, expense_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [businessId, l.name, l.sku, costs[i], x.acquiredOn, x.source, lot, x.expenseId ?? null],
    );
  }
  return x.lines.length;
}

export async function updateItem(db: pg.ClientBase, businessId: string, itemId: string, x: ItemInput): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE items SET name = $3, sku = $4, cost_minor = $5, acquired_on = $6, source = $7, note = $8, personal = $9
      WHERE business_id = $1 AND id = $2 AND voided_at IS NULL`,
    [businessId, itemId, x.name, x.sku, x.personal ? 0 : toMinor(x.cost), x.acquiredOn, x.source, x.note, x.personal],
  );
  return (rowCount ?? 0) > 0;
}

/** Takes an item out of the list (entered by mistake). A sold item keeps its sale; unlink it first. */
export async function voidItem(db: pg.ClientBase, businessId: string, itemId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE items SET voided_at = now() WHERE business_id = $1 AND id = $2 AND voided_at IS NULL AND sold_payment_id IS NULL", [businessId, itemId],
  );
  return (rowCount ?? 0) > 0;
}

/** Marks an item as gone without a sale: kept, donated, or lost. */
export async function markLeft(db: pg.ClientBase, businessId: string, itemId: string, status: LeaveStatus, on: string): Promise<boolean> {
  if (!ISO.test(on)) throw new Error("Pick the date it left.");
  const { rowCount } = await db.query(
    `UPDATE items SET status = $3::item_status, left_on = $4 WHERE business_id = $1 AND id = $2 AND voided_at IS NULL AND status = 'in_stock'`,
    [businessId, itemId, status, on],
  );
  return (rowCount ?? 0) > 0;
}

/** Puts an item back on hand: undoes a sale link or a kept, donated or lost mark. */
export async function backInStock(db: pg.ClientBase, businessId: string, itemId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE items SET status = 'in_stock', left_on = NULL, sold_payment_id = NULL WHERE business_id = $1 AND id = $2 AND voided_at IS NULL`,
    [businessId, itemId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Records that an item sold in a payment: it leaves on the payment's date (in
 * the business's time zone). A personal item marks the payment personal too.
 */
export async function linkSale(db: pg.ClientBase, businessId: string, itemId: string, paymentId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE items i SET status = 'sold', sold_payment_id = p.id, left_on = greatest(i.acquired_on, app.local_date(p.business_id, p.occurred_at))
       FROM payments p
      WHERE i.business_id = $1 AND i.id = $2 AND i.voided_at IS NULL AND i.status = 'in_stock'
        AND p.business_id = $1 AND p.id = $3 AND p.voided_at IS NULL`,
    [businessId, itemId, paymentId],
  );
  if (!rowCount) return false;
  await db.query(
    `UPDATE payments SET personal = true WHERE business_id = $1 AND id = $2 AND NOT personal
        AND EXISTS (SELECT 1 FROM items WHERE business_id = $1 AND id = $3 AND personal)`,
    [businessId, paymentId, itemId],
  );
  return true;
}

/** Marks a sale as the owner's own things (off the profit and loss), or back as a business sale. */
export async function setPersonalSale(db: pg.ClientBase, businessId: string, paymentId: string, personal: boolean): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE payments SET personal = $3 WHERE business_id = $1 AND id = $2 AND voided_at IS NULL AND personal IS DISTINCT FROM $3",
    [businessId, paymentId, personal],
  );
  return (rowCount ?? 0) > 0;
}

/** In-stock items that could be the one a payment sold, best guess first: a code or name the payment mentions, then the oldest. */
export async function saleCandidates(db: pg.ClientBase, businessId: string, paymentId: string, q = "", limit = 20): Promise<Item[]> {
  const { rows } = await db.query(
    `WITH words AS (
       SELECT lower(coalesce(p.listing_sku, '') || ' ' || coalesce(p.listing_title, '') || ' ' || coalesce(p.product_key, '') || ' ' ||
              coalesce((SELECT string_agg(c.name, ' ') FROM payment_lines pl JOIN catalog_items c ON c.id = pl.catalog_item_id
                         WHERE pl.payment_id = p.id AND pl.voided_at IS NULL), '')) AS text
         FROM payments p WHERE p.business_id = $1 AND p.id = $2
     )
     SELECT ${COLUMNS},
            (i.sku IS NOT NULL AND position(lower(i.sku) IN w.text) > 0) AS by_code,
            (position(lower(i.name) IN w.text) > 0) AS by_name
       FROM items i LEFT JOIN item_lots l ON l.id = i.lot_id, words w
      WHERE i.business_id = $1 AND i.voided_at IS NULL AND i.status = 'in_stock'
        AND ($3 = '' OR i.name ILIKE '%' || $3 || '%' OR i.sku ILIKE '%' || $3 || '%')
      ORDER BY by_code DESC, by_name DESC, i.acquired_on, i.name
      LIMIT $4`,
    [businessId, paymentId, q.trim().replace(/[%_\\]/g, (c) => `\\${c}`), limit],
  );
  return rows.map(toItem);
}

export interface InventoryYear {
  year: number;
  /** Cost of items on hand on January 1. */
  startMinor: number;
  /** Cost of items that came in during the year. */
  boughtMinor: number;
  /** Cost of items the owner took for personal use during the year. */
  keptMinor: number;
  /** Purchases less items kept for personal use. */
  purchasesMinor: number;
  /** Cost of items on hand on December 31. */
  endMinor: number;
  /** Start + purchases - end. */
  costOfGoodsSoldMinor: number;
  /** The same, by how items left. */
  soldMinor: number;
  donatedMinor: number;
  lostMinor: number;
  /** Items on hand at the end of the year. */
  onHandCount: number;
  /** Items on hand with no cost recorded. */
  noCostCount: number;
}

/** The year's inventory figures, read from the items. Must run with the user's RLS context set. */
export async function inventoryYear(db: pg.ClientBase, businessId: string, year: number): Promise<InventoryYear> {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const r = (await db.query(
    `SELECT
       coalesce(sum(cost_minor) FILTER (WHERE acquired_on < $2 AND (left_on IS NULL OR left_on >= $2)), 0)::bigint AS start,
       coalesce(sum(cost_minor) FILTER (WHERE acquired_on BETWEEN $2 AND $3), 0)::bigint AS bought,
       coalesce(sum(cost_minor) FILTER (WHERE status = 'kept' AND left_on BETWEEN $2 AND $3), 0)::bigint AS kept,
       coalesce(sum(cost_minor) FILTER (WHERE acquired_on <= $3 AND (left_on IS NULL OR left_on > $3)), 0)::bigint AS "end",
       coalesce(sum(cost_minor) FILTER (WHERE status = 'sold' AND left_on BETWEEN $2 AND $3), 0)::bigint AS sold,
       coalesce(sum(cost_minor) FILTER (WHERE status = 'donated' AND left_on BETWEEN $2 AND $3), 0)::bigint AS donated,
       coalesce(sum(cost_minor) FILTER (WHERE status = 'lost' AND left_on BETWEEN $2 AND $3), 0)::bigint AS lost,
       count(*) FILTER (WHERE acquired_on <= $3 AND (left_on IS NULL OR left_on > $3))::int AS on_hand,
       count(*) FILTER (WHERE acquired_on <= $3 AND (left_on IS NULL OR left_on > $3) AND cost_minor = 0)::int AS no_cost
     FROM items WHERE business_id = $1 AND voided_at IS NULL AND NOT personal`,
    [businessId, from, to],
  )).rows[0];
  const start = Number(r.start), bought = Number(r.bought), kept = Number(r.kept), end = Number(r.end);
  const purchases = bought - kept;
  return {
    year, startMinor: start, boughtMinor: bought, keptMinor: kept, purchasesMinor: purchases, endMinor: end,
    costOfGoodsSoldMinor: start + purchases - end,
    soldMinor: Number(r.sold), donatedMinor: Number(r.donated), lostMinor: Number(r.lost),
    onHandCount: r.on_hand, noCostCount: r.no_cost,
  };
}

/** Cost of items on hand today, and how many. */
export async function onHand(db: pg.ClientBase, businessId: string): Promise<{ count: number; costMinor: number }> {
  const r = (await db.query(
    "SELECT count(*)::int AS n, coalesce(sum(cost_minor), 0)::bigint AS cost FROM items WHERE business_id = $1 AND voided_at IS NULL AND status = 'in_stock' AND NOT personal",
    [businessId],
  )).rows[0];
  return { count: r.n, costMinor: Number(r.cost) };
}

/** Item cost leaving the inventory in a period, for the profit and loss: sold, donated or lost (kept items leave purchases instead). */
export async function costOfItemsLeaving(db: pg.ClientBase, businessId: string, from: string, to: string) {
  const { rows } = await db.query(
    `SELECT i.id, i.name, i.status::text AS status, i.cost_minor::bigint AS cost, to_char(i.left_on, 'YYYY-MM-DD') AS date
       FROM items i
      WHERE i.business_id = $1 AND i.voided_at IS NULL AND NOT i.personal AND i.status IN ('sold', 'donated', 'lost')
        AND i.cost_minor > 0 AND i.left_on >= $2::date AND i.left_on < $3::date
      ORDER BY i.left_on, i.name`,
    [businessId, from, to],
  );
  return rows.map((r) => ({ id: r.id as string, name: r.name as string, status: r.status as ItemStatus, costMinor: Number(r.cost), date: r.date as string }));
}

/**
 * Sales in a marketplace business with nothing linked: payments with an item
 * line (or a shipping line) that aren't personal and sold no item. Royalty
 * and digital sales never need one.
 */
export async function salesWithoutItems(db: pg.ClientBase, businessId: string, limit = 50) {
  const { rows } = await db.query(
    `SELECT p.id, to_char(app.local_date(p.business_id, p.occurred_at), 'YYYY-MM-DD') AS date, p.gross_minor::bigint AS gross
       FROM payments p
      WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.status = 'completed' AND NOT p.personal
        AND EXISTS (SELECT 1 FROM payment_lines l WHERE l.payment_id = p.id AND l.voided_at IS NULL AND l.kind = 'product')
        AND NOT EXISTS (SELECT 1 FROM items i WHERE i.sold_payment_id = p.id AND i.voided_at IS NULL)
        AND EXISTS (SELECT 1 FROM items i WHERE i.business_id = p.business_id AND i.voided_at IS NULL)
      ORDER BY p.occurred_at DESC
      LIMIT $2`,
    [businessId, limit],
  );
  return rows.map((r) => ({ id: r.id as string, date: r.date as string, grossMinor: Number(r.gross) }));
}

/** Sales of the owner's own things in a period: off the profit and loss, listed for the preparer. `to` is exclusive. */
export async function personalSales(db: pg.ClientBase, businessId: string, from: string, to: string) {
  const { rows } = await db.query(
    `SELECT p.id, to_char(app.local_date(p.business_id, p.occurred_at), 'YYYY-MM-DD') AS date, p.gross_minor::bigint AS gross,
            (SELECT string_agg(i.name, ', ' ORDER BY i.name) FROM items i WHERE i.sold_payment_id = p.id AND i.voided_at IS NULL) AS items
       FROM payments p
      WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.status = 'completed' AND p.personal
        AND app.local_date(p.business_id, p.occurred_at) >= $2::date AND app.local_date(p.business_id, p.occurred_at) < $3::date
      ORDER BY p.occurred_at`,
    [businessId, from, to],
  );
  return rows.map((r) => ({ id: r.id as string, date: r.date as string, grossMinor: Number(r.gross), items: (r.items as string | null) ?? null }));
}

/**
 * Links sales to items by the seller's own code: each sale with a listing
 * code and no item yet takes the oldest item on hand with that code (first
 * in, first out). Sales with no code, or no item with it, are left for the
 * owner. Returns how many were linked.
 */
export async function autoLinkSales(db: pg.ClientBase, businessId: string): Promise<number> {
  const { rows } = await db.query(
    `SELECT p.id, p.listing_sku FROM payments p
      WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.status = 'completed' AND NOT p.personal AND p.listing_sku IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM items i WHERE i.sold_payment_id = p.id AND i.voided_at IS NULL)
        AND EXISTS (SELECT 1 FROM items i WHERE i.business_id = p.business_id AND i.voided_at IS NULL AND i.status = 'in_stock'
                     AND lower(i.sku) = lower(p.listing_sku) AND i.acquired_on <= app.local_date(p.business_id, p.occurred_at))
      ORDER BY p.occurred_at`,
    [businessId],
  );
  let n = 0;
  for (const r of rows) {
    const item = (await db.query(
      `SELECT i.id FROM items i, payments p
        WHERE p.id = $2 AND i.business_id = $1 AND i.voided_at IS NULL AND i.status = 'in_stock' AND lower(i.sku) = lower($3)
          AND i.acquired_on <= app.local_date(p.business_id, p.occurred_at)
        ORDER BY i.acquired_on, i.created_at LIMIT 1`,
      [businessId, r.id, r.listing_sku],
    )).rows[0];
    if (item && await linkSale(db, businessId, item.id, r.id)) n++;
  }
  return n;
}
