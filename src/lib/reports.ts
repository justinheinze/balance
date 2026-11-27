import "server-only";
import { notFound } from "next/navigation";
import { parsePeriod, periodContext, type Period, type PeriodContext, type PeriodKind } from "@/core/reports/period";
import { can } from "@/core/roles";
import { ledger } from "./db";
import { requireMembership } from "./session";

export type ReportSearch = { period?: string; from?: string; to?: string; month?: string };

/**
 * Everything a report page starts with: the member (404 unless they can view
 * reports), the business's period settings and the period in the URL.
 * `?month=YYYY-MM` from older links still works.
 */
export async function reportPage(businessId: string, q: ReportSearch, fallback: Exclude<PeriodKind, "custom"> = "month") {
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const ctx: PeriodContext & { currency: string } = await ledger.tx(m.actor, (db) => periodContext(db, businessId));
  const period: Period = parsePeriod({ ...q, period: q.period ?? q.month }, ctx, fallback);
  return { m, ctx, period, range: { from: period.from, to: period.to } };
}
