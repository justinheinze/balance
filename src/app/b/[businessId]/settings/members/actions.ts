"use server";
import { revalidatePath } from "next/cache";
import { addMember, changeRole, MemberError, removeMember, ROLES } from "@/core/members";
import { can, type Role } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

export interface MemberState {
  error?: string;
  message?: string;
  /** Changes after each successful add so the form clears. */
  round: number;
}

const asRole = (v: FormDataEntryValue | null): Role | null => (ROLES as readonly string[]).includes(String(v)) ? (String(v) as Role) : null;

async function run(businessId: string, prev: MemberState, message: string, fn: (db: Parameters<Parameters<typeof ledger.tx>[1]>[0]) => Promise<void>): Promise<MemberState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageMembers")) return { ...prev, message: undefined, error: "Only an owner can manage members." };
  try {
    await ledger.tx(m.actor, fn);
  } catch (e) {
    if (e instanceof MemberError) return { ...prev, message: undefined, error: e.message };
    throw e;
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return { round: prev.round + 1, message };
}

export async function addMemberAction(businessId: string, prev: MemberState, form: FormData): Promise<MemberState> {
  const role = asRole(form.get("role"));
  const email = String(form.get("email") ?? "");
  if (!role) return { ...prev, error: "Choose a role." };
  return run(businessId, prev, `${email.trim()} can now sign in with that email address.`, (db) => addMember(db, businessId, email, role));
}

export async function changeRoleAction(businessId: string, userId: string, prev: MemberState, form: FormData): Promise<MemberState> {
  const role = asRole(form.get("role"));
  if (!role) return { ...prev, error: "Choose a role." };
  return run(businessId, prev, "Role changed.", (db) => changeRole(db, businessId, userId, role));
}

export async function removeMemberAction(businessId: string, userId: string, prev: MemberState): Promise<MemberState> {
  return run(businessId, prev, "Access removed.", (db) => removeMember(db, businessId, userId));
}
