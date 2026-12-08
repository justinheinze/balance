// Putting periods side by side: this month against last month, this quarter
// against the same quarter a year ago, or a year a month at a time. Pure, so
// it can be tested without a database; the numbers come from the P&L engine.

import { DateTime } from "luxon";
import { adjacent, customPeriod, lastDay, monthPeriod, quarterPeriod, yearPeriod, type Period, type PeriodContext } from "./period";
import { rowKey, type PnlReport, type PnlRow } from "./pnl";

export type CompareWith = "prev" | "year" | "months";

export function parseCompare(v: string | undefined): CompareWith | null {
  return v === "prev" || v === "year" || v === "months" ? v : null;
}

const d = (s: string) => DateTime.fromISO(s, { zone: "utc" });
const iso = (x: DateTime) => x.toFormat("yyyy-MM-dd");

/** The same period one year earlier. Feb 29 falls back to Feb 28. */
export function yearBefore(p: Period, ctx: PeriodContext): Period {
  const from = d(p.from);
  if (p.kind === "month") return monthPeriod(from.year - 1, from.month);
  if (p.kind === "quarter") return quarterPeriod(from.year - 1, Math.ceil(from.month / 3));
  if (p.kind === "year") return yearPeriod(from.year - 1, ctx);
  return customPeriod(iso(from.minus({ years: 1 })), iso(d(lastDay(p)).minus({ years: 1 })))!;
}

/** The period to set beside `p`. */
export function otherPeriod(p: Period, ctx: PeriodContext, compare: "prev" | "year"): Period {
  return compare === "prev" ? adjacent(p, ctx).prev : yearBefore(p, ctx);
}

/** The most months shown side by side. */
export const MAX_MONTHS = 12;

/**
 * The months to show for "month by month". A single month shows the six
 * months ending with it; a longer period shows the months it touches, the
 * last twelve when there are more.
 */
export function monthsFor(p: Period): Period[] {
  const first = d(p.from).startOf("month");
  const last = d(lastDay(p)).startOf("month");
  const count = Math.round(last.diff(first, "months").months) + 1;
  const n = count === 1 ? 6 : Math.min(count, MAX_MONTHS);
  return Array.from({ length: n }, (_, i) => last.minus({ months: n - 1 - i })).map((m) => monthPeriod(m.year, m.month));
}

/** The twelve months ending with the month `p` ends in, for the trend. */
export function trailingMonths(p: Period, n = 12): Period[] {
  const last = d(lastDay(p)).startOf("month");
  return Array.from({ length: n }, (_, i) => last.minus({ months: n - 1 - i })).map((m) => monthPeriod(m.year, m.month));
}

export interface ComparedRow {
  key: string;
  categoryId: string | null;
  name: string;
  /** One amount per column, 0 where the row has nothing in that period. */
  amounts: number[];
}

/**
 * Lines every column up by row. Rows keep the order of the first report that
 * has them, so the current period's order leads and rows found only in an
 * older period follow.
 */
export function alignRows(columns: PnlRow[][]): ComparedRow[] {
  const out = new Map<string, ComparedRow>();
  columns.forEach((rows, i) => {
    for (const r of rows) {
      const key = rowKey(r);
      const row = out.get(key) ?? { key, categoryId: r.categoryId, name: r.name, amounts: columns.map(() => 0) };
      row.amounts[i] = r.amountMinor;
      out.set(key, row);
    }
  });
  return [...out.values()];
}

export interface Change {
  /** now minus before. */
  minor: number;
  /** Whole percent of the earlier amount, or null when there is nothing to measure against (zero, or a sign flip). */
  pct: number | null;
}

/** How an amount moved. A percent only means something between two amounts of the same sign. */
export function change(now: number, before: number): Change {
  const minor = now - before;
  if (before === 0 || Math.sign(now) * Math.sign(before) < 0) return { minor, pct: null };
  return { minor, pct: Math.round((minor / Math.abs(before)) * 100) };
}

export type Totals = PnlReport["totals"];

/** One bar of the trend: a month and what was kept in it. */
export interface TrendPoint {
  period: Period;
  totals: Totals;
}

export interface TrendGeometry {
  /** y of the zero line, in the same units as `height`. */
  zeroY: number;
  bars: { x: number; y: number; width: number; height: number; point: TrendPoint }[];
}

/**
 * Bars about a zero line for net profit by month: a profit rises from the
 * line, a loss hangs below it, all on one scale.
 */
export function trendGeometry(points: TrendPoint[], width: number, height: number, gap = 6): TrendGeometry {
  const max = Math.max(0, ...points.map((p) => p.totals.netMinor));
  const min = Math.min(0, ...points.map((p) => p.totals.netMinor));
  const span = max - min || 1;
  // With nothing to show, the line sits at the bottom.
  const zeroY = max === 0 && min === 0 ? height : (max / span) * height;
  const slot = width / Math.max(1, points.length);
  const barWidth = Math.max(2, slot - gap);
  return {
    zeroY,
    bars: points.map((point, i) => {
      const h = (Math.abs(point.totals.netMinor) / span) * height;
      return { x: i * slot + gap / 2, y: point.totals.netMinor >= 0 ? zeroY - h : zeroY, width: barWidth, height: h, point };
    }),
  };
}
