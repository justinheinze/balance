// Reporting periods shared by every report: a month, a calendar quarter, a
// year, or a custom date range. Dates are calendar dates in the business's
// time zone; `to` is exclusive, so a period is [from, to).
//
// Quarters are calendar quarters (Jan–Mar, Apr–Jun, …), the way sales tax and
// estimated payments are usually counted. A year follows the business's fiscal
// year start: with a January start, "2026" is Jan 1 to Dec 31 2026; with a
// July start, "FY2026" is the year that starts Jul 1 2026. Which periods the
// business files on is a setting, never assumed here.
//
// In a URL a period is one `period` parameter: 2026-11, 2026-Q3, 2026 or
// FY2026, or from=YYYY-MM-DD&to=YYYY-MM-DD (both inclusive in the URL) for a
// custom range.

import { DateTime } from "luxon";

export type PeriodKind = "month" | "quarter" | "year" | "custom";

export interface Period {
  kind: PeriodKind;
  /** First day, YYYY-MM-DD. */
  from: string;
  /** Day after the last day, YYYY-MM-DD. */
  to: string;
  /** "November 2026", "Jul–Sep 2026", "2026", "FY2026 (Jul 2026 – Jun 2027)", "Nov 3 – Nov 20, 2026". */
  label: string;
  /** Short label for navigation links: "October", "Q2", "2025". */
  short: string;
  /** Query string that selects this period, without the leading "?". */
  query: string;
}

export interface PeriodContext {
  timeZone: string;
  /** 1 = January. */
  fiscalYearStartMonth: number;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CUSTOM_DAYS = 366 * 2;

const d = (s: string) => DateTime.fromISO(s, { zone: "utc" });
const iso = (x: DateTime) => x.toFormat("yyyy-MM-dd");

export function monthPeriod(year: number, month: number): Period {
  const start = DateTime.utc(year, month, 1);
  return {
    kind: "month", from: iso(start), to: iso(start.plus({ months: 1 })),
    label: start.toFormat("LLLL yyyy"), short: start.toFormat("LLLL"), query: `period=${start.toFormat("yyyy-MM")}`,
  };
}

export function quarterPeriod(year: number, quarter: number): Period {
  const start = DateTime.utc(year, (quarter - 1) * 3 + 1, 1);
  const last = start.plus({ months: 2 });
  return {
    kind: "quarter", from: iso(start), to: iso(start.plus({ months: 3 })),
    label: `${start.toFormat("LLL")}–${last.toFormat("LLL yyyy")}`, short: `Q${quarter} ${year}`, query: `period=${year}-Q${quarter}`,
  };
}

/** The fiscal year that starts in `year`. */
export function yearPeriod(year: number, ctx: PeriodContext): Period {
  const start = DateTime.utc(year, ctx.fiscalYearStartMonth, 1);
  const end = start.plus({ years: 1 });
  if (ctx.fiscalYearStartMonth === 1) {
    return { kind: "year", from: iso(start), to: iso(end), label: String(year), short: String(year), query: `period=${year}` };
  }
  return {
    kind: "year", from: iso(start), to: iso(end),
    label: `FY${year} (${start.toFormat("LLL yyyy")} – ${end.minus({ days: 1 }).toFormat("LLL yyyy")})`,
    short: `FY${year}`, query: `period=FY${year}`,
  };
}

/** A custom range; `last` is inclusive. Null when the dates are invalid, reversed or more than two years apart. */
export function customPeriod(from: string, last: string): Period | null {
  if (!ISO.test(from) || !ISO.test(last)) return null;
  const a = d(from), b = d(last);
  if (!a.isValid || !b.isValid || b < a || b.diff(a, "days").days > MAX_CUSTOM_DAYS) return null;
  const sameYear = a.year === b.year;
  return {
    kind: "custom", from, to: iso(b.plus({ days: 1 })),
    label: `${a.toFormat(sameYear ? "LLL d" : "LLL d, yyyy")} – ${b.toFormat("LLL d, yyyy")}`,
    short: "Custom", query: `from=${from}&to=${last}`,
  };
}

/** Today's period of the given kind, in the business's time zone. */
export function currentPeriod(kind: Exclude<PeriodKind, "custom">, ctx: PeriodContext, now: DateTime = DateTime.now()): Period {
  const t = now.setZone(ctx.timeZone);
  if (kind === "month") return monthPeriod(t.year, t.month);
  if (kind === "quarter") return quarterPeriod(t.year, Math.ceil(t.month / 3));
  return yearPeriod(t.month >= ctx.fiscalYearStartMonth ? t.year : t.year - 1, ctx);
}

/** Reads a period from search params. Falls back to the current period of `fallback`. */
export function parsePeriod(
  q: { period?: string; from?: string; to?: string },
  ctx: PeriodContext,
  fallback: Exclude<PeriodKind, "custom"> = "month",
): Period {
  const p = q.period ?? "";
  let m: RegExpMatchArray | null;
  if ((m = p.match(/^(\d{4})-(0[1-9]|1[0-2])$/))) return monthPeriod(Number(m[1]), Number(m[2]));
  if ((m = p.match(/^(\d{4})-Q([1-4])$/))) return quarterPeriod(Number(m[1]), Number(m[2]));
  if ((m = p.match(/^(?:FY)?(\d{4})$/))) return yearPeriod(Number(m[1]), ctx);
  if (q.from && q.to) {
    const c = customPeriod(q.from, q.to);
    if (c) return c;
  }
  return currentPeriod(fallback, ctx);
}

/** The period before and after this one. A custom range moves by its own length. */
export function adjacent(p: Period, ctx: PeriodContext): { prev: Period; next: Period } {
  const from = d(p.from);
  if (p.kind === "month") return { prev: monthPeriod(from.minus({ months: 1 }).year, from.minus({ months: 1 }).month), next: monthPeriod(from.plus({ months: 1 }).year, from.plus({ months: 1 }).month) };
  if (p.kind === "quarter") {
    const prev = from.minus({ months: 3 }), next = from.plus({ months: 3 });
    return { prev: quarterPeriod(prev.year, Math.ceil(prev.month / 3)), next: quarterPeriod(next.year, Math.ceil(next.month / 3)) };
  }
  if (p.kind === "year") return { prev: yearPeriod(from.year - 1, ctx), next: yearPeriod(from.year + 1, ctx) };
  const days = d(p.to).diff(from, "days").days;
  const last = d(p.to).minus({ days: 1 });
  return {
    prev: customPeriod(iso(from.minus({ days })), iso(last.minus({ days })))!,
    next: customPeriod(iso(from.plus({ days })), iso(last.plus({ days })))!,
  };
}

/** The same kind of period containing `p`'s start, for switching kinds (month → its quarter → its year). */
export function periodOfKind(p: Period, kind: Exclude<PeriodKind, "custom">, ctx: PeriodContext): Period {
  const from = d(p.from);
  if (kind === "month") return monthPeriod(from.year, from.month);
  if (kind === "quarter") return quarterPeriod(from.year, Math.ceil(from.month / 3));
  return yearPeriod(from.month >= ctx.fiscalYearStartMonth ? from.year : from.year - 1, ctx);
}

/** The calendar year a period falls in, when it is exactly one calendar year (for 1099-K comparisons). */
export function calendarYearOf(p: Period): number | null {
  const a = d(p.from), b = d(p.to);
  return a.month === 1 && a.day === 1 && b.year === a.year + 1 && b.month === 1 && b.day === 1 ? a.year : null;
}

/** The last day of the period (inclusive), YYYY-MM-DD. */
export function lastDay(p: Period): string {
  return iso(d(p.to).minus({ days: 1 }));
}

/** Reads the business's period settings. Must run inside a transaction with the user's RLS context set. */
export async function periodContext(db: { query: (sql: string, params: unknown[]) => Promise<{ rows: any[] }> }, businessId: string): Promise<PeriodContext & { currency: string }> {
  const r = (await db.query("SELECT time_zone, fiscal_year_start_month, currency FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!r) throw new Error("Business not found");
  return { timeZone: r.time_zone, fiscalYearStartMonth: Number(r.fiscal_year_start_month), currency: r.currency };
}
