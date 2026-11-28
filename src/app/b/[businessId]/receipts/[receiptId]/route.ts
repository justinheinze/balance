import { ledger } from "@/lib/db";
import { fileResponse } from "@/lib/files";
import { requireMembership } from "@/lib/session";

// Streams a private receipt after the database (with RLS) confirms this user
// may see it. File storage is never exposed to the browser.
export async function GET(_req: Request, { params }: { params: Promise<{ businessId: string; receiptId: string }> }) {
  const { businessId, receiptId } = await params;
  const m = await requireMembership(businessId);
  const row = await ledger.tx(m.actor, async (db) =>
    (await db.query("SELECT blob_pathname, content_type FROM receipts WHERE id = $1 AND voided_at IS NULL", [receiptId])).rows[0],
  );
  if (!row) return new Response("Not found", { status: 404 });
  return fileResponse(row.blob_pathname, { "Content-Type": row.content_type, "Content-Disposition": "inline" });
}
