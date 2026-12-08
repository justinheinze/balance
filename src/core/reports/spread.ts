// A sale that pays for several months (a yearly subscription), counted a
// month at a time on an accrual basis.
//
// The first month counts on the day of the sale, the second a month later,
// and so on. What isn't counted yet is held as "paid ahead". A refund takes
// back its share of the months already counted on the day it's given, and
// the months still to come shrink by the rest, so over its life the line
// counts exactly what was paid less what was refunded.
//
// Pure, integer cents only.

import { DateTime } from "luxon";

export interface SpreadLine {
  amountMinor: number;
  /** How many months the sale pays for, 2 or more. */
  months: number;
  /** YYYY-MM-DD, in the business's time zone. */
  soldOn: string;
  refunds: { id: string; amountMinor: number; on: string }[];
}

export interface SpreadStep {
  date: string;
  kind: "sale" | "month" | "refund";
  /** 1-based month of the term this step counts (the sale is month 1). */
  month: number;
  /** Counted as income on this date (negative for a refund). */
  earnedMinor: number;
  /** Change in what's held as paid ahead on this date. */
  heldMinor: number;
  refundId?: string;
}

/** a × b / c rounded to the nearest cent, halves away from zero. */
function share(a: number, b: number, c: number): number {
  const v = (a * b) / c;
  return v < 0 ? -Math.round(-v) : Math.round(v);
}

export function spreadSteps(l: SpreadLine): SpreadStep[] {
  const n = l.months;
  const start = DateTime.fromISO(l.soldOn, { zone: "utc" });
  const dates = Array.from({ length: n }, (_, i) => start.plus({ months: i }).toISODate()!);
  const base = Math.trunc(l.amountMinor / n);
  const shares = dates.map((_, i) => (i === 0 ? l.amountMinor - base * (n - 1) : base));
  const steps: SpreadStep[] = [];

  for (const r of [...l.refunds].sort((a, b) => a.on.localeCompare(b.on))) {
    // Months already counted on the refund's day, at least the first.
    const k = Math.max(1, dates.filter((d) => d <= r.on).length);
    // The refund comes out of each month in proportion to what that month holds.
    const counted = shares.slice(0, k).reduce((t, x) => t + x, 0);
    const left = shares.slice(k).reduce((t, x) => t + x, 0);
    const back = k >= n || left === 0 ? r.amountMinor : share(r.amountMinor, counted, counted + left);
    const later = r.amountMinor - back;
    let rest = later;
    for (let i = k; i < n && later !== 0; i++) {
      const cut = i === n - 1 ? rest : share(later, shares[i]!, left);
      shares[i]! -= cut;
      rest -= cut;
    }
    steps.push({ date: r.on < l.soldOn ? l.soldOn : r.on, kind: "refund", month: k, earnedMinor: -back, heldMinor: later === 0 ? 0 : -later, refundId: r.id });
  }
  steps.push({ date: dates[0]!, kind: "sale", month: 1, earnedMinor: shares[0]!, heldMinor: l.amountMinor - shares[0]! });
  for (let i = 1; i < n; i++) steps.push({ date: dates[i]!, kind: "month", month: i + 1, earnedMinor: shares[i]!, heldMinor: shares[i] === 0 ? 0 : -shares[i]! });
  return steps.sort((a, b) => a.date.localeCompare(b.date) || a.month - b.month);
}
