// Recurring costs: charges that come back on a schedule (rent, software,
// insurance, a weekly linen service), found from the expenses already in the
// books. Nothing is stored and nothing is asked: the same vendor paid about
// the same amount at a steady gap is a recurring cost, and from its rhythm
// come when the next one is expected, whether the price changed, whether one
// was missed and whether one was charged twice.
//
// Detection is pure so it can be tested without a database.

import type pg from "pg";
import { DateTime } from "luxon";
import { atOnce } from "./ahead";

export type Cadence = "weekly" | "every_two_weeks" | "monthly" | "quarterly" | "yearly";

/** The usual gap in days, the widest and narrowest gap still counted as on schedule, and how many a year. */
const CADENCES: Record<Cadence, { days: number; min: number; max: number; perYear: number; label: string; graceDays: number }> = {
  weekly: { days: 7, min: 5, max: 9, perYear: 52, label: "Every week", graceDays: 3 },
  every_two_weeks: { days: 14, min: 12, max: 18, perYear: 26, label: "Every two weeks", graceDays: 4 },
  monthly: { days: 30, min: 26, max: 35, perYear: 12, label: "Every month", graceDays: 6 },
  quarterly: { days: 91, min: 80, max: 100, perYear: 4, label: "Every three months", graceDays: 12 },
  yearly: { days: 365, min: 350, max: 380, perYear: 1, label: "Every year", graceDays: 20 },
};
export const cadenceLabel = (c: Cadence) => CADENCES[c].label;

export interface Charge {
  expenseId: string;
  vendorId: string;
  vendor: string;
  /** YYYY-MM-DD */
  date: string;
  amountMinor: number;
  categoryId: string | null;
}

export type Flag =
  | { kind: "price_up" | "price_down"; fromMinor: number; toMinor: number }
  /** The next one was expected on this day and hasn't shown up. */
  | { kind: "missed"; expectedOn: string }
  /** Two charges of the same amount close together. */
  | { kind: "possible_duplicate"; expenseIds: [string, string]; on: string };

export interface RecurringCost {
  /** Stable for a vendor and price band: the vendor id, plus a band number when one vendor has several. */
  key: string;
  vendorId: string;
  vendor: string;
  categoryId: string | null;
  cadence: Cadence;
  /** The usual amount: the median of the latest charges. */
  typicalMinor: number;
  /** True when the amount moves around by more than a tenth (a utility bill, a contractor). */
  varies: boolean;
  /** The usual amount as a monthly cost. */
  monthlyMinor: number;
  count: number;
  last: { expenseId: string; date: string; amountMinor: number };
  /** When the next one is expected. Null once it has stopped. */
  nextOn: string | null;
  /** No charge for more than two cycles: it probably ended. */
  stopped: boolean;
  flags: Flag[];
}

const day = (s: string) => DateTime.fromISO(s, { zone: "utc" });
const gapDays = (a: string, b: string) => Math.round(day(b).diff(day(a), "days").days);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};

/**
 * Splits one vendor's charges into price bands, so a bank's $15 monthly fee
 * and its $2,000 loan payment are two things. A charge joins a band when it
 * is within 35% of the band's median.
 */
export function priceBands(charges: Charge[]): Charge[][] {
  const bands: Charge[][] = [];
  for (const c of [...charges].sort((a, b) => a.amountMinor - b.amountMinor)) {
    const band = bands[bands.length - 1];
    if (band && c.amountMinor <= median(band.map((x) => x.amountMinor)) * 1.35) band.push(c);
    else bands.push([c]);
  }
  return bands;
}

function cadenceOf(gaps: number[]): Cadence | null {
  const mid = median(gaps);
  const found = (Object.keys(CADENCES) as Cadence[]).find((c) => mid >= CADENCES[c].min && mid <= CADENCES[c].max);
  if (!found) return null;
  // Steady: at least three gaps in four are on schedule (a skipped one shows as a double gap).
  const { min, max } = CADENCES[found];
  const onTime = gaps.filter((g) => g >= min && g <= max).length;
  return onTime / gaps.length >= 0.75 ? found : null;
}

function detectBand(charges: Charge[], today: string, band: number, bandCount: number): RecurringCost | null {
  const sorted = [...charges].sort((a, b) => a.date.localeCompare(b.date));
  // Two charges of the same amount within three days are one occurrence, and worth a look.
  const occurrences: Charge[] = [];
  const duplicates: Flag[] = [];
  for (const c of sorted) {
    const prev = occurrences[occurrences.length - 1];
    if (prev && gapDays(prev.date, c.date) <= 3 && prev.amountMinor === c.amountMinor) {
      duplicates.push({ kind: "possible_duplicate", expenseIds: [prev.expenseId, c.expenseId], on: c.date });
      continue;
    }
    occurrences.push(c);
  }
  // Three makes a pattern; a yearly cost is believed after two.
  if (occurrences.length < 2) return null;
  const gaps = occurrences.slice(1).map((c, i) => gapDays(occurrences[i]!.date, c.date));
  const cadence = cadenceOf(gaps);
  if (!cadence || (occurrences.length < 3 && cadence !== "yearly")) return null;
  const spec = CADENCES[cadence];

  const last = occurrences[occurrences.length - 1]!;
  const earlier = occurrences.slice(-4, -1).map((c) => c.amountMinor);
  const usualBefore = median(earlier);
  const recent = occurrences.slice(-3).map((c) => c.amountMinor);
  const all = occurrences.map((c) => c.amountMinor);
  const varies = (Math.max(...all) - Math.min(...all)) / median(all) > 0.1 && new Set(earlier).size > 1;
  const typicalMinor = varies ? median(recent) : last.amountMinor;

  const next = cadence === "monthly" ? day(last.date).plus({ months: 1 })
    : cadence === "quarterly" ? day(last.date).plus({ months: 3 })
    : cadence === "yearly" ? day(last.date).plus({ years: 1 })
    : day(last.date).plus({ days: spec.days });
  const nextOn = next.toFormat("yyyy-MM-dd");
  const overdueDays = gapDays(nextOn, today);
  const stopped = overdueDays > spec.days * 2;

  const flags: Flag[] = [];
  // A steady price that moved by at least 3% and a dollar.
  if (!varies && earlier.length > 0 && new Set(earlier).size === 1 && last.amountMinor !== usualBefore) {
    const diff = Math.abs(last.amountMinor - usualBefore);
    if (diff >= 100 && diff / usualBefore >= 0.03) flags.push({ kind: last.amountMinor > usualBefore ? "price_up" : "price_down", fromMinor: usualBefore, toMinor: last.amountMinor });
  }
  if (!stopped && overdueDays > spec.graceDays) flags.push({ kind: "missed", expectedOn: nextOn });
  // Only a recent double charge is still worth chasing.
  flags.push(...duplicates.filter((d) => d.kind === "possible_duplicate" && gapDays(d.on, today) <= 45));

  return {
    key: bandCount > 1 ? `${last.vendorId}:${band}` : last.vendorId,
    vendorId: last.vendorId, vendor: last.vendor, categoryId: last.categoryId,
    cadence, typicalMinor, varies,
    monthlyMinor: Math.round((typicalMinor * spec.perYear) / 12),
    count: occurrences.length,
    last: { expenseId: last.expenseId, date: last.date, amountMinor: last.amountMinor },
    nextOn: stopped ? null : nextOn,
    stopped, flags,
  };
}

/** Finds the recurring costs in a set of charges. `today` is YYYY-MM-DD in the business's time zone. */
export function detectRecurring(charges: Charge[], today: string): RecurringCost[] {
  const byVendor = new Map<string, Charge[]>();
  for (const c of charges) byVendor.set(c.vendorId, [...(byVendor.get(c.vendorId) ?? []), c]);
  const out: RecurringCost[] = [];
  for (const list of byVendor.values()) {
    // First as one stream (a bill whose amount drifts); if that has no rhythm, by price band.
    const whole = detectBand(list, today, 0, 1);
    if (whole) { out.push(whole); continue; }
    const bands = priceBands(list);
    if (bands.length < 2) continue;
    bands.forEach((b, i) => { const r = detectBand(b, today, i, bands.length); if (r) out.push(r); });
  }
  return out.sort((a, b) => Number(a.stopped) - Number(b.stopped) || b.monthlyMinor - a.monthlyMinor || a.vendor.localeCompare(b.vendor));
}

/** What the active recurring costs add up to in a month. */
export function monthlyTotal(costs: RecurringCost[]): number {
  return costs.filter((c) => !c.stopped).reduce((t, c) => t + c.monthlyMinor, 0);
}

export interface Expected { key: string; vendor: string; categoryId: string | null; on: string; amountMinor: number }

/**
 * The dates each active cost is expected between two days (from inclusive, to
 * exclusive), for looking ahead. A cost that is overdue is expected on `from`.
 */
export function expectedBetween(costs: RecurringCost[], from: string, to: string): Expected[] {
  const out: Expected[] = [];
  for (const c of costs) {
    if (c.stopped || !c.nextOn) continue;
    let on: DateTime = day(c.nextOn);
    const step = (x: DateTime): DateTime => c.cadence === "monthly" ? x.plus({ months: 1 }) : c.cadence === "quarterly" ? x.plus({ months: 3 })
      : c.cadence === "yearly" ? x.plus({ years: 1 }) : x.plus({ days: CADENCES[c.cadence].days });
    // An overdue one that still looks alive is assumed to land now, once.
    if (on < day(from)) { out.push({ key: c.key, vendor: c.vendor, categoryId: c.categoryId, on: from, amountMinor: c.typicalMinor }); on = step(on); while (on < day(from)) on = step(on); }
    for (let i = 0; i < 60 && on < day(to); i++, on = step(on)) out.push({ key: c.key, vendor: c.vendor, categoryId: c.categoryId, on: on.toFormat("yyyy-MM-dd"), amountMinor: c.typicalMinor });
  }
  return out.sort((a, b) => a.on.localeCompare(b.on) || a.vendor.localeCompare(b.vendor));
}

/** How far back to look: long enough to see a yearly cost twice. */
export const LOOKBACK_MONTHS = 26;

export interface RecurringReport {
  currency: string;
  today: string;
  costs: RecurringCost[];
  monthlyMinor: number;
  categories: Map<string, string>;
}

/** The business's recurring costs as of today. Must run inside a transaction with the user's RLS context set. */
export async function loadRecurring(db: pg.ClientBase, businessId: string, now: DateTime = DateTime.now()): Promise<RecurringReport> {
  const [business, categories] = await atOnce(db, [
    () => db.query("SELECT currency, time_zone FROM businesses WHERE id = $1", [businessId]),
    () => db.query("SELECT id, name FROM categories WHERE business_id = $1", [businessId]),
  ]);
  const b = business.rows[0];
  if (!b) throw new Error("Business not found");
  const today = now.setZone(b.time_zone).toFormat("yyyy-MM-dd");
  const since = day(today).minus({ months: LOOKBACK_MONTHS }).toFormat("yyyy-MM-dd");
  const { rows } = await db.query(
    `SELECT e.id, e.vendor_party_id, pa.display_name, to_char(e.incurred_on, 'YYYY-MM-DD') AS date, e.amount_minor::bigint AS amount,
            (SELECT l.category_id FROM effective_expense_lines l WHERE l.expense_id = e.id ORDER BY l.amount_minor DESC LIMIT 1) AS category_id
       FROM expenses e JOIN parties pa ON pa.id = e.vendor_party_id
      WHERE e.business_id = $1 AND e.voided_at IS NULL AND e.incurred_on >= $2::date AND e.incurred_on <= $3::date
      ORDER BY e.incurred_on`,
    [businessId, since, today],
  );
  const costs = detectRecurring(rows.map((r) => ({
    expenseId: r.id, vendorId: r.vendor_party_id, vendor: r.display_name, date: r.date, amountMinor: Number(r.amount), categoryId: r.category_id,
  })), today);
  const cats = categories.rows;
  return { currency: b.currency, today, costs, monthlyMinor: monthlyTotal(costs), categories: new Map(cats.map((c) => [c.id, c.name])) };
}
