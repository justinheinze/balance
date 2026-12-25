import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { formatBps } from "@/core/onboarding";
import { currentEstimateYear, estimateWorksheet, type EstimatePeriods } from "@/core/reports/estimates";
import { periodContext } from "@/core/reports/period";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, MonthNav, PageHeader } from "@/components/ui";

// Quarterly estimate worksheet: profit by estimate period and year to date,
// the owner's set-aside figure, and estimated payments recorded. It is not a
// tax calculation; how much is owed and when is for the preparer.
export default async function Estimates({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ year?: string }> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const w = await keptRead(m, "/reports/estimates#1", [await params, await searchParams], async (db) => {
    const ctx = await periodContext(db, businessId);
    const kind: EstimatePeriods = (await db.query("SELECT estimate_periods FROM business_tax_settings WHERE business_id = $1", [businessId])).rows[0].estimate_periods;
    const year = /^\d{4}$/.test(q.year ?? "") ? Number(q.year) : currentEstimateYear(kind, ctx);
    return estimateWorksheet(db, businessId, year);
  });
  const money = (v: number) => formatMoney(v, w.currency);
  const pnl = (query: string) => `/b/${businessId}/reports/pnl?${query}`;
  const paidLink = (query: string) => w.paymentsCategory ? `/b/${businessId}/reports/pnl/detail?${query}&section=notOnPnl&row=${w.paymentsCategory.id}` : null;
  const shown = w.rows.filter((r) => r.when !== "future");
  const latest = shown.at(-1);
  const rate = w.rateBps === null ? null : formatBps(w.rateBps);
  const editable = can(m.role, "editTaxSettings");
  const recordHref = w.paymentsCategory && can(m.role, "recordExpense")
    ? `/b/${businessId}/expenses/new?for=estimated-tax&category=${w.paymentsCategory.id}`
    : null;
  const cols = w.rateBps === null ? 4 : 5;

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader
        title="Estimate worksheet"
        description={<span className="no-print">Profit so far this year and what you&apos;ve paid in estimated taxes. It isn&apos;t a tax calculation: what&apos;s owed, and when, is for your preparer.</span>}
        actions={recordHref ? <Link className="button" href={recordHref}>Record an estimated payment</Link> : undefined}
      />
      <h2 className="print-only">{w.yearLabel}</h2>
      <MonthNav noun="year" prevHref={`?year=${w.year - 1}`} prevLabel={String(w.year - 1)} current={w.yearLabel} nextHref={`?year=${w.year + 1}`} nextLabel={String(w.year + 1)} />
      {w.rateBps === null && (
        <p className="notice">
          No set-aside rate yet, so this shows profit only. {editable ? <><Link href={`/b/${businessId}/settings/tax#estimates`}>Set one</Link> once your preparer suggests it.</> : "An owner can set one on Tax settings."}
        </p>
      )}
      {w.askPreparer.periods && (
        <p className="notice">Which periods your estimates cover is still a question for your preparer. These are {w.periods === "uneven" ? "Jan–Mar, Apr–May, Jun–Aug and Sep–Dec" : "quarters of your fiscal year"} for now.</p>
      )}

      {latest && (
        <section className="card">
          <h2>Through {latest.label}{latest.when === "current" ? ", so far" : ""}</h2>
          <table>
            <tbody>
              <tr><td>Net profit, year to date</td><td className="num"><Link href={pnl(latest.ytdQuery)}>{money(latest.ytdNetMinor)}</Link></td></tr>
              {latest.setAsideToDateMinor !== null && (
                <tr><td>Set aside at {rate} of profit</td><td className="num">{money(latest.setAsideToDateMinor)}</td></tr>
              )}
              <tr><td>Estimated payments recorded</td><td className="num">{paidLink(latest.ytdQuery) ? <Link href={paidLink(latest.ytdQuery)!}>{money(latest.paidToDateMinor)}</Link> : money(latest.paidToDateMinor)}</td></tr>
              {latest.setAsideToDateMinor !== null && (
                <tr className="sum net"><td>Set-aside figure less payments</td><td className="num">{money(latest.setAsideToDateMinor - latest.paidToDateMinor)}</td></tr>
              )}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <h2>By period</h2>
        <table>
          <thead>
            <tr>
              <th>Period</th>
              <th className="num">Net profit</th>
              <th className="num wide-only">Year to date</th>
              {w.rateBps !== null && <th className="num">Set aside</th>}
              <th className="num">Paid</th>
            </tr>
          </thead>
          <tbody>
            {w.rows.map((r) => (
              <tr key={r.from}>
                <td>{r.label.replace(` ${w.year}`, "")}{r.when === "current" && <span className="badge ok">Now</span>}</td>
                {r.when === "future" ? (
                  <td colSpan={cols - 1} className="hint">Not started</td>
                ) : (
                  <>
                    <td className="num"><Link href={pnl(r.query)}>{money(r.netMinor)}</Link></td>
                    <td className="num wide-only">{money(r.ytdNetMinor)}</td>
                    {r.setAsideToDateMinor !== null && <td className="num">{money(r.setAsideToDateMinor)}</td>}
                    <td className="num">{r.paidMinor !== 0 && paidLink(r.query) ? <Link href={paidLink(r.query)!}>{money(r.paidMinor)}</Link> : money(r.paidMinor)}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">
          Net profit is from the profit and loss report, on a {w.basis} basis. {rate && <>Set aside is the running total, {rate} of year-to-date profit, never below zero: the rate you chose, not a tax estimate. </>}
          Paid is expenses in {w.paymentsCategory?.name ?? "Estimated tax payments"}, by the date paid, so a payment made in January for the year before shows in January.
        </p>
      </section>
    </>
  );
}
