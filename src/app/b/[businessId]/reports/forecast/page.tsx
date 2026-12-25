import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { listAdapters } from "@/adapters/registry";
import { HORIZONS, loadForecast, parseHorizon } from "@/core/forecast";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader, Stat } from "@/components/ui";
import { saveBalance } from "./actions";

const short = (iso: string) => DateTime.fromISO(iso).toFormat("LLL d");

// Cash forecast: what the bank holds, the payouts on their way, the costs
// that come back on a schedule, and what is left once the money held for
// others is kept back. It never guesses future sales.
export default async function Forecast({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ days?: string; problem?: string }> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const days = parseHorizon(q.days);
  const names = Object.fromEntries(listAdapters().map((a) => [a.key, a.displayName]));
  const f = await keptRead(m, "/reports/forecast#1", [await params, await searchParams], (db) => loadForecast(db, businessId, days, undefined, names));
  const money = (v: number) => formatMoney(v, f.currency);
  const base = `/b/${businessId}`;
  const editable = can(m.role, "recordExpense");
  const ready = f.cashMinor !== null;
  const stale = ready && f.staleSince !== null && f.staleSince < DateTime.fromISO(f.today).minus({ days: 7 }).toFormat("yyyy-MM-dd");
  const lastDay = short(DateTime.fromISO(f.until).minus({ days: 1 }).toFormat("yyyy-MM-dd"));

  return (
    <>
      <BackLink href={`${base}/reports`}>Reports</BackLink>
      <PageHeader title="Cash forecast" description="What's in the bank, what's already on its way in, and the costs that come back on a schedule. Sales that haven't happened yet aren't counted, so this is the careful view." />

      {!ready ? (
        <p className="notice">Tell two pans what the bank says you have today and the forecast starts from there. {f.accounts.length === 0 && <>You&apos;ll need a checking or savings account first: <Link href={`${base}/bank`}>add one under Bank</Link>.</>}</p>
      ) : (
        <>
          <nav className="compare-nav no-print" aria-label="How far ahead">
            <span className="hint">Look ahead</span>
            <span className="period-kinds">
              {HORIZONS.map((d) => <Link key={d} href={`?days=${d}`} aria-current={d === days ? "page" : undefined}>{d} days</Link>)}
            </span>
          </nav>
          <section className="kept" aria-label="Safe to spend">
            <p className="today-label">{f.safeMinor >= 0 ? "Safe to spend" : "Short by"}</p>
            <Stat amount={Math.abs(f.safeMinor)} currency={f.currency} />
            <p className="today-sub">
              {f.safeMinor >= 0
                ? <>through {lastDay}, after expected costs{f.keepMinor > 0 ? " and money held for others" : ""}</>
                : <>by {short(f.low.on)}, unless more comes in before then</>}
            </p>
          </section>
          {stale && <p className="notice">The bank balance here is from {short(f.staleSince!)}. <a href="#balances">Type today&apos;s</a> for a forecast you can lean on.</p>}

          <section className="card">
            <h2>How that&apos;s worked out</h2>
            <table className="compare">
              <tbody>
                <tr><th scope="row">In the bank now</th><td className="num">{money(f.cashMinor!)}</td></tr>
                <tr><th scope="row">Payouts on their way</th><td className="num">{money(f.inMinor)}</td></tr>
                <tr><th scope="row">Expected costs through {lastDay}</th><td className="num">{money(-f.outMinor)}</td></tr>
                <tr className="sum"><th scope="row">Expected on {lastDay}</th><td className="num">{money(f.endMinor)}</td></tr>
                <tr><th scope="row">Lowest point{f.low.on === f.today ? ", today" : `, ${short(f.low.on)}`}</th><td className="num">{money(f.low.minor)}</td></tr>
                {f.held.map((h) => (
                  <tr key={h.key}>
                    <th scope="row">{h.label}{h.payingMinor > 0 && <span className="hint block">{money(h.heldMinor)} held, {money(Math.min(h.heldMinor, h.payingMinor))} of it already in the expected costs</span>}</th>
                    <td className="num">{money(h.keepMinor ? -h.keepMinor : 0)}</td>
                  </tr>
                ))}
                <tr className="sum"><th scope="row">{f.safeMinor >= 0 ? "Safe to spend" : "Short by"}</th><td className="num">{money(Math.abs(f.safeMinor))}</td></tr>
              </tbody>
            </table>
            {!f.hasRate && <p className="hint">Nothing is kept back for income taxes because there&apos;s no set-aside rate. {can(m.role, "editTaxSettings") ? <Link href={`${base}/settings/tax#estimates`}>Set one</Link> : "An owner can set one on Tax settings"} once your preparer suggests it.</p>}
            {f.hasRate && <p className="hint">The tax line is your own set-aside rate on this year&apos;s profit so far, less estimated payments recorded. It isn&apos;t a tax calculation: what&apos;s owed, and when, is for your preparer.</p>}
            {f.leftOut.length > 0 && <p className="hint">Left out on purpose: {f.leftOut.map((x) => `${x.vendor} (${money(x.amountMinor)})`).join(", ")}. Owner draws and moves between your own accounts are yours to decide.</p>}
          </section>

          <section className="card">
            <h2>Day by day</h2>
            {f.events.length === 0 ? <p className="empty">Nothing expected in the next {days} days.</p> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>When</th><th>What</th><th className="num wide-only">Amount</th><th className="num">Then in the bank</th></tr></thead>
                  <tbody>
                    {f.events.map((e, i) => (
                      <tr key={`${e.ref}-${e.on}-${i}`}>
                        <td className="nowrap">{short(e.on)}</td>
                        <td>{e.label}<span className="phone-only hint block">{money(e.kind === "in" ? e.amountMinor : -e.amountMinor)}</span></td>
                        <td className="num wide-only">{money(e.kind === "in" ? e.amountMinor : -e.amountMinor)}</td>
                        <td className="num">{e.afterMinor < 0 ? <strong>{money(e.afterMinor)}</strong> : money(e.afterMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="hint">Costs come from <Link href={`${base}/expenses/recurring`}>Recurring costs</Link>, at their usual amount on their usual day. A cost and a payout on the same day are shown cost first.</p>
          </section>
        </>
      )}

      {(editable || ready) && f.accounts.length > 0 && (
        <section className="card" id="balances">
          <h2>What the bank says</h2>
          <p className="hint">Read each balance off your bank&apos;s own page. Bank lines imported after that day move it along by themselves.</p>
          {q.problem && <p className="notice" role="alert">{q.problem.slice(0, 200)}</p>}
          {f.accounts.map((a) => (
            <form key={a.id} action={saveBalance.bind(null, businessId, a.id)} className="balance-row">
              <div className="grow">
                <strong>{a.nickname}</strong>
                <span className="hint block">
                  {a.balanceOn === null ? "No balance yet"
                    : <>{money(a.balanceMinor!)} on {short(a.balanceOn)}{a.movedThrough ? <>, {money(a.nowMinor!)} after bank lines through {short(a.movedThrough)}</> : null}</>}
                </span>
              </div>
              {editable && (
                <>
                  <label>Balance<input name="balance" inputMode="decimal" required placeholder="0.00" autoComplete="off" /></label>
                  <label>As of<input name="on" type="date" required defaultValue={f.today} max={f.today} /></label>
                  <button type="submit">Save</button>
                </>
              )}
            </form>
          ))}
        </section>
      )}
    </>
  );
}
