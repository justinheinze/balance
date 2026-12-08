import { ledger } from "@/lib/db";
import { fileResponse } from "@/lib/files";
import { requireMembership } from "@/lib/session";

// Streams a receipt that arrived by email, after the database (with RLS)
// confirms this member may see it. Plain text is sent as text and nothing
// else, so an email's words can never run as a page.
export async function GET(_req: Request, { params }: { params: Promise<{ businessId: string; emailedId: string }> }) {
  const { businessId, emailedId } = await params;
  const m = await requireMembership(businessId);
  if (!/^[0-9a-f-]{36}$/.test(emailedId)) return new Response("Not found", { status: 404 });
  const row = await ledger.tx(m.actor, async (db) =>
    (await db.query("SELECT blob_pathname, content_type FROM emailed_receipts WHERE id = $1 AND business_id = $2", [emailedId, businessId])).rows[0],
  );
  if (!row) return new Response("Not found", { status: 404 });
  const type = row.content_type === "text/plain" ? "text/plain; charset=utf-8" : row.content_type;
  return fileResponse(row.blob_pathname, { "Content-Type": type, "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; sandbox" });
}
