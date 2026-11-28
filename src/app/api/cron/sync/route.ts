// Daily sync of every active connection, as the member who connected each
// one, then any year-end package left unbuilt, as the member who asked, then
// Inbox notifications for members who turned them on.
// Vercel Cron calls this with CRON_SECRET as a bearer token.
import { NextResponse, type NextRequest } from "next/server";
import { syncConnection } from "@/core/connections";
import { pool } from "@/lib/db";
import { feedDeps } from "@/lib/feeds";
import { notifyInboxes } from "@/lib/push";
import { runPackageBuild } from "@/lib/yearend";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse(null, { status: 401 });
  const { rows } = await pool.query("SELECT * FROM app.connections_due_for_sync(interval '12 hours')");
  let ok = 0;
  let failed = 0;
  for (const c of rows) {
    try {
      const r = await syncConnection(feedDeps(c.business_id), { userId: c.connected_by, businessId: c.business_id }, c.connection_id);
      if (r.ok) ok++;
      else failed++;
    } catch {
      // Usually: the member who connected it no longer has access. Shown in the inbox.
      failed++;
      await pool.query("SELECT app.record_sync_failure($1, $2, false)", [
        c.connection_id, "The scheduled sync couldn't run as the person who connected this. Reconnect it.",
      ]);
    }
  }
  // Year-end packages whose background build never started or stalled.
  const due = await pool.query("SELECT * FROM app.packages_due()");
  const packages: Record<string, number> = {};
  for (const p of due.rows) {
    const r = await runPackageBuild({ userId: p.requested_by, businessId: p.business_id }, p.package_id);
    packages[r] = (packages[r] ?? 0) + 1;
  }
  // Then a notification for each member who asked, when their Inbox has something new.
  const notifications = await notifyInboxes().catch(() => ({ checked: 0, notified: 0 }));
  return NextResponse.json({ connections: rows.length, ok, failed, packages, notifications });
}
