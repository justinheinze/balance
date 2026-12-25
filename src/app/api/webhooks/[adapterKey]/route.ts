// Change notifications from connected sources. The adapter verifies the
// signature; a verified notification only triggers a sync of that
// connection, run as the member who connected it. The body is never used as data.
import { afterwards, businessChanged } from "@/lib/kept";
import { NextResponse, type NextRequest } from "next/server";
import { getAdapter, listAdapters } from "@/adapters/registry";
import { syncConnection } from "@/core/connections";
import { billingLocked } from "@/lib/billing";
import { pool } from "@/lib/db";
import { feedDeps } from "@/lib/feeds";

export async function POST(req: NextRequest, { params }: { params: Promise<{ adapterKey: string }> }) {
  const { adapterKey } = await params;
  if (!listAdapters().some((a) => a.key === adapterKey && a.handleSourceWebhook)) return new NextResponse(null, { status: 404 });
  const adapter = getAdapter(adapterKey);
  const rawBody = await req.text();
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  let result;
  try {
    result = await adapter.handleSourceWebhook!({ headers, body, rawBody, url: req.nextUrl.href });
  } catch {
    return new NextResponse(null, { status: 401 });
  }
  if (!result?.syncNow) return NextResponse.json({ ok: true });
  const { rows } = await pool.query("SELECT * FROM app.connection_for_webhook($1, $2)", [adapterKey, result.externalAccountRef]);
  const c = rows[0];
  // A business that is read-only until it's paid for takes nothing in; the next sync after that catches up.
  if (c?.connected_by && !(await billingLocked(c.business_id).catch(() => false))) {
    afterwards(async () => {
      try {
        await syncConnection(feedDeps(c.business_id), { userId: c.connected_by, businessId: c.business_id }, c.connection_id);
      } catch {
        await pool.query("SELECT app.record_sync_failure($1, $2, false)", [c.connection_id, "Sync after a notification failed. It will retry."]);
        businessChanged(c.business_id);
      }
    });
  }
  return NextResponse.json({ ok: true });
}
