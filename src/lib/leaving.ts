import "server-only";
import { beginAs } from "@/core/ledger";
import { forgetSessionVersion } from "./auth";
import { BillingError, cancelSubscription } from "./billing";
import { ledger, pool } from "./db";
import { removeSampleFiles as removeBusinessFiles } from "./demo";
import { businessChanged, userChanged } from "./kept";
import type { OpenMembership } from "./session";

// Leaving: deleting a business, and deleting an account (migration 0047).
// Both are for good, and both must work for a business that is read-only
// until it's paid for, so neither goes through the ledger's usual
// transaction: that one asks the billing gate first, and a read-only
// business would never get to delete itself.

/** Something stopped a deletion; the message is safe to show. */
export class LeavingError extends Error {}

const CHECK_VIOLATION = "23514";

/** Runs one statement as the person, in its own transaction, without the billing gate. */
async function asPerson<T>(userId: string, businessId: string | undefined, fn: (q: (sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query(beginAs(userId, businessId));
    const out = await fn(async (sql, values) => (await db.query(sql, values)).rows);
    await db.query("COMMIT");
    return out;
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}

/**
 * Deletes a business and everything in it: its records, its receipts and
 * year-end packages, and every member's access. Its subscription is ended
 * first, so nobody goes on paying for books that are gone. Owners only; the
 * database checks that again, and that the name was typed back.
 */
export async function deleteBusiness(m: OpenMembership, typedName: string): Promise<void> {
  if (m.realRole !== "owner") throw new LeavingError("Only an owner can delete a business.");
  if (typedName.trim().toLowerCase() !== m.name.trim().toLowerCase()) throw new LeavingError("That isn't the business's name. Type it exactly as it's shown.");
  try {
    await cancelSubscription(m.actor);
  } catch (e) {
    if (!(e instanceof BillingError)) throw e;
    throw new LeavingError("The subscription couldn't be ended just now, so nothing was deleted. Try again in a minute.");
  }
  try {
    await asPerson(m.actor.userId, m.businessId, (q) => q("SELECT app.delete_business($1, $2)", [m.businessId, typedName]));
  } catch (e) {
    if ((e as { code?: string }).code === CHECK_VIOLATION) throw new LeavingError("That isn't the business's name. Type it exactly as it's shown.");
    throw e;
  }
  await removeBusinessFiles(m.businessId);
  businessChanged(m.businessId);
  userChanged(m.actor.userId);
}

/** The businesses only this person owns: each must be deleted or given another owner before their account can go. */
export async function onlyOwnerOf(userId: string): Promise<{ businessId: string; name: string }[]> {
  const rows = (await ledger.ask({ userId }, [{ text: "SELECT business_id, name FROM app.only_owner_of()", values: [] }]))[0]!.rows;
  return rows.map((r) => ({ businessId: r.business_id as string, name: r.name as string }));
}

/**
 * Deletes the person's account: their email, name, passkeys, linked
 * sign-ins, devices and connected assistants go, every membership ends, and
 * every sign-in stops working. What they entered in businesses that still
 * exist stays in those books without their name.
 */
export async function deleteAccount(userId: string): Promise<void> {
  let left: string[];
  try {
    left = await asPerson(userId, undefined, async (q) => (await q("SELECT app.delete_account() AS b")).map((r) => r.b as string));
  } catch (e) {
    if ((e as { code?: string }).code === CHECK_VIOLATION) throw new LeavingError("Delete the businesses only you own, or give them another owner, first.");
    throw e;
  }
  for (const b of left) businessChanged(b);
  userChanged(userId);
  forgetSessionVersion(userId);
}
