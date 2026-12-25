"use server";
import { revalidatePath } from "next/cache";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { LimitError } from "@/core/limits";
import { countReceiptRead } from "@/lib/limits";
import { attachReceipt, receiptFile, receiptProblem } from "@/lib/receipts";
import { requireMembership, whyNot } from "@/lib/session";
import { AI_ERROR_MESSAGES, AiError } from "@/core/assist";
import { AssistanceError } from "@/core/assistance";
import { decide } from "@/core/receipt-reading";
import { readStoredReceipt } from "@/lib/receipt-reading";
import { setExpenseApp, setVendorApp } from "@/core/reports/apps";

export interface AttachState {
  error?: string;
  message?: string;
  /** Changes after each successful upload so the file input clears. */
  round: number;
}

export async function addReceipt(businessId: string, expenseId: string, prev: AttachState, form: FormData): Promise<AttachState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) return { ...prev, error: whyNot(m, "Your role can't attach receipts.") };
  const file = receiptFile(form.get("receipt"));
  if (!file) return { ...prev, error: "Choose a photo or PDF first." };
  const problem = receiptProblem(file);
  if (problem) return { ...prev, error: problem };
  try {
    if (!(await attachReceipt(m.actor, expenseId, file))) {
      return { ...prev, error: "The receipt didn't upload. Check your connection and try again." };
    }
  } catch (e) {
    if (!(e instanceof LimitError)) throw e;
    return { ...prev, error: e.message };
  }
  revalidatePath(`/b/${businessId}/expenses/${expenseId}`);
  return { round: prev.round + 1, message: "Receipt attached." };
}

/** Removes a receipt from the expense. The row is kept (voided), as every ledger record is. */
export async function removeReceipt(businessId: string, expenseId: string, receiptId: string): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) return;
  await ledger.tx(m.actor, (db) =>
    db.query(
      "UPDATE receipts SET voided_at = now(), voided_by = $3 WHERE id = $1 AND expense_id = $2 AND voided_at IS NULL",
      [receiptId, expenseId, m.actor.userId],
    ),
  );
  revalidatePath(`/b/${businessId}/expenses/${expenseId}`);
}

export interface CheckState {
  error?: string;
}

/** Reads a stored receipt so it can be compared with the expense. Nothing in the books changes. */
export async function checkReceipt(businessId: string, expenseId: string, receiptId: string, _prev: CheckState): Promise<CheckState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) return { error: whyNot(m, "Your role can't read receipts.") };
  try {
    await countReceiptRead(businessId);
    const r = await readStoredReceipt(m.actor, receiptId);
    if (!r) return { error: "That receipt couldn't be opened." };
  } catch (e) {
    if (e instanceof AssistanceError || e instanceof LimitError) return { error: e.message };
    if (e instanceof AiError) return { error: AI_ERROR_MESSAGES[e.code] };
    throw e;
  }
  revalidatePath(`/b/${businessId}/expenses/${expenseId}`);
  return {};
}

/** Records the person's verdict on a reading: it matches, or it's wrong. */
export async function decideReceiptCheck(businessId: string, expenseId: string, suggestionId: string, verdict: "accepted" | "rejected"): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) return;
  await ledger.tx(m.actor, (db) => decide(db, m.actor, suggestionId, verdict));
  revalidatePath(`/b/${businessId}/expenses/${expenseId}`);
}

/** Ties the expense to one app, or makes it shared. */
export async function chooseApp(businessId: string, expenseId: string, form: FormData): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "editCategories")) return;
  const app = String(form.get("app") ?? "");
  const appId = /^[0-9a-f-]{36}$/.test(app) ? app : null;
  const always = form.get("always") === "on";
  await ledger.tx(m.actor, async (db) => {
    await setExpenseApp(db, businessId, expenseId, appId);
    const vendor = (await db.query("SELECT vendor_party_id FROM expenses WHERE business_id = $1 AND id = $2", [businessId, expenseId])).rows[0]?.vendor_party_id;
    // "Every expense from this vendor": checking it ties the vendor to the app, clearing it lets go.
    if (!vendor) return;
    if (always) await setVendorApp(db, businessId, vendor, appId);
    else if (form.get("always_was") === "on") await setVendorApp(db, businessId, vendor, null);
  });
  revalidatePath(`/b/${businessId}/reports/apps`);
  revalidatePath(`/b/${businessId}/expenses/${expenseId}`);
}
