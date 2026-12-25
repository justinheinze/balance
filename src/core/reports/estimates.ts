// Quarterly estimate worksheet: net profit for each estimate period and the
// year to date, read from the P&L engine, an amount to set aside at the rate
// the owner chose, and the estimated tax payments already recorded.
//
// It never works out tax owed. The set-aside figure is the owner's own rate
// times year-to-date profit, nothing more. With no rate set ("Ask my
// preparer"), the worksheet shows profit and payments only.
//
// Periods follow the business's setting:
//   quarters: four three-month quarters from the start of the fiscal year.
//   uneven:   Jan–Mar, Apr–May, Jun–Aug, Sep–Dec of the calendar year.
// Which one applies, and when each payment is due, is for the preparer.

import type pg from "pg";
import { DateTime } from "luxon";
import { pnlLedger } from "./pnl";
import { customPeriod, periodContext, type PeriodContext } from "./period";
import { atOnce } from "../ahead";

export type EstimatePeriods = "quarters" | "uneven";

export interface EstimateRow {
  label: string;
  from: string;
  /** Exclusive. */
  to: string;
  /** Query string selecting this period on other reports. */
  query: string;
  /** Query string selecting the year to the end of this period. */
  ytdQuery: string;
  netMinor: number;
  ytdNetMinor: number;
  /** This period's change in the set-aside figure (can be negative after a loss). Null without a rate. */
  setAsideMinor: number | null;
  /** Rate × year-to-date profit, never below zero. Null without a rate. */
  setAsideToDateMinor: number | null;
  paidMinor: number;
  paidToDateMinor: number;
  /** "past", "current" or "future", by today's date in the business's time zone. */
  when: "past" | "current" | "future";
}

export interface EstimateWorksheet {
  currency: string;
  year: number;
  yearLabel: string;
  basis: "cash" | "accrual";
  periods: EstimatePeriods;
  rateBps: number | null;
  /** Category estimated tax payments are recorded in, if the business still has it. */
  paymentsCategory: { id: string; name: string } | null;
  rows: EstimateRow[];
  /** Settings still open with the preparer that affect this worksheet. */
  askPreparer: { rate: boolean; periods: boolean };
}

const iso = (x: DateTime) => x.toFormat("yyyy-MM-dd");

/** The estimate periods of a year. `year` is the fiscal year's start year for quarters, the calendar year for uneven periods. */
export function estimatePeriods(year: number, kind: EstimatePeriods, ctx: PeriodContext): { from: string; to: string; label: string }[] {
  const spans = kind === "uneven" ? [[1, 3], [4, 2], [6, 3], [9, 4]] : [0, 1, 2, 3].map((i) => [ctx.fiscalYearStartMonth + i * 3, 3]);
  return spans.map(([startMonth, months]) => {
    const start = DateTime.utc(year, 1, 1).plus({ months: startMonth! - 1 });
    const end = start.plus({ months: months! });
    const last = end.minus({ days: 1 });
    const label = start.year === last.year
      ? `${start.toFormat("LLL")}–${last.toFormat("LLL yyyy")}`
      : `${start.toFormat("LLL yyyy")}–${last.toFormat("LLL yyyy")}`;
    return { from: iso(start), to: iso(end), label };
  });
}

/** Rate × profit, rounded to the minor unit; nothing to set aside on a loss. */
export function setAside(profitMinor: number, rateBps: number): number {
  return profitMinor <= 0 ? 0 : Math.round((profitMinor * rateBps) / 10000);
}

/** The worksheet for one year. Must run inside a transaction with the user's RLS context set. */
export async function estimateWorksheet(
  db: pg.ClientBase,
  businessId: string,
  year: number,
  now: DateTime = DateTime.now(),
): Promise<EstimateWorksheet> {
  const [ctx, settings, taxCategory] = await atOnce(db, [
    () => periodContext(db, businessId),
    () => db.query(
      "SELECT estimate_set_aside_bps, estimate_periods, ask_preparer FROM business_tax_settings WHERE business_id = $1",
      [businessId],
    ),
    () => db.query(
      "SELECT id, name FROM categories WHERE business_id = $1 AND template_key = 'eq_estimated_tax'",
      [businessId],
    ),
  ]);
  const t = settings.rows[0];
  if (!t) throw new Error("Business not found");
  const kind: EstimatePeriods = t.estimate_periods;
  const rateBps: number | null = t.estimate_set_aside_bps === null ? null : Number(t.estimate_set_aside_bps);
  const cat = taxCategory.rows[0];

  const spans = estimatePeriods(year, kind, ctx);
  const yearFrom = spans[0]!.from;
  const { s, entries } = await pnlLedger(db, businessId, { from: yearFrom, to: spans[3]!.to });

  const today = iso(now.setZone(ctx.timeZone));
  const ytdLast = (to: string) => iso(DateTime.fromISO(to, { zone: "utc" }).minus({ days: 1 }));
  let ytdNet = 0, paidToDate = 0, prevSetAside = 0;
  const rows: EstimateRow[] = spans.map((p) => {
    let net = 0, paid = 0;
    for (const e of entries) {
      if (e.date < p.from || e.date >= p.to) continue;
      if (e.section === "income") net += e.amountMinor;
      else if (e.section === "expenses") net -= e.amountMinor;
      else if (cat && e.categoryId === cat.id) paid += e.amountMinor;
    }
    ytdNet += net;
    paidToDate += paid;
    const toDate = rateBps === null ? null : setAside(ytdNet, rateBps);
    const row: EstimateRow = {
      label: p.label, from: p.from, to: p.to,
      query: customPeriod(p.from, ytdLast(p.to))!.query,
      ytdQuery: customPeriod(yearFrom, ytdLast(p.to))!.query,
      netMinor: net, ytdNetMinor: ytdNet,
      setAsideMinor: toDate === null ? null : toDate - prevSetAside,
      setAsideToDateMinor: toDate,
      paidMinor: paid, paidToDateMinor: paidToDate,
      when: today >= p.to ? "past" : today >= p.from ? "current" : "future",
    };
    prevSetAside = toDate ?? 0;
    return row;
  });

  const fy = ctx.fiscalYearStartMonth;
  const yearLabel = kind === "uneven" || fy === 1 ? String(year) : `FY${year}`;
  return {
    currency: ctx.currency, year, yearLabel, basis: s.accounting_basis, periods: kind, rateBps,
    paymentsCategory: cat ? { id: cat.id, name: cat.name } : null,
    rows,
    askPreparer: {
      rate: rateBps === null || t.ask_preparer.includes("estimate_set_aside"),
      periods: t.ask_preparer.includes("estimate_periods"),
    },
  };
}

/** The year the worksheet opens on: the one today falls in. */
export function currentEstimateYear(kind: EstimatePeriods, ctx: PeriodContext, now: DateTime = DateTime.now()): number {
  const t = now.setZone(ctx.timeZone);
  if (kind === "uneven") return t.year;
  return t.month >= ctx.fiscalYearStartMonth ? t.year : t.year - 1;
}
