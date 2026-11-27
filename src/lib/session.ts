import "server-only";
import { redirect, notFound } from "next/navigation";
import { auth } from "./auth";
import { pool } from "./db";
import type { Actor } from "@/core/ledger";
import type { Role } from "@/core/roles";

export async function requireUserId(): Promise<string> {
  const session = await auth();
  if (!session?.user?.id) redirect("/signin");
  return session.user.id;
}

export interface Membership {
  businessId: string;
  name: string;
  role: Role;
}

/** Businesses the signed-in user belongs to (read through app.my_businesses under RLS). */
export async function myBusinesses(userId: string): Promise<Membership[]> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const { rows } = await db.query("SELECT business_id, name, role FROM app.my_businesses() ORDER BY name");
    await db.query("COMMIT");
    return rows.map((r) => ({ businessId: r.business_id, name: r.name, role: r.role }));
  } finally {
    db.release();
  }
}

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
