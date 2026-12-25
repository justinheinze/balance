// Test database helpers. DB-backed tests need two URLs for the same scratch
// database, with all migrations applied (db/tests/run.sh or drizzle-kit migrate):
//   TEST_DATABASE_URL      owner role, for setup only
//   TEST_APP_DATABASE_URL  a login role that is a member of ledger_app, so
//                          row-level security applies exactly as in production
// Without them, DB-backed tests are skipped locally (CI sets both).

import pg from "pg";
import { randomUUID } from "node:crypto";

export const hasDb = Boolean(process.env.TEST_DATABASE_URL && process.env.TEST_APP_DATABASE_URL);

let ownerPool: pg.Pool | undefined;
let appPool: pg.Pool | undefined;

export function owner(): pg.Pool {
  return (ownerPool ??= new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 2 }));
}
export function app(): pg.Pool {
  // Sends statements ahead as the running app does (src/lib/db.ts); DB_PIPELINE=off runs the suite the other way.
  return (appPool ??= new pg.Pool({ connectionString: process.env.TEST_APP_DATABASE_URL, max: 4, pipeline: process.env.DB_PIPELINE !== "off" }));
}
export async function closePools() {
  await ownerPool?.end();
  await appPool?.end();
  ownerPool = appPool = undefined;
}

export interface TestBusiness {
  businessId: string;
  ownerUserId: string;
  currency: string;
  timeZone: string;
}

/** A brand-new fake business with seeded categories, owned by a new fake user. */
export async function newBusiness(name = "Willow Wellness (fake)", businessType = "wellness"): Promise<TestBusiness> {
  const userId = randomUUID();
  await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [userId, `owner-${userId}@example.test`]);
  const client = await app().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const { rows } = await client.query(
      "SELECT app.create_business($1, 'single_member_llc', 'America/Chicago', $2::business_type) AS id",
      [name, businessType],
    );
    await client.query("COMMIT");
    return { businessId: rows[0].id, ownerUserId: userId, currency: "USD", timeZone: "America/Chicago" };
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

/** Row counts per table for one business, read as the owner role. */
export async function counts(businessId: string) {
  const tables = [
    "raw_events", "parties", "payments", "payment_lines", "payment_tenders", "refunds",
    "refund_lines", "fees", "payouts", "payout_items", "expenses", "expense_lines",
    "bank_transactions", "external_refs",
  ];
  const out: Record<string, number> = {};
  for (const t of tables) {
    const { rows } = await owner().query(`SELECT count(*)::int AS n FROM ${t} WHERE business_id = $1`, [businessId]);
    out[t] = rows[0].n;
  }
  return out;
}
