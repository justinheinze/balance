// The weekly summary and "a period just ended" reminders. The numbers come
// from the P&L engine; this decides which week, which periods, and the words.
//
// Reminders never give a due date. When a payment or a filing is due is for
// the preparer or the state to say (see PRODUCT.md: never guess on tax), so a
// reminder says a period has ended and where its numbers are.

import type pg from "pg";
import { DateTime } from "luxon";
import { formatMoney } from "./money";
import { change } from "./reports/compare";
import { estimatePeriods, type EstimatePeriods } from "./reports/estimates";
import { monthPeriod, quarterPeriod, yearPeriod, periodContext, type PeriodContext } from "./reports/period";
import { pnlSeries, type PnlRow } from "./reports/pnl";
import { atOnce } from "./ahead";

const iso = (x: DateTime) => x.toFormat("yyyy-MM-dd");
const d = (s: string) => DateTime.fromISO(s, { zone: "utc" });

export interface Week {
  /** Monday, YYYY-MM-DD. */
  from: string;
  /** The Monday after, exclusive. */
  to: string;
  /** "Nov 30 – Dec 6, 2026" */
  label: string;
}

/** The last full Monday-to-Sunday week before today, in the business's time zone. */
export function lastWeek(now: DateTime, timeZone: string): Week {
  const today = now.setZone(timeZone).startOf("day");
  const to = today.minus({ days: today.weekday - 1 });
  const from = to.minus({ days: 7 });
  const last = to.minus({ days: 1 });
  return { from: iso(from), to: iso(to), label: `${from.toFormat(from.year === last.year ? "LLL d" : "LLL d, yyyy")} – ${last.toFormat("LLL d, yyyy")}` };
}

export type SalesTaxFiling = "monthly" | "quarterly" | "yearly";

export interface ReminderSettings {
  estimatePeriods: EstimatePeriods;
  /** Null when the business collects no sales tax or hasn't said how often it files. */
  salesTaxFiling: SalesTaxFiling | null;
}

export interface Reminder {
  /** Stable per period, so the same one is never sent twice: "estimate:2026-07-01". */
  key: string;
  title: string;
  body: string;
  /** Path under the business, with its query: "reports/estimates". */
  path: string;
  /** The period's last day. */
  endedOn: string;
}

/**
 * Periods whose last day falls after `since` and before `today` (both
 * YYYY-MM-DD, in the business's time zone): each has ended and hasn't been
 * mentioned yet. Looks back at most 31 days, so turning reminders on doesn't
 * bring up old periods.
 */
export function periodsJustEnded(since: string | null, today: string, ctx: PeriodContext, s: ReminderSettings): Reminder[] {
  const floor = iso(d(today).minus({ days: 31 }));
  const after = since && since > floor ? since : floor;
  const ended = (to: string) => {
    const last = iso(d(to).minus({ days: 1 }));
    return last > after && last < today ? last : null;
  };
  const out: Reminder[] = [];
  const t = d(today);
  for (const year of [t.year - 1, t.year]) {
    for (const p of estimatePeriods(year, s.estimatePeriods, ctx)) {
      const last = ended(p.to);
      if (last) out.push({
        key: `estimate:${p.from}`, endedOn: last, path: "reports/estimates",
        title: `The estimate period ${p.label} has ended`,
        body: "Your worksheet shows the profit for it and what you planned to set aside. Check with your preparer whether a payment is due, and when.",
      });
    }
    const fy = yearPeriod(year, ctx);
    const fyLast = ended(fy.to);
    if (fyLast) out.push({
      key: `year:${fy.from}`, endedOn: fyLast, path: "export",
      title: `${fy.short} has ended`,
      body: "When the last entries are in, build the year-end package for your preparer. After it's filed, you can lock the year so it can't change.",
    });
    if (s.salesTaxFiling) {
      const periods = s.salesTaxFiling === "monthly" ? Array.from({ length: 12 }, (_, i) => monthPeriod(year, i + 1))
        : s.salesTaxFiling === "quarterly" ? [1, 2, 3, 4].map((q) => quarterPeriod(year, q))
        : [yearPeriod(year, { ...ctx, fiscalYearStartMonth: 1 })];
      for (const p of periods) {
        const last = ended(p.to);
        if (last) out.push({
          key: `sales-tax:${p.from}`, endedOn: last, path: `reports/sales-tax?${p.query}`,
          title: `Sales tax for ${p.label} is ready to review`,
          body: "The report shows taxable sales, what you collected and what you've paid. Your state sets the filing date.",
        });
      }
    }
  }
  return out.sort((a, b) => a.endedOn.localeCompare(b.endedOn) || a.key.localeCompare(b.key));
}

export interface Totals { incomeMinor: number; expensesMinor: number; netMinor: number }

export interface WeekSummary {
  business: string;
  currency: string;
  week: Week;
  totals: Totals;
  /** The week before, for comparison. */
  before: Totals;
  /** The month the week ended in, from its first day through the week's last day. */
  month: { label: string; totals: Totals };
  /** The largest expense rows of the week, biggest first. */
  topExpenses: PnlRow[];
  /** True when nothing came in or went out in the week. */
  quiet: boolean;
}

/** Last week's numbers. Must run inside a transaction with the user's RLS context set. */
export async function loadWeekSummary(db: pg.ClientBase, businessId: string, now: DateTime = DateTime.now()): Promise<WeekSummary> {
  const [ctx, named] = await atOnce(db, [
    () => periodContext(db, businessId),
    () => db.query("SELECT name FROM businesses WHERE id = $1", [businessId]),
  ]);
  const business = named.rows[0].name as string;
  const week = lastWeek(now, ctx.timeZone);
  const prev = { from: iso(d(week.from).minus({ days: 7 })), to: week.from };
  const lastDay = d(week.to).minus({ days: 1 });
  const month = { from: iso(lastDay.startOf("month")), to: week.to };
  const [w, p, m] = await pnlSeries(db, businessId, [{ from: week.from, to: week.to }, prev, month]);
  return {
    business, currency: ctx.currency, week,
    totals: w!.totals, before: p!.totals,
    month: { label: lastDay.toFormat("LLLL"), totals: m!.totals },
    topExpenses: [...w!.expenses].filter((r) => r.amountMinor > 0).sort((a, b) => b.amountMinor - a.amountMinor).slice(0, 3),
    quiet: w!.totals.incomeMinor === 0 && w!.totals.expensesMinor === 0,
  };
}

/** "up $120.00 (8%) from the week before", "the same as the week before". */
export function movement(now: number, before: number, currency: string): string {
  const c = change(now, before);
  if (c.minor === 0) return "the same as the week before";
  return `${c.minor > 0 ? "up" : "down"} ${formatMoney(Math.abs(c.minor), currency)}${c.pct !== null ? ` (${Math.abs(c.pct)}%)` : ""} from the week before`;
}

export interface Email { subject: string; text: string; html: string }

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The lines of a summary, shared by the email and the page so they can't disagree. */
export function summaryLines(s: WeekSummary): { kept: string; cameIn: string; wentOut: string; month: string } {
  const money = (v: number) => formatMoney(v, s.currency);
  const { netMinor, incomeMinor, expensesMinor } = s.totals;
  return {
    kept: s.quiet ? "Nothing came in or went out."
      : netMinor >= 0 ? `You kept ${money(netMinor)}, ${movement(netMinor, s.before.netMinor, s.currency)}.`
      : `You spent ${money(-netMinor)} more than came in.`,
    cameIn: `${money(incomeMinor)} came in, ${movement(incomeMinor, s.before.incomeMinor, s.currency)}.`,
    wentOut: `${money(expensesMinor)} went out, ${movement(expensesMinor, s.before.expensesMinor, s.currency)}.`,
    month: s.month.totals.netMinor >= 0
      ? `${s.month.label} so far: ${money(s.month.totals.netMinor)} kept, from ${money(s.month.totals.incomeMinor)} in and ${money(s.month.totals.expensesMinor)} out.`
      : `${s.month.label} so far: ${money(-s.month.totals.netMinor)} more went out than came in, with ${money(s.month.totals.incomeMinor)} in and ${money(s.month.totals.expensesMinor)} out.`,
  };
}

/**
 * The weekly email. `base` is the business's address in the app
 * ("https://example.com/b/<id>"). `waiting` is how many things are in the
 * Inbox, when the member can review it.
 */
export function summaryEmail(s: WeekSummary, opts: { base: string; waiting: number | null; reminders: Reminder[] }): Email {
  const money = (v: number) => formatMoney(v, s.currency);
  const l = summaryLines(s);
  const link = `${opts.base}/reports/week`;
  const settings = `${opts.base}/settings/notifications`;
  const lines = [l.kept, ...(s.quiet ? [] : [l.cameIn, l.wentOut]), l.month];
  const top = s.topExpenses.map((r) => `${r.name}: ${money(r.amountMinor)}`);
  const inbox = opts.waiting ? `${opts.waiting} ${opts.waiting === 1 ? "thing is" : "things are"} waiting in your Inbox: ${opts.base}/inbox` : "";
  const text = [
    `${s.business}, ${s.week.label}`, "", ...lines,
    ...(top.length ? ["", "Biggest costs of the week:", ...top.map((t) => `  ${t}`)] : []),
    ...(inbox ? ["", inbox] : []),
    ...opts.reminders.flatMap((r) => ["", `${r.title}.`, r.body, `${opts.base}/${r.path}`]),
    "", `See the week in two pans: ${link}`, "", `You asked for this summary. Turn it off here: ${settings}`, "",
  ].join("\n");
  const p = (t: string, style = "margin:0 0 8px") => `<p style="${style}">${t}</p>`;
  const html = `<div style="font-family:-apple-system,'Segoe UI',sans-serif;color:#1b2a38;max-width:520px;margin:0 auto;padding:24px">
${p("two pans", "font-size:20px;margin:0 0 24px")}
${p(`${esc(s.business)}, ${esc(s.week.label)}`, "margin:0 0 4px;color:#56697c;font-size:14px")}
${p(esc(l.kept), "font-size:20px;margin:0 0 16px")}
${(s.quiet ? [] : [l.cameIn, l.wentOut]).concat(l.month).map((t) => p(esc(t))).join("\n")}
${top.length ? p("Biggest costs of the week", "margin:20px 0 4px;color:#56697c;font-size:14px") + top.map((t) => p(esc(t), "margin:0 0 4px")).join("") : ""}
${opts.waiting ? p(`<a href="${esc(opts.base)}/inbox" style="color:#2b5f8e">${opts.waiting} ${opts.waiting === 1 ? "thing" : "things"} waiting in your Inbox</a>`, "margin:20px 0 8px") : ""}
${opts.reminders.map((r) => p(`<a href="${esc(`${opts.base}/${r.path}`)}" style="color:#2b5f8e">${esc(r.title)}</a>`, "margin:20px 0 4px") + p(esc(r.body), "margin:0 0 8px;color:#56697c;font-size:14px")).join("\n")}
${p(`<a href="${esc(link)}" style="display:inline-block;background:#2b5f8e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:999px">See the week in two pans</a>`, "margin:24px 0")}
${p(`You asked for this summary. <a href="${esc(settings)}" style="color:#56697c">Turn it off</a>.`, "color:#56697c;font-size:14px;margin:0")}
</div>`;
  return { subject: `${s.business}: your week, ${s.week.label}`, text, html };
}

/** An email for period reminders alone, on a day with no weekly summary. */
export function reminderEmail(business: string, reminders: Reminder[], base: string): Email {
  const settings = `${base}/settings/notifications`;
  const text = [
    business, ...reminders.flatMap((r) => ["", `${r.title}.`, r.body, `${base}/${r.path}`]),
    "", `You asked for these reminders. Turn them off here: ${settings}`, "",
  ].join("\n");
  const html = `<div style="font-family:-apple-system,'Segoe UI',sans-serif;color:#1b2a38;max-width:520px;margin:0 auto;padding:24px">
<p style="font-size:20px;margin:0 0 24px">two pans</p>
<p style="margin:0 0 4px;color:#56697c;font-size:14px">${esc(business)}</p>
${reminders.map((r) => `<p style="margin:16px 0 4px"><a href="${esc(`${base}/${r.path}`)}" style="color:#2b5f8e">${esc(r.title)}</a></p><p style="margin:0 0 8px;color:#56697c;font-size:14px">${esc(r.body)}</p>`).join("\n")}
<p style="color:#56697c;font-size:14px;margin:24px 0 0">You asked for these reminders. <a href="${esc(settings)}" style="color:#56697c">Turn them off</a>.</p>
</div>`;
  return { subject: reminders.length === 1 ? `${business}: ${reminders[0]!.title.replace(/^The /, "the ")}` : `${business}: ${reminders.length} periods have ended`, text, html };
}
