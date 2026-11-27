"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createPersonalToken, GrantError, revokeGrant } from "@/core/grants";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const page = (businessId: string) => `/b/${businessId}/settings/assistants`;

export interface TokenState { token?: string; name?: string; error?: string }

export async function createTokenAction(businessId: string, _prev: TokenState, form: FormData): Promise<TokenState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "connectAssistants")) return { error: "Your role can't connect an assistant." };
  const name = String(form.get("name") ?? "");
  try {
    const { token } = await ledger.tx(m.actor, (db) => createPersonalToken(db, m.actor, name));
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
