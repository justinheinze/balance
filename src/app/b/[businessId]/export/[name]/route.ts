import { DateTime } from "luxon";
import { EXPORTS, exportCsv, type ExportName } from "@/core/export";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

// One CSV download. Read as the signed-in user, so row-level security applies.
export async function GET(_req: Request, { params }: { params: Promise<{ businessId: string; name: string }> }) {
  const { businessId, name } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "exportData") || !(name in EXPORTS)) return new Response("Not found", { status: 404 });
  const csv = await ledger.tx(m.actor, (db) => exportCsv(db, businessId, name as ExportName));
  return new Response("﻿" + csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}-${DateTime.now().toISODate()}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
