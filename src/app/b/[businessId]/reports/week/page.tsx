import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { formatMoney } from "@/core/money";
import { periodContext } from "@/core/reports/period";
import { can } from "@/core/roles";
import { periodsJustEnded, summaryLines } from "@/core/summary";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { reminderSettings, weekFor } from "@/lib/summary";
import { BackLink, PageHeader, Stat } from "@/components/ui";

// Last week at a glance: the same summary the Monday email carries, plus any
// period that ended in the last two weeks.
export default async function Week({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const base = `/b/${businessId}`;
  const { summary: s, waiting } = await keptCall(m, "weekFor", [], () => weekFor(m.actor, m.role));
  const reminders = await keptRead(m, "/reports/week#1", [await params], async (db) => {
    const ctx = await periodContext(db, businessId);
    const today = DateTime.now().setZone(ctx.timeZone);
    return periodsJustEnded(today.minus({ days: 15 }).toISODate(), today.toISODate()!, ctx, await reminderSettings(db, businessId));
  });
  const l = summaryLines(s);
  const money = (v: number) => formatMoney(v, s.currency);
  const lastDay = DateTime.fromISO(s.week.to).minus({ days: 1 }).toISODate();
  const weekQuery = `from=${s.week.from}&to=${lastDay}`;
  return (
    <>
      <BackLink href={`${base}/reports`}>Reports</BackLink>
      <PageHeader title="Last week" description={s.week.label} />
      <section className="kept" aria-label="Bottom line">
        <p className="today-label">{s.quiet ? "Nothing came in or went out" : s.totals.netMinor >= 0 ? "You kept" : "You spent more than came in by"}</p>
        <Stat amount={Math.abs(s.totals.netMinor)} currency={s.currency} />
        {!s.quiet && s.totals.netMinor >= 0 && <p className="today-sub">{l.kept.replace(/^[^,]+, /, "").replace(/^./, (c) => c.toUpperCase())}</p>}
        <div className="tiles">
          <div><span>Came in</span><strong className="num">{money(s.totals.incomeMinor)}</strong></div>
          <div><span>Went out</span><strong className="num">{money(s.totals.expensesMinor)}</strong></div>
        </div>
      </section>
      <p>{l.month}</p>
      <p className="no-print"><Link href={`${base}/reports/pnl?${weekQuery}&compare=prev`}>See the week line by line, beside the week before</Link></p>
      {s.topExpenses.length > 0 && (
        <section className="card">
          <h2>Biggest costs of the week</h2>
          <table><tbody>
            {s.topExpenses.map((r) => <tr key={r.name}><td>{r.name}</td><td className="num">{money(r.amountMinor)}</td></tr>)}
          </tbody></table>
        </section>
      )}
      {(Boolean(waiting) || reminders.length > 0) && (
        <section className="card">
          <h2>Worth a look</h2>
          <ul className="plain-list">
            {Boolean(waiting) && <li><Link href={`${base}/inbox`}>{waiting} {waiting === 1 ? "thing" : "things"} waiting in your Inbox</Link></li>}
            {reminders.map((r) => (
              <li key={r.key}><Link href={`${base}/${r.path}`}>{r.title}</Link><span className="hint block">{r.body}</span></li>
            ))}
          </ul>
        </section>
      )}
      <p className="hint no-print">Want this every Monday? <Link href={`${base}/settings/notifications#summaries`}>Turn on the weekly summary</Link>.</p>
    </>
  );
}
