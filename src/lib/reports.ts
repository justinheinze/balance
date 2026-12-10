import "server-only";
import type pg from "pg";
import { notFound } from "next/navigation";
import { parsePeriod, periodContext, type Period, type PeriodContext, type PeriodKind } from "@/core/reports/period";
import { can } from "@/core/roles";
import { ledger } from "./db";
import { keptRead, requireMembership } from "./session";

type Kind = Exclude<PeriodKind, "custom">;

export type ReportSearch = { period?: string; from?: string; to?: string; month?: string };

/**
 * Everything a report page starts with: the member (404 unless they can view
 * reports), the business's period settings and the period in the URL.
 * `?month=YYYY-MM` from older links still works.
 */
export async function reportPage(
  businessId: string,
  q: ReportSearch,
  /** The period kind to open on without one in the URL, or a query that reads it from the business's settings. */
  fallback: Kind | ((db: pg.ClientBase) => Promise<Kind>) = "month",
) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  // Kept until anything in the business changes: every report starts here.
  const { ctx, kind } = await keptRead(m, "reportPage", [typeof fallback === "function" ? fallback.toString() : fallback], async (db) => ({
    ctx: (await periodContext(db, businessId)) as PeriodContext & { currency: string },
    kind: typeof fallback === "function" ? await fallback(db) : fallback,
  }));
  const period: Period = parsePeriod({ ...q, period: q.period ?? q.month }, ctx, kind);
  return { m, ctx, period, range: { from: period.from, to: period.to } };
}
