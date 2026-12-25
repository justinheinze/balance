import "server-only";
import { DateTime } from "luxon";
import { loadInbox } from "@/core/inbox";
import type { Actor } from "@/core/ledger";
import { periodContext } from "@/core/reports/period";
import { can } from "@/core/roles";
import { lastWeek, loadWeekSummary, periodsJustEnded, reminderEmail, summaryEmail, type Reminder, type ReminderSettings, type WeekSummary } from "@/core/summary";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { ledger, pool } from "./db";
import { sendEmail } from "./email";
import { notifyMember } from "./push";
import { myBusinesses } from "./session";
import { atOnce } from "@/core/ahead";

// The weekly summary (Mondays) and "a period just ended" reminders, sent
// after the daily sync to each member who asked. Email carries the numbers;
// a notification only says there's something to read, since it can show on a
// lock screen. Each is sent once: the week and the day checked through are
// kept on the member's preferences.

/** How the business reports, for reminders. Must run inside a transaction with the user's RLS context set. */
export async function reminderSettings(db: { query: (sql: string, params: unknown[]) => Promise<{ rows: any[] }> }, businessId: string): Promise<ReminderSettings> {
  const r = (await db.query(
    `SELECT t.estimate_periods, t.sales_tax_filing_frequency, p.collects_sales_tax
       FROM business_tax_settings t LEFT JOIN business_profiles p ON p.business_id = t.business_id WHERE t.business_id = $1`,
    [businessId],
  )).rows[0];
  return {
    estimatePeriods: r?.estimate_periods ?? "quarters",
    salesTaxFiling: r?.collects_sales_tax === false ? null : r?.sales_tax_filing_frequency ?? null,
  };
}

/** Last week for one member, with how much is waiting for them. */
export async function weekFor(actor: Actor, role: Parameters<typeof can>[0], now: DateTime = DateTime.now()): Promise<{ summary: WeekSummary; waiting: number | null }> {
  return ledger.tx(actor, async (db) => {
    if (!can(role, "reviewInbox")) return { summary: await loadWeekSummary(db, actor.businessId, now), waiting: null };
    // The week's figures and the count of what's waiting don't depend on each other.
    const [summary, waiting] = await atOnce(db, [
      () => loadWeekSummary(db, actor.businessId, now),
      async () => {
        const p = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS} FROM business_profiles WHERE business_id = $1`, [actor.businessId])).rows[0];
        const { features } = planFor(p);
        return (await loadInbox(db, actor.businessId, { bank: features.bank, deposits: features.deposits })).items.length;
      },
    ]);
    return { summary, waiting };
  });
}

export interface SummaryRun { checked: number; summaries: number; reminders: number }

/** Sends what's due. `origin` is the app's address, for links in email. */
export async function sendSummaries(origin: string | null, now: DateTime = DateTime.now()): Promise<SummaryRun> {
  const { rows } = await pool.query("SELECT * FROM app.summaries_due()");
  const run: SummaryRun = { checked: rows.length, summaries: 0, reminders: 0 };
  for (const r of rows) {
    const actor: Actor = { userId: r.user_id, businessId: r.business_id };
    try {
      const m = (await myBusinesses(actor.userId)).find((b) => b.businessId === actor.businessId);
      if (!m || !can(m.role, "viewReports")) continue;
      const base = origin ? `${origin}/b/${actor.businessId}` : null;
      const { ctx, settings } = await ledger.tx(actor, async (db) => ({ ctx: await periodContext(db, actor.businessId), settings: await reminderSettings(db, actor.businessId) }));
      const today = now.setZone(ctx.timeZone).toISODate()!;
      const since: string | null = r.last_reminder_on ? DateTime.fromJSDate(r.last_reminder_on).toISODate() : null;
      const reminders: Reminder[] = r.period_reminders ? periodsJustEnded(since, today, ctx, settings) : [];
      const week = lastWeek(now, ctx.timeZone);
      const lastSent: string | null = r.last_summary_week ? DateTime.fromJSDate(r.last_summary_week).toISODate() : null;
      const summaryDue = r.weekly_summary && lastSent !== week.from;

      if (summaryDue) {
        const { summary, waiting } = await weekFor(actor, m.role, now);
        // A week with nothing in it and nothing to say isn't worth an email.
        if (!summary.quiet || reminders.length || waiting) {
          const emailed = base ? await sendEmail(r.email, summaryEmail(summary, { base, waiting, reminders })) : false;
          const pushed = await notifyMember(actor, { title: m.name, body: "Your summary of last week is ready", url: `/b/${actor.businessId}/reports/week`, tag: `week-${actor.businessId}` });
          if (emailed || pushed) run.summaries++;
        }
      } else if (reminders.length) {
        const emailed = base ? await sendEmail(r.email, reminderEmail(m.name, reminders, base)) : false;
        const first = reminders[0]!;
        const pushed = await notifyMember(actor, {
          title: m.name, body: reminders.length === 1 ? first.title : `${reminders.length} periods have ended`,
          url: `/b/${actor.businessId}/${reminders.length === 1 ? first.path : "reports"}`, tag: `period-${actor.businessId}`,
        });
        if (emailed || pushed) run.reminders++;
      }
      // Yesterday is the last day that can have been checked: a period ending today is mentioned tomorrow.
      const checkedThrough = DateTime.fromISO(today).minus({ days: 1 }).toISODate();
      await ledger.tx(actor, (db) => db.query(
        `UPDATE notification_prefs SET last_summary_week = CASE WHEN $3 THEN $4::date ELSE last_summary_week END,
                last_reminder_on = CASE WHEN period_reminders THEN $5::date ELSE last_reminder_on END
          WHERE business_id = $1 AND user_id = $2`,
        [actor.businessId, actor.userId, summaryDue, week.from, checkedThrough],
      ));
    } catch {
      // One member's trouble shouldn't stop the rest.
    }
  }
  return run;
}
