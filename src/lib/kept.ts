import "server-only";
import { revalidateTag, unstable_cache } from "next/cache";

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
export const businessTag = (businessId: string) => `business:${businessId}`;
export const userTag = (userId: string) => `user:${userId}`;

/** Something in this business changed: drop every answer kept about it. */
export function businessChanged(businessId: string) {
  forget(businessTag(businessId));
}
/** The businesses this person belongs to changed (they set one up, or left one). */
export function userChanged(userId: string) {
  forget(userTag(userId));
}

function forget(tag: string) {
  try {
    revalidateTag(tag);
  } catch (e) {
    // Outside a request (tests, scripts) there is nothing kept to drop. While a
    // screen is being drawn Next.js refuses; that would leave an old answer in
    // place, so it is said out loud.
    if (process.env.NEXT_RUNTIME) console.warn(`[balance] couldn't drop kept answers for ${tag}:`, (e as Error).message);
  }
}

/**
 * Keeps fn's answer for one business until that business changes. `key` names
 * the question and everything the answer depends on besides the business.
 */
export function keptForBusiness<T>(businessId: string, key: string[], fn: () => Promise<T>, extraTags: string[] = []): Promise<T> {
  return unstable_cache(fn, ["kept", businessId, ...key], { tags: [businessTag(businessId), ...extraTags], revalidate: BACKSTOP_SECONDS })();
}

/** Keeps fn's answer about one person for a few minutes, or until userChanged. */
export function keptForUser<T>(userId: string, key: string[], fn: () => Promise<T>): Promise<T> {
  return unstable_cache(fn, ["kept-user", userId, ...key], { tags: [userTag(userId)], revalidate: 300 })();
}
