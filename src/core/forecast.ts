// Cash forecast and "safe to spend".
//
// It starts from what the bank says is in the checking and savings accounts
// (typed in by the owner, moved along by bank lines posted since), adds the
// payouts already on their way, and takes off the costs that come back on a
// schedule (see recurring.ts). What is left at the lowest point, less the
// money being held for someone else (sales tax collected, tips owed, the
// owner's own tax set-aside), is what is safe to spend.
//
// Two things it deliberately leaves out, and the page says so:
//   - Sales that haven't happened yet. It never guesses income.
//   - Owner draws and moves between the business's own accounts. Draws are
//     what the answer is for.
// It is not tax advice: the set-aside is the owner's own rate, nothing more.

import type pg from "pg";
import { DateTime } from "luxon";
import { liabilityBalances } from "./liabilities";
import { expectedBetween, loadRecurring, type Expected } from "./recurring";
import { currentEstimateYear, estimateWorksheet, type EstimatePeriods } from "./reports/estimates";
import { periodContext } from "./reports/period";
import { atOnce } from "./ahead";

export const HORIZONS = [30, 60, 90] as const;
export type Horizon = (typeof HORIZONS)[number];
export const parseHorizon = (v: string | undefined): Horizon => (HORIZONS as readonly number[]).includes(Number(v)) ? (Number(v) as Horizon) : 30;

export interface ForecastEvent {
  on: string;
  kind: "in" | "out";
  label: string;
  amountMinor: number;
  /** Projected cash after this event. */
  afterMinor: number;
  /** An expected cost carries its recurring key; a payout its id. */
  ref: string;
}

export interface Held {
  key: "tax" | "sales_tax" | "tips" | "other";
  label: string;
  /** What is being held today. */
  heldMinor: number;
  /** Payments toward it already expected inside the window (they are in the timeline). */
  payingMinor: number;
  /** Still to keep back on top of the timeline: held less what the timeline already pays, never below zero. */
  keepMinor: number;
}

export interface Projection {
  events: ForecastEvent[];
  inMinor: number;
  outMinor: number;
  endMinor: number;
  low: { on: string; minor: number };
  held: Held[];
  keepMinor: number;
  /** The lowest point, less what is held for others. Can be negative. */
  safeMinor: number;
}

const iso = (d: DateTime) => d.toFormat("yyyy-MM-dd");
const day = (s: string) => DateTime.fromISO(s, { zone: "utc" });

/**
 * Lay the known money in and the expected costs on a timeline from today.
 * `heldFor` maps a category to the held bucket its payments draw down, so a
 * sales tax payment that is both held and expected isn't taken off twice.
 */
export function project(input: {
  today: string;
  cashMinor: number;
  payouts: { id: string; on: string; label: string; amountMinor: number }[];
  bills: Expected[];
  held: { key: Held["key"]; label: string; heldMinor: number; categoryIds: string[] }[];
}): Projection {
  const rows = [
    ...input.payouts.map((p) => ({ on: p.on < input.today ? input.today : p.on, kind: "in" as const, label: p.label, amountMinor: p.amountMinor, ref: p.id })),
    ...input.bills.map((b) => ({ on: b.on, kind: "out" as const, label: b.vendor, amountMinor: b.amountMinor, ref: b.key })),
    // Money in before money out on the same day would flatter the low point; assume the cost lands first.
  ].sort((a, b) => a.on.localeCompare(b.on) || (a.kind === b.kind ? a.label.localeCompare(b.label) : a.kind === "out" ? -1 : 1));

  let cash = input.cashMinor, inMinor = 0, outMinor = 0;
  let low = { on: input.today, minor: cash };
  const events: ForecastEvent[] = rows.map((r) => {
    if (r.kind === "in") { cash += r.amountMinor; inMinor += r.amountMinor; }
    else { cash -= r.amountMinor; outMinor += r.amountMinor; }
    if (cash < low.minor) low = { on: r.on, minor: cash };
    return { ...r, afterMinor: cash };
  });

  const held: Held[] = input.held.map((h) => {
    const payingMinor = input.bills.filter((b) => b.categoryId && h.categoryIds.includes(b.categoryId)).reduce((t, b) => t + b.amountMinor, 0);
    return { key: h.key, label: h.label, heldMinor: h.heldMinor, payingMinor, keepMinor: Math.max(0, h.heldMinor - payingMinor) };
  }).filter((h) => h.heldMinor > 0);
  const keepMinor = held.reduce((t, h) => t + h.keepMinor, 0);

  return { events, inMinor, outMinor, endMinor: cash, low, held, keepMinor, safeMinor: low.minor - keepMinor };
}

export interface CashAccount {
  id: string;
  nickname: string;
  type: "checking" | "savings";
  /** What the owner typed, and the day it was true at the end of. Null until they do. */
  balanceMinor: number | null;
  balanceOn: string | null;
  /** The typed balance moved along by bank lines posted after that day. */
  nowMinor: number | null;
  /** The last day a bank line moved it, if any did. */
  movedThrough: string | null;
}

export interface Forecast extends Projection {
  currency: string;
  today: string;
  days: Horizon;
  /** Exclusive end of the window. */
  until: string;
  accounts: CashAccount[];
  /** Null until at least one account has a balance. */
  cashMinor: number | null;
  /** The oldest day any counted balance is true as of: older than a week and the page asks for a fresh one. */
  staleSince: string | null;
  /** Whether the owner has a set-aside rate; without one nothing is held back for taxes. */
  hasRate: boolean;
  /** Recurring money out that was left off on purpose (draws, moves between own accounts). */
  leftOut: { vendor: string; amountMinor: number }[];
}

/** Must run inside a transaction with the user's RLS context set. */
export async function loadForecast(db: pg.ClientBase, businessId: string, days: Horizon, now: DateTime = DateTime.now(), sourceNames: Record<string, string> = {}): Promise<Forecast> {
  // What doesn't wait on another answer is asked for together, in two rounds.
  const [ctx, rec, accountRows, catRows, taxRows] = await atOnce(db, [
    () => periodContext(db, businessId),
    () => loadRecurring(db, businessId, now),
    () => db.query(
    `SELECT a.id, a.nickname, a.type, a.balance_minor::bigint AS balance, to_char(a.balance_on, 'YYYY-MM-DD') AS balance_on,
            m.moved::bigint AS moved, to_char(m.through, 'YYYY-MM-DD') AS through
       FROM accounts a
       LEFT JOIN LATERAL (
         SELECT COALESCE(sum(t.amount_minor), 0) AS moved, max(t.posted_on) AS through FROM bank_transactions t
          WHERE t.business_id = a.business_id AND t.account_id = a.id AND t.voided_at IS NULL AND t.posted_on > a.balance_on
       ) m ON true
      WHERE a.business_id = $1 AND a.archived_at IS NULL AND a.type IN ('checking', 'savings')
      ORDER BY a.type, a.nickname`,
      [businessId],
    ),
    () => db.query("SELECT id, template_key, type FROM categories WHERE business_id = $1 AND NOT on_pnl", [businessId]),
    () => db.query("SELECT estimate_periods FROM business_tax_settings WHERE business_id = $1", [businessId]),
  ]);
  const today = rec.today;
  const until = iso(day(today).plus({ days }));
  const accounts: CashAccount[] = accountRows.rows.map((r) => ({
    id: r.id, nickname: r.nickname, type: r.type,
    balanceMinor: r.balance === null ? null : Number(r.balance), balanceOn: r.balance_on,
    nowMinor: r.balance === null ? null : Number(r.balance) + Number(r.moved ?? 0),
    movedThrough: r.through,
  }));
  const known = accounts.filter((a) => a.nowMinor !== null);
  const cashMinor = known.length ? known.reduce((t, a) => t + a.nowMinor!, 0) : null;
  const asOf = known.map((a) => (a.movedThrough && a.movedThrough > a.balanceOn! ? a.movedThrough : a.balanceOn!)).sort();
  const staleSince = asOf[0] ?? null;
  const freshest = asOf.at(-1) ?? today;

  // Payouts sent but not yet seen on a bank line. One that should have
  // arrived by the day the balance was read is taken to be inside it already.
  const weekAgo = iso(day(today).minus({ days: 7 }));
  // Held for others. The tax figure is the owner's rate times profit so far
  // this year, less estimated payments recorded; it resets with the year.
  const kind: EstimatePeriods = taxRows.rows[0]?.estimate_periods ?? "quarters";
  const [payoutRows, w, bal] = await atOnce(db, [
    () => db.query(
    `SELECT p.id, to_char(p.arrival_on, 'YYYY-MM-DD') AS on, p.net_minor::bigint AS net, p.source
       FROM payouts p
      WHERE p.business_id = $1 AND p.voided_at IS NULL AND p.status <> 'failed' AND p.net_minor > 0
        AND p.arrival_on > $2::date AND p.arrival_on < $3::date
        AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.business_id = p.business_id AND t.matched_payout_id = p.id AND t.voided_at IS NULL)
      ORDER BY p.arrival_on`,
      [businessId, freshest > weekAgo ? freshest : weekAgo, until],
    ),
    () => estimateWorksheet(db, businessId, currentEstimateYear(kind, ctx, now), now),
    () => liabilityBalances(db, businessId, iso(day(today).plus({ days: 1 }))),
  ]);
  const payouts = payoutRows.rows.map((r) => ({ id: r.id as string, on: r.on as string, label: `Payout from ${sourceNames[r.source] ?? sourceName(r.source)}`, amountMinor: Number(r.net) }));

  const cats = catRows.rows;
  const byKey = (k: string) => cats.filter((c) => c.template_key === k).map((c) => c.id as string);
  // Draws, contributions and moves between the business's own accounts aren't costs to plan around.
  const skip = new Set(cats.filter((c) => c.template_key === "asset_transfer" || (c.type === "equity" && c.template_key !== "eq_estimated_tax")).map((c) => c.id as string));
  const expected = expectedBetween(rec.costs, today, until);
  const bills = expected.filter((b) => !b.categoryId || !skip.has(b.categoryId));
  const leftOut = rec.costs.filter((c) => !c.stopped && c.categoryId && skip.has(c.categoryId)).map((c) => ({ vendor: c.vendor, amountMinor: c.typicalMinor }));

  const cur = w.rows.filter((r) => r.when !== "future").at(-1);
  const taxHeld = cur && cur.setAsideToDateMinor !== null ? Math.max(0, cur.setAsideToDateMinor - cur.paidToDateMinor) : 0;
  const salesTaxIds = [...byKey("liab_sales_tax"), ...byKey("liab_store_tax")], tipIds = byKey("liab_tips");
  const sumOther = (ids: string[]) => bal.other.filter((o) => ids.includes(o.categoryId)).reduce((x, o) => x + Math.max(0, o.balanceMinor), 0);
  const held = [
    { key: "tax" as const, label: "Set aside for taxes", heldMinor: taxHeld, categoryIds: byKey("eq_estimated_tax") },
    { key: "sales_tax" as const, label: "Sales tax collected", heldMinor: sumOther(salesTaxIds), categoryIds: salesTaxIds },
    { key: "tips" as const, label: "Tips owed", heldMinor: sumOther(tipIds), categoryIds: tipIds },
  ];

  return {
    ...project({ today, cashMinor: cashMinor ?? 0, payouts, bills, held }),
    currency: ctx.currency, today, days, until, accounts, cashMinor, staleSince, hasRate: w.rateBps !== null, leftOut,
  };
}

function sourceName(source: string): string {
  return source.split(/[_-]/).map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ");
}

export class BalanceError extends Error {}

/** Record what an account held at the end of a day (today or earlier). */
export async function setAccountBalance(db: pg.ClientBase, businessId: string, accountId: string, balanceMinor: number, on: string, now: DateTime = DateTime.now()): Promise<void> {
  const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0]?.time_zone;
  if (!tz) throw new BalanceError("Business not found.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || !day(on).isValid) throw new BalanceError("Give the day as a date.");
  if (on > iso(now.setZone(tz))) throw new BalanceError("The day can't be in the future.");
  if (!Number.isSafeInteger(balanceMinor)) throw new BalanceError("Give the balance as an amount.");
  const r = await db.query(
    "UPDATE accounts SET balance_minor = $3, balance_on = $4::date WHERE business_id = $1 AND id = $2 AND type IN ('checking', 'savings') AND archived_at IS NULL",
    [businessId, accountId, balanceMinor, on],
  );
  if (r.rowCount !== 1) throw new BalanceError("That account can't hold a balance here.");
}
