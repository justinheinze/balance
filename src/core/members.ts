// Who can get into a business, and as what. Owners manage this; the database
// enforces it (row-level security on memberships, plus the rule that a
// business always keeps one owner). A member is identified by the email they
// sign in with: adding someone creates their login if they don't have one,
// and they get in by signing in with that address.
//
// Every function must run inside a transaction with the user's RLS context set.

import type pg from "pg";
import { z } from "zod";
import type { Role } from "./roles";

export const ROLES = ["owner", "bookkeeper", "staff", "accountant"] as const satisfies readonly Role[];

export interface Member {
  userId: string;
  email: string;
  name: string | null;
  role: Role;
  /** Has signed in at least once. */
  hasSignedIn: boolean;
  addedOn: string;
}

/** Raised for problems the person can fix; the message is safe to show. */
export class MemberError extends Error {}

const Email = z.email().max(254);

function explain(e: unknown): never {
  const err = e as { code?: string; message?: string };
  if (err.code === "23514" && /at least one owner/.test(err.message ?? "")) {
    throw new MemberError("A business needs at least one owner. Make someone else an owner first.");
  }
  if (err.code === "42501") throw new MemberError("Only an owner can manage members.");
  throw e;
}

/** Active members, owners first. Owners see everyone; others see only themselves (RLS). */
export async function listMembers(db: pg.ClientBase, businessId: string): Promise<Member[]> {
  const { rows } = await db.query(
    `SELECT m.user_id, u.email, u.name, m.role, u.email_verified IS NOT NULL AS has_signed_in,
            to_char(m.created_at AT TIME ZONE b.time_zone, 'YYYY-MM-DD') AS added_on
       FROM memberships m JOIN auth.users u ON u.id = m.user_id JOIN businesses b ON b.id = m.business_id
      WHERE m.business_id = $1 AND m.revoked_at IS NULL
      ORDER BY array_position(ARRAY['owner','bookkeeper','staff','accountant']::membership_role[], m.role), u.email`,
    [businessId],
  );
  return rows.map((r) => ({ userId: r.user_id, email: r.email, name: r.name, role: r.role, hasSignedIn: r.has_signed_in, addedOn: r.added_on }));
}

/**
 * Gives the person with this email a role in the business. Someone removed
 * earlier is let back in; someone already a member is refused, so a role is
 * never changed by accident from the add form.
 */
export async function addMember(db: pg.ClientBase, businessId: string, email: string, role: Role): Promise<void> {
  const parsed = Email.safeParse(email.trim().toLowerCase());
  if (!parsed.success) throw new MemberError("Enter a full email address.");
  if (!ROLES.includes(role)) throw new MemberError("Choose a role.");
  try {
    await db.query("INSERT INTO auth.users (email) VALUES ($1) ON CONFLICT (email) DO NOTHING", [parsed.data]);
    const userId = (await db.query("SELECT id FROM auth.users WHERE email = $1", [parsed.data])).rows[0].id;
    const existing = (await db.query("SELECT revoked_at FROM memberships WHERE business_id = $1 AND user_id = $2", [businessId, userId])).rows[0];
    if (existing && !existing.revoked_at) throw new MemberError("That person is already a member. Change their role in the list instead.");
    const res = existing
      ? await db.query("UPDATE memberships SET role = $3, revoked_at = NULL WHERE business_id = $1 AND user_id = $2", [businessId, userId, role])
      : await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [businessId, userId, role]);
    if (res.rowCount !== 1) throw new MemberError("Only an owner can manage members.");
  } catch (e) {
    if (e instanceof MemberError) throw e;
    explain(e);
  }
}

export async function changeRole(db: pg.ClientBase, businessId: string, userId: string, role: Role): Promise<void> {
  if (!ROLES.includes(role)) throw new MemberError("Choose a role.");
  try {
    await db.query(
      "UPDATE memberships SET role = $3 WHERE business_id = $1 AND user_id = $2 AND revoked_at IS NULL AND role <> $3",
      [businessId, userId, role],
    );
  } catch (e) {
    explain(e);
  }
}

/** Ends the person's access. The membership row is kept (revoked), as every record is. */
export async function removeMember(db: pg.ClientBase, businessId: string, userId: string): Promise<void> {
  try {
    await db.query("UPDATE memberships SET revoked_at = now() WHERE business_id = $1 AND user_id = $2 AND revoked_at IS NULL", [businessId, userId]);
  } catch (e) {
    explain(e);
  }
}
