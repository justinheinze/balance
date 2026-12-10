import "server-only";
import { cache } from "react";
import { redirect, notFound } from "next/navigation";
import { auth } from "./auth";
import { pool } from "./db";
import { beginAs, type Actor } from "@/core/ledger";
import type { Role } from "@/core/roles";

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

/** Businesses the signed-in user belongs to (read through app.my_businesses under RLS). */
export const myBusinesses = cache(async (userId: string): Promise<Membership[]> => {
  const db = await pool.connect();
  try {
    await db.query(beginAs(userId));
    const { rows } = await db.query("SELECT business_id, name, role FROM app.my_businesses() ORDER BY name");
    await db.query("COMMIT");
    return rows.map((r) => ({ businessId: r.business_id, name: r.name, role: r.role }));
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    db.release();
  }
});

/** The signed-in user's membership in the business in the URL, or 404. */
export async function requireMembership(businessId: string): Promise<Membership & { actor: Actor; businesses: Membership[] }> {
  const userId = await requireUserId();
  const businesses = await myBusinesses(userId);
  const m = businesses.find((b) => b.businessId === businessId);
  if (!m) notFound();
  return { ...m, actor: { userId, businessId }, businesses };
}

/** Where a member lands in a business: accountants on Reports, everyone else on Today. */
export function homeFor(m: Membership): string {
  return m.role === "accountant" ? `/b/${m.businessId}/reports` : `/b/${m.businessId}`;
}
