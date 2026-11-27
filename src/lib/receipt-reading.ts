import "server-only";
import { get } from "@vercel/blob";
import { receiptTextReader } from "@/adapters/ocr";
import { whyUnavailable } from "@/core/assistance";
import type { Actor } from "@/core/ledger";
import { readReceipt, type ReceiptDeps, type ReceiptReading } from "@/core/receipt-reading";
import { aiDeps } from "./assistance";
import { ledger } from "./db";

let reader: ReceiptDeps["reader"] | undefined;
export function receiptDeps(): ReceiptDeps {
  return { ...aiDeps(), reader: (reader ??= receiptTextReader()) };
}

/** Whether "Read receipt" should show: the helper is on and a key can do it. */
export async function canReadReceipts(actor: Actor): Promise<boolean> {
  const { adapters } = aiDeps();
  return ledger.tx(actor, async (db) =>
    !(await whyUnavailable(db, adapters, actor.businessId, "receipts", "choose")) ||
    !(await whyUnavailable(db, adapters, actor.businessId, "receipts", "extract")));
}

/** Reads a receipt that's already stored, after RLS confirms this user can see it. */
export async function readStoredReceipt(actor: Actor, receiptId: string): Promise<ReceiptReading | null> {
  const row = await ledger.tx(actor, async (db) =>
    (await db.query("SELECT blob_pathname, content_type FROM receipts WHERE id = $1 AND business_id = $2 AND voided_at IS NULL",
      [receiptId, actor.businessId])).rows[0]);
  if (!row) return null;
  const blob = await get(row.blob_pathname, { access: "private" });
  if (!blob || !("stream" in blob) || !blob.stream) return null;
  const data = Buffer.from(await new Response(blob.stream).arrayBuffer());
  return readReceipt(receiptDeps(), actor, { data, contentType: row.content_type }, { receiptId });
}
