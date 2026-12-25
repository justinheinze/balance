import "server-only";
import { cache } from "react";
import { redirect, notFound } from "next/navigation";
import { auth } from "./auth";
import { DateTime } from "luxon";
import { ledger } from "./db";
import type { Actor } from "@/core/ledger";
import { keptForBusiness, keptForUser, NotKept, userTag, watched } from "./kept";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { can, type Role } from "@/core/roles";
import { READ_ONLY_MESSAGE, readOnlyRole } from "@/core/billing";
import { billingFor, billingOn, type BillingView } from "./billing";

// A screen's frame and the screen itself both ask who is signed in and which
// businesses they belong to. Within one request the answer is worked out once.
const currentSession = cache(() => auth());

export async function requireUserId(): Promise<string> {
  const session = await currentSession();
  if (!session?.user?.id) redirect("/signin");
  return session.user.id;
}

export interface Membership {
  businessId: string;
  name: string;
  role: Role;
}

/**
 * A membership as a screen sees it. `role` is what the person can do right
 * now: in a business that is read-only until it's paid for, an owner or
 * bookkeeper can only do what an accountant can. `realRole` is the role they
 * hold, for the few things that must still work then (billing, deleting the business).
 */
export interface OpenMembership extends Membership {
  actor: Actor;
  businesses: Membership[];
  realRole: Role;
  /** Where the business stands on paying for a hosted copy; null when billing is off. */
  billing: BillingView | null;
}

/** Asks the database which businesses this user belongs to (through app.my_businesses under RLS). */
async function readBusinesses(userId: string): Promise<Membership[]> {
  const answers = await ledger.ask({ userId }, [{ text: "SELECT business_id, name, role FROM app.my_businesses() ORDER BY name", values: [] }]);
  return answers[0]!.rows.map((r) => ({ businessId: r.business_id, name: r.name, role: r.role }));
}

/**
 * Businesses the signed-in user belongs to, for the launch screen. Kept for a
 * few minutes (src/lib/kept.ts). Nothing is decided on this alone: opening a
 * business checks membership again with requireMembership.
 */
export const myBusinesses = cache((userId: string): Promise<Membership[]> => keptForUser(userId, ["businesses"], () => readBusinesses(userId)));

/**
 * The signed-in user's membership in the business in the URL, or 404. The
 * answer is kept until anything in that business changes, which includes
 * every invite, role change and removal, so a removed member is out at once.
 */
export const requireMembership = cache(async (businessId: string): Promise<OpenMembership> => {
  const userId = await requireUserId();
  if (!UUID.test(businessId)) notFound();
  const businesses = await keptForBusiness(businessId, ["membership", userId], () => readBusinesses(userId), [userTag(userId)]);
  const m = businesses.find((b) => b.businessId === businessId);
  if (!m) notFound();
  const billing = billingOn() ? await billingFor(businessId) : null;
  return { ...m, role: billing?.locked ? readOnlyRole(m.role) : m.role, realRole: m.role, billing, actor: { userId, businessId }, businesses };
});

/**
 * Why a member can't do something: the business is read-only until it's paid
 * for, or their role doesn't allow it. A form left open while a trial or
 * subscription ended is refused with the first, not told its owner has the wrong role.
 */
export function whyNot(m: OpenMembership, roleMessage: string): string {
  return m.billing?.locked && m.role !== m.realRole ? READ_ONLY_MESSAGE : roleMessage;
}

/**
 * May this member take the books out (Export, the year-end package)? Their
 * own role has to allow it as well as the one they have for now: a bookkeeper
 * reads like an accountant while the business is read-only, and gains nothing by it.
 */
export function canExport(m: Pick<OpenMembership, "role" | "realRole">): boolean {
  return can(m.role, "exportData") && can(m.realRole, "exportData");
}

/** Where a member lands in a business: accountants on Reports, everyone else on Today. */
export function homeFor(m: Membership): string {
  return m.role === "accountant" ? `/b/${m.businessId}/reports` : `/b/${m.businessId}`;
}

/** A business's currency and time zone, kept until the business changes. */
export function businessBasics(m: { actor: Actor }): Promise<{ currency: string; timeZone: string }> {
  return basicsOnce(m.actor.userId, m.actor.businessId);
}
// Several parts of one screen ask at the same moment; within a request the question goes out once.
const basicsOnce = cache((userId: string, businessId: string) => keptForBusiness(businessId, ["basics"], async () => {
  const answers = await ledger.ask({ userId, businessId }, [{ text: "SELECT currency, time_zone FROM businesses WHERE id = $1", values: [businessId] }]);
  const b = answers[0]!.rows[0];
  return { currency: (b?.currency as string | undefined) ?? "USD", timeZone: (b?.time_zone as string | undefined) ?? "UTC" };
}));

/**
 * Keeps what a screen read from the books until anything in the business
 * changes (src/lib/kept.ts). Kept per person, because staff see only their own
 * entries, and per day in the business's time zone, because "today",
 * "overdue" and "this month" move with the calendar even when nothing is saved.
 */
export async function keptScreen<T>(m: { actor: Actor }, key: string[], fn: (today: string) => Promise<T>, alsoDroppedBy: string[] = []): Promise<T> {
  const { timeZone } = await businessBasics(m);
  const today = DateTime.now().setZone(timeZone).toISODate()!;
  return keptForBusiness(m.actor.businessId, ["screen", m.actor.userId, today, ...key], () => fn(today), alsoDroppedBy);
}

type Db = Parameters<Parameters<typeof ledger.tx>[1]>[0];
const warned = new Set<string>();

/**
 * ledger.tx for a screen that only reads: what it read is kept until anything
 * in the business changes (keptScreen), so showing the screen again asks the
 * database nothing. `label` names the place in the code; `inputs` is everything
 * from the address that the read depends on (the route's ids and the query).
 *
 * It never keeps an answer it can't stand behind: if the transaction turned
 * out to save something, or read something that isn't plain data, the fresh
 * answer is used and nothing is kept, so it runs in full every time, as before.
 */
export function keptRead<T>(m: { actor: Actor }, label: string, inputs: unknown[], fn: (db: Db) => Promise<T>, alsoDroppedBy: string[] = []): Promise<T> {
  return keptCall(m, label, inputs, () => ledger.tx(m.actor, fn), alsoDroppedBy);
}

/** keptRead for a loader that opens its own transactions. The same promises hold. */
export async function keptCall<T>(m: { actor: Actor }, label: string, inputs: unknown[], fn: () => Promise<T>, alsoDroppedBy: string[] = []): Promise<T> {
  let fresh: { value: T } | undefined;
  try {
    return await keptScreen(m, [label, JSON.stringify(inputs)], async () => {
      const { out, saved } = await watched(fn);
      fresh = { value: out };
      if (saved) throw new NotKept("the read also saved something");
      return out;
    }, alsoDroppedBy);
  } catch (e) {
    if (!fresh || !(e instanceof NotKept)) throw e;
    if (process.env.NODE_ENV !== "production" || process.env.KEPT_DEBUG) {
      if (!warned.has(label)) console.warn(`[twopans] ${label} isn't kept: ${e.message}`);
      warned.add(label);
    }
    return fresh.value;
  }
}
