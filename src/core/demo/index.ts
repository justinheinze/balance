// Fills a sample business with made-up books, right after onboarding.
//
// Only a business marked in demo_businesses (which only onboarding can do, in
// the transaction that creates it, and only while demo mode is on) can be
// filled, and only while it is still empty. Everything is written as the
// signed-in owner, so row-level security checks every row like any other.
//
// The rows go in with one statement per table rather than through the
// per-record ledger pipeline, so a year of books takes a second or two
// instead of minutes. The generator builds them exactly as the ledger would
// (default categories, deposit links, raw events and external references).

import { createHash } from "node:crypto";
import type pg from "pg";
import type { Actor } from "../ledger";
import { DEMO_TABLES, generateDemoBooks, type DemoDataset, type DemoInput, type ReceiptPlan } from "./generate";
import { sampleReceiptPdf } from "./receipt";
import { seedDemoInvoices } from "./invoices";

export { DEMO_SOURCE } from "./generate";

/** The rate a sample business gets when the owner collects sales tax but left the rate for later. */
export const SAMPLE_RATE_MILLI_PCT = 8250;

export interface SeedDeps {
  now?: Date;
  /** Stores a receipt file privately at this pathname. Leave out to skip receipts (tests, no blob store). */
  storeReceipt?: (pathname: string, bytes: Uint8Array, contentType: string) => Promise<boolean>;
}

export class DemoError extends Error {}

/** True when the business is a sample. Must run with the user's RLS context set. */
export async function isDemoBusiness(db: pg.ClientBase, businessId: string): Promise<boolean> {
  return ((await db.query("SELECT 1 FROM demo_businesses WHERE business_id = $1", [businessId])).rowCount ?? 0) > 0;
}

/** Reads what the generator needs from the business's onboarding answers and settings. */
export async function loadDemoInput(db: pg.ClientBase, actor: Actor, now: Date): Promise<DemoInput> {
  const b = actor.businessId;
  const biz = (await db.query("SELECT time_zone, currency FROM businesses WHERE id = $1", [b])).rows[0];
  if (!biz) throw new DemoError("Business not found");
  const p = (await db.query(
    `SELECT business_type::text, work_locations, sells_retail, collects_sales_tax, sells_gift_cards, sells_packages, practitioner_arrangement::text,
            payment_channels, bank_feed_mode::text, marketplace_sells, sells_personal_items FROM business_profiles WHERE business_id = $1`, [b],
  )).rows[0] ?? {};
  const t = (await db.query(
    `SELECT sales_tax_filing_frequency::text AS filing, sales_tax_taxable_default::text AS taxable, gift_card_tracking::text AS gc,
            estimate_set_aside_bps, estimate_periods::text AS periods, missing_receipt_threshold_minor
       FROM business_tax_settings WHERE business_id = $1`, [b],
  )).rows[0] ?? {};
  let rates = (await db.query(
    "SELECT id, rate_milli_pct FROM sales_tax_rates WHERE business_id = $1 AND archived_at IS NULL ORDER BY sort_order, created_at", [b],
  )).rows.map((x) => ({ id: x.id as string, rateMilliPct: x.rate_milli_pct as number }));
  // Collects sales tax but the rate was left for later: a clearly named sample rate, so the sales tax screens have numbers.
  if (p.collects_sales_tax !== false && rates.length === 0) {
    const { rows } = await db.query(
      "INSERT INTO sales_tax_rates (business_id, name, rate_milli_pct) VALUES ($1, 'Sales tax (sample rate)', $2) RETURNING id",
      [b, SAMPLE_RATE_MILLI_PCT],
    );
    rates = [{ id: rows[0].id, rateMilliPct: SAMPLE_RATE_MILLI_PCT }];
  }
  if (p.collects_sales_tax === false) rates = [];
  const categories = Object.fromEntries((await db.query(
    "SELECT template_key, id FROM categories WHERE business_id = $1 AND template_key IS NOT NULL", [b],
  )).rows.map((x) => [x.template_key, x.id]));
  const defaults = Object.fromEntries((await db.query(
    "SELECT purpose, category_id FROM category_defaults WHERE business_id = $1", [b],
  )).rows.map((x) => [x.purpose, x.category_id]));
  return {
    businessId: b, userId: actor.userId, timeZone: biz.time_zone, currency: biz.currency, now,
    profile: {
      businessType: p.business_type ?? null,
      workLocations: p.work_locations ?? null,
      sellsRetail: p.sells_retail ?? null, collectsSalesTax: p.collects_sales_tax ?? null, sellsGiftCards: p.sells_gift_cards ?? null,
      sellsPackages: p.sells_packages ?? null, practitionerArrangement: p.practitioner_arrangement ?? null,
      paymentChannels: p.payment_channels ?? null, bankFeedMode: p.bank_feed_mode ?? null,
      marketplaceSells: p.marketplace_sells ?? null, sellsPersonalItems: p.sells_personal_items ?? null,
    },
    tax: {
      salesTaxFiling: t.filing ?? null, taxableDefault: t.taxable ?? null, giftCardTracking: t.gc === "per_card" ? "per_card" : "total",
      setAsideBps: t.estimate_set_aside_bps ?? null, estimatePeriods: t.periods === "uneven" ? "uneven" : "quarters",
      receiptThresholdMinor: t.missing_receipt_threshold_minor === null || t.missing_receipt_threshold_minor === undefined ? null : Number(t.missing_receipt_threshold_minor),
    },
    rates, categories, defaults,
  };
}

/**
 * Fills the sample business selected for this transaction. Call inside the
 * caller's transaction (with app.user_id and app.business_id set), so a
 * failure leaves nothing behind.
 */
export async function seedDemoBusiness(db: pg.ClientBase, actor: Actor, deps: SeedDeps = {}): Promise<DemoDataset["summary"]> {
  if (!(await isDemoBusiness(db, actor.businessId))) throw new DemoError("Only a sample business can be filled with sample data.");
  if ((await db.query("SELECT 1 FROM raw_events WHERE business_id = $1 LIMIT 1", [actor.businessId])).rowCount) {
    throw new DemoError("This sample business already has data.");
  }
  const input = await loadDemoInput(db, actor, deps.now ?? new Date());
  const data = generateDemoBooks(input);
  for (const table of DEMO_TABLES) await bulkInsert(db, table, data.rows[table]);
  await seedDemoInvoices(db, actor, input.now);
  if (deps.storeReceipt) await storeReceipts(db, actor, input.currency, data.receipts, deps.storeReceipt);
  // So the first screens after the fill get good query plans.
  await db.query("SELECT app.refresh_demo_statistics()");
  return data.summary;
}

const typeCache = new Map<string, Map<string, string>>();

/** Column types for a table, so rows can go in through jsonb_to_recordset. */
async function columnTypes(db: pg.ClientBase, table: string): Promise<Map<string, string>> {
  let types = typeCache.get(table);
  if (!types) {
    const { rows } = await db.query(
      `SELECT attname, format_type(atttypid, atttypmod) AS type FROM pg_attribute
        WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`,
      [table],
    );
    types = new Map(rows.map((x) => [x.attname as string, x.type as string]));
    typeCache.set(table, types);
  }
  return types;
}

const CHUNK = 1000;

/** Inserts rows (objects keyed by column) in a few statements. */
export async function bulkInsert(db: pg.ClientBase, table: string, rows: Record<string, unknown>[]): Promise<void> {
  if (rows.length === 0) return;
  if (!(DEMO_TABLES as readonly string[]).includes(table) && table !== "receipts") throw new Error(`Not a sample table: ${table}`);
  const types = await columnTypes(db, table);
  const cols = Object.keys(rows[0]!);
  for (const c of cols) if (!types.has(c)) throw new Error(`${table} has no column ${c}`);
  const quoted = cols.map((c) => `"${c}"`).join(", ");
  const defs = cols.map((c) => `"${c}" ${types.get(c)}`).join(", ");
  for (let i = 0; i < rows.length; i += CHUNK) {
    await db.query(
      `INSERT INTO ${table} (${quoted}) SELECT ${quoted} FROM jsonb_to_recordset($1::jsonb) AS x(${defs})`,
      [JSON.stringify(rows.slice(i, i + CHUNK))],
    );
  }
}

/** Draws each receipt, stores it, and links the ones that stored. A few at a time. */
async function storeReceipts(
  db: pg.ClientBase, actor: Actor, currency: string, plans: ReceiptPlan[],
  store: NonNullable<SeedDeps["storeReceipt"]>,
): Promise<void> {
  const rows: Record<string, unknown>[] = [];
  const queue = [...plans];
  const worker = async () => {
    for (let plan = queue.shift(); plan; plan = queue.shift()) {
      const bytes = await sampleReceiptPdf(plan, currency);
      const pathname = `receipts/${actor.businessId}/${plan.expenseId}/sample-${createHash("sha256").update(plan.expenseId).digest("hex").slice(0, 12)}.pdf`;
      if (!(await store(pathname, bytes, "application/pdf").catch(() => false))) continue;
      rows.push({
        business_id: actor.businessId, expense_id: plan.expenseId, blob_pathname: pathname, content_type: "application/pdf",
        byte_size: bytes.byteLength, sha256: `\\x${createHash("sha256").update(bytes).digest("hex")}`,
        uploaded_by: actor.userId, uploaded_at: plan.uploadedAt,
      });
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  await bulkInsert(db, "receipts", rows);
}
