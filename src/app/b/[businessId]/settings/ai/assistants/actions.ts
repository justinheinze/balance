"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { undoChange } from "@/core/assistant-changes";
import { CorrectionError } from "@/core/corrections";
import { createPersonalToken, GrantError, revokeGrant, WRITE_ROLES } from "@/core/grants";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

const page = (businessId: string) => `/b/${businessId}/settings/ai/assistants`;

export interface TokenState { token?: string; name?: string; error?: string }

export async function createTokenAction(businessId: string, _prev: TokenState, form: FormData): Promise<TokenState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "connectAssistants")) return { error: whyNot(m, "Your role can't connect an assistant.") };
  const name = String(form.get("name") ?? "");
  const write = form.get("write") === "on";
  if (write && !WRITE_ROLES.includes(m.role)) return { error: "Only an owner or bookkeeper can make a token that records." };
  try {
    const { token } = await ledger.tx(m.actor, (db) => createPersonalToken(db, m.actor, name, write ? "read write" : "read"));
    revalidatePath(page(businessId));
    return { token, name: name.trim() };
  } catch (e) {
    if (e instanceof GrantError) return { error: e.message };
    throw e;
  }
}

export async function revokeAction(businessId: string, grantId: string) {
  const m = await requireMembership(businessId);
  let error: string | undefined;
  try {
    await ledger.tx(m.actor, (db) => revokeGrant(db, m.actor, grantId));
  } catch (e) {
    if (!(e instanceof GrantError)) throw e;
    error = e.message;
  }
  revalidatePath(page(businessId));
  redirect(`${page(businessId)}?${new URLSearchParams(error ? { error } : { saved: "Removed. It can't read your books any more." })}`);
}

export async function undoAction(businessId: string, changeId: string) {
  const m = await requireMembership(businessId);
  let q: Record<string, string>;
  try {
    const summary = await ledger.tx(m.actor, (db) => undoChange(db, m.actor, changeId));
    q = { saved: `Undone: ${summary}.` };
  } catch (e) {
    if (!(e instanceof CorrectionError)) throw e;
    q = { error: e.message };
  }
  revalidatePath(page(businessId));
  redirect(`${page(businessId)}?${new URLSearchParams(q)}`);
}
