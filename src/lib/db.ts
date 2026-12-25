import "server-only";
import pg from "pg";
import { billingConfig } from "@/core/billing";
import { Ledger } from "@/core/ledger";
import { businessChanged } from "./kept";

// DATABASE_URL is the Neon connection string for ledger_app_login (never the
// owner role), set by hand in Vercel. See db/README.md.
const globalForDb = globalThis as unknown as { pool?: pg.Pool };

function sendAhead(): boolean {
  return !["off", "false", "0", "no"].includes((process.env.DB_PIPELINE ?? "").trim().toLowerCase());
}

export const pool =
  globalForDb.pool ??
  // Connections are kept for a minute between taps: opening one costs several
  // trips to the database, and at 10 seconds nearly every tap paid for it again.
  // pipeline: statements that don't wait on each other's answers share a trip,
  // which is most of what an import or a save sends (src/core/ledger.ts).
  // DB_PIPELINE=off goes back to one statement per trip, for a database proxy
  // that can't take several at once.
  new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 60_000, pipeline: sendAhead() });
if (!globalForDb.pool) {
  // A connection the database closed while it sat unused is dropped quietly; the next query opens another.
  pool.on("error", (e) => console.warn("[twopans] idle database connection closed:", e.message));
}
if (process.env.NODE_ENV !== "production") globalForDb.pool = pool;

// Every transaction that changed something drops the answers kept about that business (`saved`, below).
// A host that charges for its copy also has each transaction ask the database
// whether the business is read-only for now (src/core/billing.ts); a copy
// with billing off sends exactly what it always did.
const trialDays = billingConfig()?.trialDays;

// For the operator's page: when a business last saved something. One small
// statement, sent at most every ten minutes for each business from this
// server and never waited for, so a save is no slower for it.
const NOTE_EVERY_MS = 10 * 60_000;
const lastNoted = new Map<string, number>();
function saved(businessId: string) {
  businessChanged(businessId);
  const now = Date.now();
  if (now - (lastNoted.get(businessId) ?? 0) < NOTE_EVERY_MS) return;
  if (lastNoted.size > 5000) lastNoted.clear();
  lastNoted.set(businessId, now);
  pool.query("SELECT app.note_activity($1)", [businessId]).catch(() => lastNoted.delete(businessId));
}

export const ledger = new Ledger(pool, { onWrite: saved, billingTrialDays: trialDays });

/**
 * For taking the books out: building, sharing and removing the year-end
 * package. It never asks whether the business is read-only, because a
 * business that has stopped paying must still be able to leave with
 * everything. Row-level security applies exactly as it does everywhere else.
 * Nothing that records in the books may use it.
 */
export const exportLedger = trialDays === undefined ? ledger : new Ledger(pool, { onWrite: saved });
