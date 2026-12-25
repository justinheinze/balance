// Daily sync of every active connection, as the member who connected each
// one, then any year-end package left unbuilt, as the member who asked, then
// Inbox notifications for members who turned them on, then the weekly
// summary and period reminders for members who asked for those.
// Vercel Cron calls this with CRON_SECRET as a bearer token. A copy without
// CRON_SECRET (one made with the Deploy button) leaves the route open, but it
// runs at most once an hour per server and answers with nothing, so a caller
// can only make the day's sync happen earlier. Each step only does work
// that's due (connections not synced in 12 hours, unbuilt packages, Inboxes
// with something new), so an extra run changes nothing.
import { businessChanged } from "@/lib/kept";
import { NextResponse, type NextRequest } from "next/server";
import { syncConnection } from "@/core/connections";
import { billingLocked, reconcileBilling } from "@/lib/billing";
import { pool } from "@/lib/db";
import { appOrigin, feedDeps } from "@/lib/feeds";
import { notifyInboxes } from "@/lib/push";
import { sendSummaries } from "@/lib/summary";
import { runPackageBuild } from "@/lib/yearend";

export const maxDuration = 300;

const OPEN_RUN_GAP_MS = 60 * 60 * 1000;
const lastOpenRun = globalThis as unknown as { balanceCronOpenRunAt?: number };

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret) {
    if (req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse(null, { status: 401 });
  } else {
    const now = Date.now();
    if (lastOpenRun.balanceCronOpenRunAt && now - lastOpenRun.balanceCronOpenRunAt < OPEN_RUN_GAP_MS) return new NextResponse(null, { status: 204 });
    lastOpenRun.balanceCronOpenRunAt = now;
    await runSync();
    return new NextResponse(null, { status: 204 });
  }
  return NextResponse.json(await runSync());
}

async function runSync() {
  // On a copy that charges: first ask the payment service about any subscription it should have spoken about by now.
  const billing = await reconcileBilling().catch(() => ({ checked: 0, failed: 0 }));
  const { rows } = await pool.query("SELECT * FROM app.connections_due_for_sync(interval '12 hours')");
  let ok = 0;
  let failed = 0;
  let skipped = 0;
  const readOnly = new Map<string, boolean>();
  for (const c of rows) {
    // A business that is read-only until it's paid for takes nothing in; its feeds pick up where they left off afterwards.
    if (!readOnly.has(c.business_id)) readOnly.set(c.business_id, await billingLocked(c.business_id).catch(() => false));
    if (readOnly.get(c.business_id)) { skipped++; continue; }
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
      businessChanged(c.business_id);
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
  // Then the weekly summary and period reminders, for members who asked.
  const origin = await appOrigin().catch(() => null);
  const summaries = await sendSummaries(origin).catch(() => ({ checked: 0, summaries: 0, reminders: 0 }));
  return { connections: rows.length, ok, failed, skipped, packages, notifications, summaries, billing };
}
