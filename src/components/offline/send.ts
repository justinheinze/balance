"use client";
import { recordExpense } from "@/app/b/[businessId]/expenses/new/actions";
import { recordPayment, type PaymentSubmission } from "@/app/b/[businessId]/payments/new/actions";
import { toFormData, type QueuedEntry, type SendResult } from "@/lib/offline-queue";

/** Sends one entry saved offline through the same server actions the forms use. */
export async function sendEntry(e: QueuedEntry): Promise<SendResult> {
  if (e.kind === "payment") return recordPayment(e.businessId, e.payload as PaymentSubmission);
  const fields = e.payload as [string, FormDataEntryValue][];
  const r = await recordExpense(e.businessId, { entryId: e.entryId }, toFormData(fields));
  return r.ok ? { ok: true } : { ok: false, error: r.error ?? "The expense wasn't saved." };
}
