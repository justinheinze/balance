// Where a source sends the owner back after they authorize two pans. Checks
// the one-time state, finishes connecting, and starts the first sync in the
// background. Errors come back to the sources page as a short message.
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { afterwards } from "@/lib/kept";
import { getAdapter } from "@/adapters/registry";
import { AdapterInputError } from "@/core/adapter";
import { checkState, ConnectionError, finishConnect, syncConnection } from "@/core/connections";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { appOrigin, CONNECT_COOKIE, feedDeps, secretKeys } from "@/lib/feeds";
import { requireMembership } from "@/lib/session";

export async function GET(req: NextRequest, { params }: { params: Promise<{ adapterKey: string }> }) {
  const { adapterKey } = await params;
  const jar = await cookies();
  const businessId = jar.get(CONNECT_COOKIE)?.value ?? "";
  jar.delete(CONNECT_COOKIE);
  const origin = await appOrigin();
  if (!/^[0-9a-f-]{36}$/.test(businessId)) return NextResponse.redirect(`${origin}/`);
  const back = (q: string) => NextResponse.redirect(`${origin}/b/${businessId}/settings/sources?${q}`);

  const m = await requireMembership(businessId);
  if (!can(m.role, "manageConnections")) return back("error=" + encodeURIComponent("Only an owner can connect a source."));
  const query = Object.fromEntries(req.nextUrl.searchParams.entries());
  let connectionId: string;
  try {
    const adapter = getAdapter(adapterKey);
    connectionId = await ledger.tx(m.actor, async (db) => {
      const ctx = await ledger.businessContext(db, m.actor);
      const id = await checkState(db, businessId, query.state ?? "");
      await finishConnect(db, secretKeys(), adapter, ctx, id, query);
      return id;
    });
  } catch (e) {
    const msg = e instanceof ConnectionError || e instanceof AdapterInputError ? e.message : "Connecting didn't finish. Try again.";
    return back("error=" + encodeURIComponent(msg));
  }
  afterwards(() => syncConnection(feedDeps(businessId), m.actor, connectionId).catch(() => {}));
  return back(`connected=${connectionId}`);
}
