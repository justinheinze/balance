"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAdapter } from "@/adapters/registry";
import { BankActionError, createRule, expenseFromBankLine, paymentFromBankLine } from "@/core/bank-actions";
import { DISMISS_REASONS, dismiss, loadInbox, undoDismissal, type DismissReason, type InboxKind } from "@/core/inbox";
import { matchBankLine } from "@/core/reconcile";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { feedDeps } from "@/lib/feeds";
import { requireMembership } from "@/lib/session";
import { AI_ERROR_MESSAGES, AiError } from "@/core/assist";
import { AssistanceError } from "@/core/assistance";
import { suggestCategories } from "@/core/category-suggestions";
import { aiDeps } from "@/lib/assistance";

const UUID = /^[0-9a-f-]{36}$/;
const back = (b: string, q: string) => redirect(`/b/${b}/inbox?${q}`);

async function writer(businessId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "reviewInbox")) redirect(`/b/${businessId}/inbox`);
  return m;
}

/** Where an action returns to: the inbox, or Today when the item was answered there. */
export type ReturnTo = "inbox" | "today" | "review";
/** Forms on Today's "needs you" cards carry returnTo=today. */
function from(form?: FormData): ReturnTo {
  const value = form instanceof FormData && form.get("returnTo");
  return value === "today" || value === "review" ? value : "inbox";
}

async function run(businessId: string, done: string, fn: () => Promise<unknown>, returnTo: ReturnTo = "inbox") {
  try {
    await fn();
  } catch (e) {
    if (e instanceof BankActionError) back(businessId, "error=" + encodeURIComponent(e.message));
    throw e;
  }
  revalidatePath(`/b/${businessId}`, "layout");
  // Answered on Today: stay there, where the next item is already waiting.
  if (returnTo === "today") redirect(`/b/${businessId}`);
  back(businessId, "done=" + done + (returnTo === "review" ? "&view=review" : ""));
}

export async function addExpenseFromLine(businessId: string, bankTransactionId: string, form: FormData) {
  const m = await writer(businessId);
  const categoryId = String(form.get("categoryId") ?? "");
  if (!UUID.test(bankTransactionId) || !UUID.test(categoryId)) back(businessId, "error=" + encodeURIComponent("Choose a category."));
  const vendorName = String(form.get("vendorName") ?? "").trim().slice(0, 120);
  const ruleVendor = String(form.get("vendorPartyId") ?? "");
  const remember = form.get("remember") === "on";
  const phrase = String(form.get("phrase") ?? "").trim();
  const autoApply = form.get("autoApply") === "on";
  await run(businessId, "expense", () =>
    ledger.tx(m.actor, async (db) => {
      const deps = feedDeps(businessId);
      const expenseId = await expenseFromBankLine(db, deps, m.actor, bankTransactionId, {
        categoryId, vendorName, vendorPartyId: UUID.test(ruleVendor) ? ruleVendor : null,
      });
      if (remember) {
        const vendor = (await db.query("SELECT vendor_party_id FROM expenses WHERE id = $1", [expenseId])).rows[0]?.vendor_party_id;
        await createRule(db, businessId, { phrase, categoryId, vendorPartyId: vendor, autoApply });
      }
    }),
    from(form),
  );
}

export async function recordPaymentFromLine(businessId: string, bankTransactionId: string, form?: FormData) {
  const m = await writer(businessId);
  if (!UUID.test(bankTransactionId)) return;
  await run(businessId, "payment", () => ledger.tx(m.actor, (db) => paymentFromBankLine(db, feedDeps(businessId), m.actor, bankTransactionId)), from(form));
}

export async function confirmSuggestedMatch(businessId: string, bankTransactionId: string, type: "deposit" | "expense", id: string, returnTo: ReturnTo) {
  const m = await writer(businessId);
  if (!UUID.test(bankTransactionId) || !UUID.test(id)) return;
  await run(businessId, "match", async () => {
    const ok = await ledger.tx(m.actor, (db) => matchBankLine(db, businessId, bankTransactionId, { type, id }));
    if (!ok) throw new BankActionError("That match no longer fits. Check it on the Bank screen.");
  }, returnTo);
}

/** Only confirm pairs shown in the list, even if the inbox changed since rendering. */
export async function confirmAllMatches(businessId: string, shown: string[]) {
  const reviewed = new Set(shown);
  const m = await writer(businessId);
  let n = 0;
  await ledger.tx(m.actor, async (db) => {
    const inbox = await loadInbox(db, businessId, { bank: true, deposits: true });
    for (const i of inbox.items) {
      if (i.kind !== "match_suggestion" || !reviewed.has(`${i.id}:${i.target.type}:${i.target.id}`)) continue;
      if (await matchBankLine(db, businessId, i.id, i.target)) n++;
    }
  });
  revalidatePath(`/b/${businessId}`, "layout");
  back(businessId, `done=matches&n=${n}`);
}

export async function setAside(businessId: string, kind: InboxKind, recordId: string, form: FormData) {
  const m = await writer(businessId);
  const reason = String(form.get("reason") ?? "not_needed") as DismissReason;
  if (!UUID.test(recordId) || !(reason in DISMISS_REASONS)) return;
  await run(businessId, "aside", () => ledger.tx(m.actor, (db) => dismiss(db, businessId, kind, recordId, reason)), from(form));
}

export async function undoSetAside(businessId: string, dismissalId: string) {
  const m = await writer(businessId);
  if (!UUID.test(dismissalId)) return;
  await run(businessId, "undo", () => ledger.tx(m.actor, (db) => undoDismissal(db, businessId, dismissalId)));
}

/** Re-reads every stored record from one connection, for example after a mapping or account fix. */
export async function retryConnection(businessId: string, connectionId: string, form?: FormData) {
  const m = await writer(businessId);
  if (!UUID.test(connectionId)) return;
  const conn = await ledger.tx(m.actor, async (db) =>
    (await db.query("SELECT id, adapter_key, settings, sync_cursor FROM connections WHERE id = $1 AND business_id = $2", [connectionId, businessId])).rows[0]);
  if (!conn) return;
  const result = await ledger.replay(m.actor, getAdapter(conn.adapter_key), {
    id: conn.id, businessId, adapterKey: conn.adapter_key, settings: conn.settings, syncCursor: conn.sync_cursor,
  });
  revalidatePath(`/b/${businessId}`, "layout");
  if (from(form) === "today" && !result.failed.length) redirect(`/b/${businessId}`);
  back(businessId, result.failed.length ? "error=" + encodeURIComponent(`${result.failed.length} still couldn't be added.`) : from(form) === "review" ? "done=retry&view=review" : "done=retry");
}

/** Asks the category helper about open spending no rule catches. Nothing is recorded until a person adds each expense. */
export async function suggestCategoriesAction(businessId: string) {
  const m = await writer(businessId);
  let n = 0;
  try {
    n = (await suggestCategories(aiDeps(), m.actor)).suggested;
  } catch (e) {
    if (e instanceof AssistanceError) back(businessId, "error=" + encodeURIComponent(e.message));
    if (e instanceof AiError) back(businessId, "error=" + encodeURIComponent(AI_ERROR_MESSAGES[e.code]));
    throw e;
  }
  revalidatePath(`/b/${businessId}`, "layout");
  back(businessId, `done=suggested&n=${n}`);
}
