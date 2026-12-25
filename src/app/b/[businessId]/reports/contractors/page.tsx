import { keptRead } from "@/lib/session";
import { loadTerms } from "@/core/business-types";
import { IntentLink as Link } from "@/components/IntentLink";
import { formatMoney } from "@/core/money";
import { contractorPayments } from "@/core/practitioners";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

// What each contractor was paid in the period, for the 1099-NEC conversation
// with the preparer. The app doesn't decide who gets a form: thresholds and
// how card payments are treated are the preparer's call.
export default async function Contractors({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx, period, range } = await reportPage(businessId, q, "year");
  const { r, terms } = await keptRead(m, "/reports/contractors#1", [await params, await searchParams], async (db) => ({ r: await contractorPayments(db, businessId, range), terms: await loadTerms(db, businessId) }));
  const money = (v: number) => formatMoney(v, r.currency);
  const person = (id: string) => `/b/${businessId}/practitioners/${id}?${period.query}`;
  const total = (k: "paidMinor" | "paidByCardMinor" | "tipsPaidMinor") => r.contractors.reduce((t, c) => t + c[k], 0);
  const noW9 = r.contractors.filter((c) => !c.w9OnFile && c.paidMinor > 0).length;

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader title="Contractor payments" description={<span className="no-print">What each contractor was paid, for your preparer to decide who gets a 1099-NEC.</span>} />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {noW9 > 0 && <p className="notice">{noW9 === 1 ? "One contractor you paid has" : `${noW9} contractors you paid have`} no W-9 on file.</p>}
      {r.unmarked.length > 0 && (
        <p className="notice">
          {r.unmarked.length === 1 ? "One payee isn't" : `${r.unmarked.length} payees aren't`} marked as a contractor but {r.unmarked.length === 1 ? "has" : "have"} expenses in Contract {terms.people}:{" "}
          {r.unmarked.map((u, i) => <span key={u.id}>{i > 0 && ", "}<Link href={person(u.id)}>{u.name}</Link> ({money(u.paidMinor)})</span>)}.
        </p>
      )}
      <section className="card">
        <h2>Contractors</h2>
        <div className="table-wrap">
        <table>
          <thead><tr><th>Contractor</th><th className="num">Paid for work</th><th className="num">Of that, by credit card</th><th className="num">Tips paid out</th></tr></thead>
          <tbody>
            {r.contractors.length === 0 && <tr><td colSpan={4} className="hint">No one is marked as a contractor. Mark them on their {terms.person} page.</td></tr>}
            {r.contractors.map((c) => (
              <tr key={c.id}>
                <td>
                  <Link href={person(c.id)}>{c.name}</Link>
                  <span className={c.w9OnFile ? "badge ok" : "badge warn"}>{c.w9OnFile ? "W-9 on file" : "No W-9"}</span>
                  {c.type === "vendor" && <div className="hint">Vendor</div>}
                </td>
                <td className="num">{money(c.paidMinor)}</td>
                <td className="num">{money(c.paidByCardMinor)}</td>
                <td className="num">{money(c.tipsPaidMinor)}</td>
              </tr>
            ))}
            {r.contractors.length > 0 && (
              <tr className="sum"><td>Total</td><td className="num">{money(total("paidMinor"))}</td><td className="num">{money(total("paidByCardMinor"))}</td><td className="num">{money(total("tipsPaidMinor"))}</td></tr>
            )}
          </tbody>
        </table>
        </div>
        <p className="hint">
          Counts expenses that name the contractor as the payee, by expense date. &quot;By credit card&quot; is paid from an account set up as a credit card.
          Who needs a 1099-NEC, the amount that triggers one, and whether card payments and tips count are questions for your preparer.
        </p>
      </section>
    </>
  );
}
