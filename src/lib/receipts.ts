import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { put } from "@vercel/blob";
import type { Actor } from "@/core/ledger";
import { ledger } from "./db";

export const RECEIPT_TYPES: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "image/webp": "webp", "application/pdf": "pdf",
};
export const RECEIPT_ACCEPT = Object.keys(RECEIPT_TYPES).join(",");
const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/** The file from a form field, or null when none was chosen. */
export function receiptFile(value: FormDataEntryValue | null): File | null {
  return value instanceof File && value.size > 0 ? value : null;
}

/** A message for the user when the file can't be accepted, otherwise null. */
export function receiptProblem(file: File): string | null {
  if (!RECEIPT_TYPES[file.type]) return "Receipts can be JPEG, PNG, HEIC, WebP or PDF.";
  if (file.size > MAX_RECEIPT_BYTES) return "Receipts can be up to 10 MB.";
  return null;
}

/**
 * Uploads the file to the private blob store and links it to the expense.
 * Returns false when the upload itself failed (the expense is untouched).
 * The insert runs as the user, so RLS decides whether they may attach it.
 */
export async function attachReceipt(actor: Actor, expenseId: string, file: File): Promise<boolean> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const pathname = `receipts/${actor.businessId}/${expenseId}/${randomUUID()}.${RECEIPT_TYPES[file.type]}`;
  // Check the expense is visible to this user before storing anything.
  const found = await ledger.tx(actor, async (db) =>
    (await db.query("SELECT 1 FROM expenses WHERE id = $1 AND business_id = $2 AND voided_at IS NULL", [expenseId, actor.businessId])).rowCount,
  );
  if (!found) throw new Error("Expense not found");
  try {
    await put(pathname, bytes, { access: "private", contentType: file.type, addRandomSuffix: false });
  } catch {
    return false;
  }
  await ledger.tx(actor, (db) =>
    db.query(
      `INSERT INTO receipts (business_id, expense_id, blob_pathname, content_type, byte_size, sha256)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [actor.businessId, expenseId, pathname, file.type, file.size, createHash("sha256").update(bytes).digest()],
    ),
  );
  return true;
}
