import "server-only";
import pg from "pg";
import { Ledger } from "@/core/ledger";

// DATABASE_URL is the Neon connection string for ledger_app_login (never the
// owner role), set by hand in Vercel. See db/README.md.
const globalForDb = globalThis as unknown as { pool?: pg.Pool };

export const pool =
  globalForDb.pool ??
  new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 10_000 });
if (process.env.NODE_ENV !== "production") globalForDb.pool = pool;

export const ledger = new Ledger(pool);
