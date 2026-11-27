import { get } from "@vercel/blob";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

// Streams a private receipt after the database (with RLS) confirms this user
// may see it. The blob store is never exposed to the browser.
export async function GET(_req: Request, { params }: { params: Promise<{ businessId: string; receiptId: string }> }) {
  const { businessId, receiptId } = await params;
  const m = await requireMembership(businessId);
  const row = await ledger.tx(m.actor, async (db) =>
    (await db.query("SELECT blob_pathname, content_type FROM receipts WHERE id = $1 AND voided_at IS NULL", [receiptId])).rows[0],
  );
  if (!row) return new Response("Not found", { status: 404 });
  const blob = await get(row.blob_pathname, { access: "private" });
  if (!blob || !("stream" in blob) || !blob.stream) return new Response("Not found", { status: 404 });
  return new Response(blob.stream, {
    headers: {
      "Content-Type": row.content_type,
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
