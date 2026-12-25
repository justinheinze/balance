import "server-only";
import { receiptTextReader } from "@/adapters/ocr";
import { assistanceFrom, assistanceQuestions, whyNot } from "@/core/assistance";
import type { Actor } from "@/core/ledger";
import { readReceipt, type ReceiptDeps, type ReceiptReading } from "@/core/receipt-reading";
import { aiDeps } from "./assistance";
import { ledger } from "./db";
import { files } from "./files";

let reader: ReceiptDeps["reader"] | undefined;
export function receiptDeps(): ReceiptDeps {
  return { ...aiDeps(), reader: (reader ??= receiptTextReader()) };
}

/** Whether "Read receipt" should show: the helper is on and a key can do it. */
export async function canReadReceipts(actor: Actor): Promise<boolean> {
  const { adapters } = aiDeps();
  const a = assistanceFrom(await ledger.ask(actor, assistanceQuestions(actor.businessId)));
  return !whyNot(a, adapters, "receipts", "choose") || !whyNot(a, adapters, "receipts", "extract");
}

/** Reads a receipt that's already stored, after RLS confirms this user can see it. */
export async function readStoredReceipt(actor: Actor, receiptId: string): Promise<ReceiptReading | null> {
  const row = await ledger.tx(actor, async (db) =>
    (await db.query("SELECT blob_pathname, content_type FROM receipts WHERE id = $1 AND business_id = $2 AND voided_at IS NULL",
      [receiptId, actor.businessId])).rows[0]);
  if (!row) return null;
  const stream = files && (await files.get(row.blob_pathname));
  if (!stream) return null;
  const data = Buffer.from(await new Response(stream).arrayBuffer());
  return readReceipt(receiptDeps(), actor, { data, contentType: row.content_type }, { receiptId });
}
