// Locking a closed period. The database refuses any entry dated on or before
// `businesses.locked_through` (migration 0031); this is the small amount of
// code around that rule: reading and setting the date, and recognizing the
// refusal so screens can say what happened.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { DateTime } from "luxon";

/** The SQLSTATE the database raises when an entry falls in the locked period. */
export const BOOKS_LOCKED_CODE = "BK001";
/** Marks the error for the error screen, which in production sees only `digest`. */
export const BOOKS_LOCKED_DIGEST = "BOOKS_LOCKED";

/** The same mark for a business that is read-only until it's paid for (src/core/billing.ts). Kept here so the error screen needs nothing else. */
export const READ_ONLY_DIGEST = "BILLING_READ_ONLY";

/** An entry was dated in the locked period. The message is safe to show. */
export class BooksLockedError extends Error {
  digest = BOOKS_LOCKED_DIGEST;
}

/** Raised for problems the owner can fix; the message is safe to show. */
export class LockError extends Error {}

export function isBooksLocked(e: unknown): e is { code: string; message: string } {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === BOOKS_LOCKED_CODE;
}

/** Turns the database's refusal into a BooksLockedError; anything else is returned as it came. */
export function asBooksLocked(e: unknown): unknown {
  return isBooksLocked(e) ? new BooksLockedError(e.message) : e;
}

/** The day the books are locked through (YYYY-MM-DD), or null. */
export async function lockedThrough(db: pg.ClientBase, businessId: string): Promise<string | null> {
  const r = (await db.query("SELECT locked_through::text AS d FROM businesses WHERE id = $1", [businessId])).rows[0];
  return r?.d ?? null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Locks the books through a day, or unlocks them with null. Owners only (row-level security refuses anyone else). */
export async function setLock(db: pg.ClientBase, businessId: string, through: string | null): Promise<void> {
  if (through !== null && (!ISO.test(through) || !DateTime.fromISO(through).isValid)) throw new LockError("Choose a date.");
  try {
    const res = await db.query("UPDATE businesses SET locked_through = $2::date WHERE id = $1", [businessId, through]);
    if (res.rowCount !== 1) throw new LockError("Only an owner can lock or unlock the books.");
  } catch (e) {
    if (e instanceof LockError) throw e;
    if (/day that has ended/.test((e as Error).message ?? "")) throw new LockError("Choose a day before today. Locking today would stop new entries.");
    throw e;
  }
}

/** True when a day (YYYY-MM-DD) falls in the locked period. */
export function isLocked(through: string | null, day: string): boolean {
  return through !== null && day <= through;
}

/** "Dec 31, 2025" */
export function lockLabel(through: string): string {
  return DateTime.fromISO(through).toFormat("LLL d, yyyy");
}
