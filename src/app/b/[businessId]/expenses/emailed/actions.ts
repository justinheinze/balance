"use server";
import { redirect } from "next/navigation";
import { dismissEmailedReceipt, fileEmailedReceipt, FilingError, mailboxKey, replaceMailboxKey } from "@/core/emailed-receipts";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const page = (businessId: string, q = "") => `/b/${businessId}/expenses/emailed${q}`;

async function writer(businessId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) redirect(page(businessId));
  return m;
}

/** Give the business its address. */
export async function makeAddress(businessId: string): Promise<void> {
  const m = await writer(businessId);
  await ledger.tx(m.actor, (db) => mailboxKey(db, businessId, true));
  redirect(page(businessId));
}

/** A new address; the old one stops working. */
export async function replaceAddress(businessId: string): Promise<void> {
  const m = await writer(businessId);
  await ledger.tx(m.actor, (db) => replaceMailboxKey(db, businessId));
  redirect(page(businessId, "?replaced=1"));
}

export async function attachTo(businessId: string, emailedId: string, expenseId: string): Promise<void> {
  const m = await writer(businessId);
  let problem = "";
  try {
    await ledger.tx(m.actor, (db) => fileEmailedReceipt(db, m.actor, emailedId, expenseId));
  } catch (e) {
    if (!(e instanceof FilingError)) throw e;
    problem = e.message;
  }
  redirect(page(businessId, problem ? `?problem=${encodeURIComponent(problem)}` : `?filed=${expenseId}`));
}

export async function notAReceipt(businessId: string, emailedId: string): Promise<void> {
  const m = await writer(businessId);
  await ledger.tx(m.actor, (db) => dismissEmailedReceipt(db, m.actor, emailedId));
  redirect(page(businessId));
}
