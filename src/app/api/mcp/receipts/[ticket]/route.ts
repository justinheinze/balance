import { sha256, UPLOAD_TOKEN } from "@/core/grants";
import { MAX_RECEIPT_BYTES, RECEIPT_TYPES, sniffReceiptType } from "@/core/receipt-type";
import { pool } from "@/lib/db";
import { addressKey, overLimit, tooMany } from "@/lib/rate-limit";
import { attachAssistantReceipt } from "@/lib/receipts";

// Where a connected assistant sends a receipt file, after the attach_receipt
// tool gave it this address. The key in the address works once, for one
// expense, for fifteen minutes; it is the only sign-in here. The file is the
// request body itself (curl -T receipt.jpg "<address>").
export const dynamic = "force-dynamic";

const answer = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const problem = (status: number, message: string) => answer(status, { attached: false, error: message });

async function upload(req: Request, { params }: { params: Promise<{ ticket: string }> }): Promise<Response> {
  const { ticket } = await params;
  if (!UPLOAD_TOKEN.test(ticket)) return problem(404, "This upload address isn't valid. Ask attach_receipt for a new one.");
  if (await overLimit(addressKey(req, "receipt-upload"), 60, 30)) return tooMany(30);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_RECEIPT_BYTES) return problem(413, "Receipts can be up to 10 MB.");
  if ((req.headers.get("content-type") ?? "").startsWith("multipart/")) {
    return problem(415, "Send the file itself as the request body, not a form: curl -T <file> \"<upload_url>\".");
  }
  const bytes = Buffer.from(await req.arrayBuffer());
  if (bytes.length === 0) return problem(400, "The request had no file in it.");
  if (bytes.length > MAX_RECEIPT_BYTES) return problem(413, "Receipts can be up to 10 MB.");
  const type = sniffReceiptType(bytes);
  if (!type || !RECEIPT_TYPES[type]) return problem(415, "Receipts can be JPEG, PNG, HEIC, WebP or PDF. This address still works: send one of those.");

  // From here the address is used up, whatever happens.
  const t = (await pool.query("SELECT * FROM app.redeem_receipt_upload($1)", [sha256(ticket)])).rows[0];
  if (!t) return problem(404, "This upload address was used already or has run out. Ask attach_receipt for a new one.");
  const res = await attachAssistantReceipt({ grantId: t.grant_id, actor: { userId: t.user_id, businessId: t.business_id } }, t.expense_id, bytes, type);
  if (res === "no_expense") return problem(404, "That expense was voided or isn't there any more.");
  if (res === "no_storage") return problem(503, "This copy of two pans has no file storage set up, so receipts can't be attached.");
  if (res === "full") return problem(403, "This business has reached the amount of receipts it can keep, so this one wasn't stored.");
  if (res === "failed") return problem(502, "The receipt couldn't be stored. Ask attach_receipt for a new address and try again.");
  return answer(201, { attached: true, receipt_id: res.receiptId, change_id: res.changeId, content_type: type, bytes: bytes.length });
}

export const PUT = upload;
export const POST = upload;
