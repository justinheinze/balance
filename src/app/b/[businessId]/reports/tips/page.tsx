import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { formatMoney } from "@/core/money";
import { practitionerSummary } from "@/core/practitioners";
import { headingTerms, loadTerms } from "@/core/business-types";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

// Tips by practitioner: collected on payments, paid out, and still owed.
export default async function Tips({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx, period, range } = await reportPage(businessId, q);
  const { r, terms } = await keptRead(m, "/reports/tips#1", [await params, await searchParams], async (db) => ({ r: await practitionerSummary(db, businessId, range), terms: await loadTerms(db, businessId) }));
  const { Person } = headingTerms(terms);
  const money = (v: number) => formatMoney(v, r.currency);
  const rows = r.rows.filter((x) => x.tipsCollectedMinor || x.tipsPaidMinor || x.tipsOwedMinor);

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader title={`Tips by ${terms.person}`} description={<span className="no-print">Tips collected on payments, what was paid out, and what each {terms.person} is still owed.</span>} />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {r.rows.some((x) => !x.id && x.tipsOwedMinor !== 0) && (
        <p className="notice">Some tips don&apos;t name a {terms.person}. Open the payment and pick who did the service so they can be paid out.</p>
      )}
      <section className="card">
        <h2>Tips</h2>
        <div className="table-wrap">
        <table>
          <thead><tr><th>{Person}</th><th className="num">Collected</th><th className="num">Paid out</th><th className="num">Owed at end</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={4} className="hint">No tips in {period.label}.</td></tr>}
            {rows.map((x) => (
              <tr key={x.id ?? "none"}>
                <td>{x.id ? <Link href={`/b/${businessId}/practitioners/${x.id}?${period.query}`}>{x.name}</Link> : <span className="hint">{x.name}</span>}</td>
                <td className="num">{money(x.tipsCollectedMinor)}</td>
                <td className="num">{money(x.tipsPaidMinor)}</td>
                <td className="num">{money(x.tipsOwedMinor)}</td>
              </tr>
            ))}
            {rows.length > 0 && (
              <tr className="sum net"><td>Total</td><td className="num">{money(r.totals.tipsCollectedMinor)}</td><td className="num">{money(r.totals.tipsPaidMinor)}</td><td className="num">{money(r.totals.tipsOwedMinor)}</td></tr>
            )}
          </tbody>
        </table>
        </div>
        <p className="hint">
          Collected counts tip lines by payment date, less refunds. Paid out is expenses in Tips owed to {terms.people} that name them.
          Whether tips are business income is a setting on Tax settings, for you and your preparer.
        </p>
      </section>
    </>
  );
}
