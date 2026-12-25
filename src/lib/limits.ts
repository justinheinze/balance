import "server-only";
import { LIMIT_MESSAGES, LimitError, limitsFrom, sizeLabel as mb } from "@/core/limits";
import type { Actor } from "@/core/ledger";
import { billingFor, billingOn } from "./billing";
import { ledger, pool } from "./db";

// Fair-use limits (src/core/limits.ts), checked at the few places that cost
// the host something. With billing off and no LIMIT_ values set, every check
// here answers without asking the database anything.

export const limits = limitsFrom(process.env, billingOn());

/** Counts one use of something limited by the month; false when the month's limit is already used up. */
async function take(businessId: string, kind: string, cap: number | null): Promise<boolean> {
  if (cap === null) return true;
  return (await pool.query("SELECT app.usage_take($1, $2, $3) AS ok", [businessId, kind, cap])).rows[0]?.ok === true;
}

/** Call before reading a receipt's text. Throws LimitError when this month's reads are used up. */
export async function countReceiptRead(businessId: string): Promise<void> {
  const cap = limits.receiptReads;
  if (!(await take(businessId, "receipt_reads", cap))) throw new LimitError(LIMIT_MESSAGES.receiptReads(cap!));
}

/** Call before emailing an invoice. A business still in its free trial has a smaller allowance. */
export async function countInvoiceEmail(businessId: string): Promise<void> {
  const view = limits.trialInvoiceEmails === limits.invoiceEmails ? null : await billingFor(businessId);
  const trial = view?.standing.kind === "trial" && !view.standing.subscribed;
  const cap = trial ? limits.trialInvoiceEmails : limits.invoiceEmails;
  if (!(await take(businessId, "invoice_emails", cap))) throw new LimitError(LIMIT_MESSAGES.invoiceEmails(cap!, trial));
}

async function sizes(businessId: string): Promise<{ storageBytes: number; connections: number }> {
  const r = (await pool.query("SELECT * FROM app.usage_sizes($1)", [businessId])).rows[0];
  return { storageBytes: Number(r?.storage_bytes ?? 0), connections: Number(r?.connections ?? 0) };
}

/** Whether a file of this size still fits in what the business may keep. */
export async function roomToStore(businessId: string, bytes: number): Promise<boolean> {
  if (limits.storageMb === null) return true;
  return (await sizes(businessId)).storageBytes + bytes <= limits.storageMb * 1_048_576;
}

/** Call before storing a receipt. Throws LimitError when it wouldn't fit. */
export async function needRoomToStore(businessId: string, bytes: number): Promise<void> {
  if (!(await roomToStore(businessId, bytes))) throw new LimitError(LIMIT_MESSAGES.storage(limits.storageMb!));
}

/** Call before connecting another feed. Throws LimitError at the limit. */
export async function needRoomToConnect(businessId: string): Promise<void> {
  if (limits.connections === null) return;
  if ((await sizes(businessId)).connections >= limits.connections) throw new LimitError(LIMIT_MESSAGES.connections(limits.connections));
}

export interface UsageLine { label: string; used: string; cap: string | null }

/** What the business has used, for the Billing screen. Asked as the member, who must belong to it. */
export async function usageFor(actor: Actor, trial: boolean): Promise<UsageLine[]> {
  const rows = (await ledger.ask(actor, [{ text: "SELECT kind, used FROM app.usage_now($1)", values: [actor.businessId] }]))[0]!.rows;
  const used = (kind: string) => Number(rows.find((r) => r.kind === kind)?.used ?? 0);
  const emailCap = trial ? limits.trialInvoiceEmails : limits.invoiceEmails;
  const n = (v: number) => v.toLocaleString("en-US");
  return [
    { label: "Receipts read this month", used: n(used("receipt_reads")), cap: limits.receiptReads === null ? null : n(limits.receiptReads) },
    { label: "Invoices emailed this month", used: n(used("invoice_emails")), cap: emailCap === null ? null : n(emailCap) },
    { label: "Receipts kept", used: mb(used("storage_bytes")), cap: limits.storageMb === null ? null : mb(limits.storageMb * 1_048_576) },
    { label: "Connected sources", used: n(used("connections")), cap: limits.connections === null ? null : n(limits.connections) },
  ];
}
