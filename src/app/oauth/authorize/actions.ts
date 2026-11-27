"use server";
import { redirect } from "next/navigation";
import { ASSISTANT_ROLES, canWrite, checkAuthorizeRequest, codeRedirect, issueCode, WRITE_ROLES, type Scope } from "@/core/grants";
import { ledger, pool } from "@/lib/db";
import { myBusinesses, requireUserId } from "@/lib/session";

/** Allow or deny on the consent screen. The request is checked again from scratch. */
export async function answerAction(form: FormData) {
  const userId = await requireUserId();
  const q = Object.fromEntries(new URLSearchParams(String(form.get("q") ?? "")));
  const check = await checkAuthorizeRequest(pool, q);
  if ("redirect" in check) redirect(check.redirect);
  const req = check.ok;
  if (form.get("answer") !== "allow") redirect(codeRedirect(req, null));
  const businessId = String(form.get("businessId") ?? "");
  const m = (await myBusinesses(userId)).find((b) => b.businessId === businessId && ASSISTANT_ROLES.includes(b.role));
  if (!m) redirect(`/oauth/authorize?${new URLSearchParams(q)}`);
  const actor = { userId, businessId };
  const scope: Scope = canWrite(req.scope) && form.get("write") === "on" && WRITE_ROLES.includes(m!.role) ? "read write" : "read";
  const code = await ledger.tx(actor, (db) => issueCode(db, actor, req, scope));
  redirect(codeRedirect(req, code));
}
