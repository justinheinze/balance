import "server-only";
import pg from "pg";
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
  pool.on("error", (e) => console.warn("[balance] idle database connection closed:", e.message));
}
if (process.env.NODE_ENV !== "production") globalForDb.pool = pool;

// Every transaction that changed something drops the answers kept about that business.
export const ledger = new Ledger(pool, { onWrite: businessChanged });
