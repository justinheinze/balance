import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Actor } from "@/core/ledger";
import { ledger } from "./db";
import { files } from "./files";
import { needRoomToStore, roomToStore } from "./limits";

import { recordChange } from "@/core/assistant-changes";
import { MAX_RECEIPT_BYTES, RECEIPT_TYPES } from "@/core/receipt-type";

export { RECEIPT_TYPES };
export const RECEIPT_ACCEPT = Object.keys(RECEIPT_TYPES).join(",");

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
 * Uploads the file to private file storage and links it to the expense.
 * Returns false when there is no storage or the upload failed (the expense is untouched).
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
  if (!files) return false;
  // A host may limit how much each business keeps (src/core/limits.ts); throws LimitError when this wouldn't fit.
  await needRoomToStore(actor.businessId, bytes.length);
  try {
    await files.put(pathname, bytes, { contentType: file.type });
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

/**
 * Attaches a file an assistant sent to its upload address (see core/mcp/receipt-tools.ts),
 * as the member behind the grant, and lists it in assistant_changes so it can be undone.
 * `type` is what the file's own bytes say it is.
 */
export async function attachAssistantReceipt(
  grant: { grantId: string; actor: Actor }, expenseId: string, bytes: Buffer, type: string,
): Promise<{ receiptId: string; changeId: string } | "no_expense" | "no_storage" | "full" | "failed"> {
  const { actor, grantId } = grant;
  const expense = (await ledger.tx(actor, (db) => db.query(
    `SELECT to_char(e.incurred_on, 'YYYY-MM-DD') AS date, v.display_name AS vendor
       FROM expenses e LEFT JOIN parties v ON v.id = e.vendor_party_id
      WHERE e.id = $1 AND e.business_id = $2 AND e.voided_at IS NULL`,
    [expenseId, actor.businessId],
  ))).rows[0];
  if (!expense) return "no_expense";
  if (!files) return "no_storage";
  if (!(await roomToStore(actor.businessId, bytes.length))) return "full";
  const pathname = `receipts/${actor.businessId}/${expenseId}/${randomUUID()}.${RECEIPT_TYPES[type]}`;
  try {
    await files.put(pathname, bytes, { contentType: type });
  } catch {
    return "failed";
  }
  return ledger.tx(actor, async (db) => {
    await db.query("SELECT set_config('app.via', $1, true)", [`assistant:${grantId}`]);
    const receiptId = (await db.query(
      `INSERT INTO receipts (business_id, expense_id, blob_pathname, content_type, byte_size, sha256)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [actor.businessId, expenseId, pathname, type, bytes.length, createHash("sha256").update(bytes).digest()],
    )).rows[0].id as string;
    const changeId = await recordChange(db, actor, {
      grantId, tool: "attach_receipt", targetTable: "receipts", targetId: receiptId,
      summary: `Attached a receipt to the ${expense.date} expense${expense.vendor ? ` at ${expense.vendor}` : ""}`,
    });
    return { receiptId, changeId };
  });
}
