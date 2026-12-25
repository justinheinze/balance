import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { revalidateTag, unstable_cache } from "next/cache";
import { after } from "next/server";
import { NotKept, pack, unpack } from "@/core/keep";

export { NotKept };

// Answers the server keeps between taps, so that moving around the app
// doesn't ask the database the same thing again (and doesn't wake it when it
// has gone to sleep). They are kept on the server, beside the app, never on
// anyone's device.
//
// Every kept answer belongs to one business and is dropped the moment
// anything in that business changes: the ledger reports each transaction that
// wrote something (src/lib/db.ts), and writes that go around the ledger call
// businessChanged themselves. The hour's limit is a backstop only.

const BACKSTOP_SECONDS = 3600;
// Each version of the app keeps its own answers, so a new version never reads an older one's.
const BUILD = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
export const businessTag = (businessId: string) => `business:${businessId}`;
export const userTag = (userId: string) => `user:${userId}`;
// Work that runs after the response is sent (a sync, building the year-end
// package) drops kept answers under a second name. Next.js skips a drop made
// then if the same name was already dropped earlier in the request, which is
// exactly what happens when the request saved something before starting the
// work, so under one name the work's own changes would go unseen.
const lateTag = (businessId: string) => `business-late:${businessId}`;
const late = new AsyncLocalStorage<true>();

/**
 * Runs work once the response has been sent. Use this, not `after`, for
 * anything that saves: what it changes is then seen by the next screen.
 */
export function afterwards(fn: () => unknown): void {
  after(() => late.run(true, fn));
}

// A read that is about to be kept is watched: if anything is saved while it
// runs, it is not a plain read after all and its answer is not kept.
const watch = new AsyncLocalStorage<{ saved: boolean }>();
/** Runs fn and says whether anything was saved while it ran. */
export async function watched<T>(fn: () => Promise<T>): Promise<{ out: T; saved: boolean }> {
  const scope = { saved: false };
  const out = await watch.run(scope, fn);
  return { out, saved: scope.saved };
}

/** Something in this business changed: drop every answer kept about it. */
export function businessChanged(businessId: string) {
  const scope = watch.getStore();
  if (scope) scope.saved = true;
  forget(businessTag(businessId));
  if (late.getStore()) forget(lateTag(businessId));
}
/**
 * A client opened an invoice through their link. That happens with no member
 * and no business at hand, so the screens that show "opened by the client"
 * carry this mark and are dropped together.
 */
export const INVOICE_VIEWS = "invoice-views";
export function invoiceViewed() {
  forget(INVOICE_VIEWS);
}
/** The businesses this person belongs to changed (they set one up, or left one). */
export function userChanged(userId: string) {
  forget(userTag(userId));
}

function forget(tag: string) {
  try {
    // Gone at once: the next read asks the database, and is never handed the
    // old answer while a new one is fetched.
    revalidateTag(tag, { expire: 0 });
  } catch (e) {
    // Outside a request (tests, scripts) there is nothing kept to drop. While a
    // screen is being drawn Next.js refuses; that would leave an old answer in
    // place, so it is said out loud.
    if (process.env.NEXT_RUNTIME) console.warn(`[twopans] couldn't drop kept answers for ${tag}:`, (e as Error).message);
  }
}

/**
 * Keeps fn's answer for one business until that business changes. `key` names
 * the question and everything the answer depends on besides the business:
 * who is asking when people may see different things, and the day when the
 * answer follows the calendar.
 */
export async function keptForBusiness<T>(businessId: string, key: string[], fn: () => Promise<T>, extraTags: string[] = []): Promise<T> {
  const text = await unstable_cache(async () => pack((await fn()) ?? null), ["kept", BUILD, businessId, ...key], { tags: [businessTag(businessId), lateTag(businessId), ...extraTags], revalidate: BACKSTOP_SECONDS })();
  return unpack<T>(text);
}

/** Keeps fn's answer about one person for a few minutes, or until userChanged. */
export function keptForUser<T>(userId: string, key: string[], fn: () => Promise<T>): Promise<T> {
  return unstable_cache(fn, ["kept-user", BUILD, userId, ...key], { tags: [userTag(userId)], revalidate: 300 })();
}
