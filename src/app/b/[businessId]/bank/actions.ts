"use server";
import { revalidatePath } from "next/cache";
import { matchBankLine, unmatchBankLine } from "@/core/reconcile";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f-]{36}$/;

/** Confirms a suggested match between a bank line and a deposit or expense. */
export async function confirmMatch(businessId: string, bankTransactionId: string, type: "deposit" | "expense", id: string): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense") || !UUID.test(bankTransactionId) || !UUID.test(id)) return;
  await ledger.tx(m.actor, (db) => matchBankLine(db, businessId, bankTransactionId, { type, id }));
  revalidatePath(`/b/${businessId}`, "layout");
}

export async function removeMatch(businessId: string, bankTransactionId: string): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense") || !UUID.test(bankTransactionId)) return;
  await ledger.tx(m.actor, (db) => unmatchBankLine(db, businessId, bankTransactionId));
  revalidatePath(`/b/${businessId}`, "layout");
}
