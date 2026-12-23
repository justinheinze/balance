import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { streamPackage } from "@/lib/yearend";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Downloads a year-end package after the database (with RLS) confirms this
// member may see it. The blob store is never exposed to the browser.
export async function GET(_req: Request, { params }: { params: Promise<{ businessId: string; packageId: string }> }) {
  const { businessId, packageId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "exportData") || !UUID.test(packageId)) return new Response("Not found", { status: 404 });
  const row = await ledger.tx(m.actor, async (db) =>
    (await db.query(
      `SELECT p.blob_pathname, p.year, b.name FROM year_end_packages p JOIN businesses b ON b.id = p.business_id
        WHERE p.id = $1 AND p.status = 'ready'`,
      [packageId],
    )).rows[0],
  );
  if (!row) return new Response("Not found", { status: 404 });
  return streamPackage(row.blob_pathname, `${row.name} ${row.year} year-end package.zip`);
}
