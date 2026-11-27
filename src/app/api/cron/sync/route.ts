// Daily sync of every active connection, as the member who connected each
// one. Vercel Cron calls this with CRON_SECRET as a bearer token.
import { NextResponse, type NextRequest } from "next/server";
import { syncConnection } from "@/core/connections";
import { pool } from "@/lib/db";
import { feedDeps } from "@/lib/feeds";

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
  return NextResponse.json({ connections: rows.length, ok, failed });
}
