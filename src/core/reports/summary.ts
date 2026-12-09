// A report said in a sentence, and its longest lines first. Phones lead with these.

export interface SummaryTotals { incomeMinor: number; expensesMinor: number; netMinor: number }

/** "You took in $7,729.25, spent $4,603.69 and kept $3,125.56." */
export function pnlSentence(t: SummaryTotals, money: (minor: number) => string, periodLabel: string): string {
  if (t.incomeMinor === 0 && t.expensesMinor === 0) return `Nothing came in or went out in ${periodLabel}.`;
  if (t.incomeMinor === 0) return `Nothing came in, and you spent ${money(t.expensesMinor)}.`;
  if (t.expensesMinor === 0) return `You took in ${money(t.incomeMinor)} and kept all of it.`;
  if (t.netMinor < 0) return `You took in ${money(t.incomeMinor)} and spent ${money(t.expensesMinor)}, which is ${money(-t.netMinor)} more than came in.`;
  return `You took in ${money(t.incomeMinor)}, spent ${money(t.expensesMinor)} and kept ${money(t.netMinor)}.`;
}

/**
 * How what was kept moved against an earlier period. Null when that period was empty.
 * A period that is still running isn't measured against a finished one: it says
 * where the earlier one ended instead.
 */
export function keptAgainst(now: SummaryTotals, before: SummaryTotals, money: (minor: number) => string, beforeLabel: string, stillRunning = false): string | null {
  if (before.incomeMinor === 0 && before.expensesMinor === 0) return null;
  if (stillRunning) {
    return before.netMinor < 0
      ? `So far. ${beforeLabel} ended ${money(-before.netMinor)} short.`
      : `So far. ${beforeLabel} ended with ${money(before.netMinor)} kept.`;
  }
  const d = now.netMinor - before.netMinor;
  if (d === 0) return `That is the same as ${beforeLabel}.`;
  return `That is ${money(Math.abs(d))} ${d > 0 ? "more" : "less"} than ${beforeLabel}.`;
}

/**
 * The largest lines, with the rest to fold under "Everything else". A single
 * leftover line is shown rather than folded: a fold of one saves nothing.
 */
export function topLines<T>(rows: T[], amountOf: (row: T) => number, keep = 4): { top: T[]; rest: T[]; restMinor: number } {
  const sorted = [...rows].sort((a, b) => Math.abs(amountOf(b)) - Math.abs(amountOf(a)));
  if (sorted.length <= keep + 1) return { top: sorted, rest: [], restMinor: 0 };
  const rest = sorted.slice(keep);
  return { top: sorted.slice(0, keep), rest, restMinor: rest.reduce((t, r) => t + amountOf(r), 0) };
}
