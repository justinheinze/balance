import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { randomUUID } from "node:crypto";
import { formatMoney } from "@/core/money";
import { payArrangements, practitionerSummary } from "@/core/practitioners";
import { headingTerms, loadTerms } from "@/core/business-types";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { PageHeader, PeriodNav } from "@/components/ui";
import { addPractitioner } from "./actions";
import { atOnce } from "@/core/ahead";

// The onboarding answer suggests how a new practitioner is paid.
const SUGGESTED: Record<string, string> = { employees: "employee", contractors: "contractor", room_renters: "room_renter" };

// Everyone who does treatments: how they're paid, W-9 on file, and for the
// period, the services they did and the tips still owed to them.
export default async function Practitioners({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<ReportSearch & { error?: string; saved?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx, period, range } = await reportPage(businessId, q, "year");
  const { r, arrangement, terms } = await keptRead(m, "/practitioners#1", [await params, await searchParams], async (db) => {
    const [terms, r, profile] = await atOnce(db, [
      () => loadTerms(db, businessId),
      () => practitionerSummary(db, businessId, range),
      () => db.query("SELECT practitioner_arrangement FROM business_profiles WHERE business_id = $1", [businessId]),
    ]);
    return { terms, r, arrangement: profile.rows[0]?.practitioner_arrangement as string | null };
  });
  const money = (v: number) => formatMoney(v, r.currency);
  const { Person, People } = headingTerms(terms);
  const arrangements = payArrangements(terms);
  const LABEL = Object.fromEntries(arrangements.map((a) => [a.value, a.label]));
  const manage = can(m.role, "managePayees");
  const people = r.rows.filter((x) => x.id);
  const missingW9 = people.filter((x) => x.contractor && !x.w9OnFile).length;
  const unset = people.filter((x) => !x.arrangement).length;

  return (
    <>
      <PageHeader title={People} description={`How each ${terms.person} is paid, the work they did and the tips owed to them.`} />
      {q.error && <p className="error" role="alert">{q.error}</p>}
      {q.saved && <p className="notice ok" role="status">{q.saved}</p>}
      <PeriodNav period={period} ctx={ctx} />
      {unset > 0 && (
        <p className="notice">{unset === 1 ? `One ${terms.person} doesn't` : `${unset} ${terms.people} don't`} say how they&apos;re paid yet. Open them to set it.</p>
      )}
      {missingW9 > 0 && (
        <p className="notice">{missingW9 === 1 ? "One contractor has" : `${missingW9} contractors have`} no W-9 on file. Ask for one before you pay them.</p>
      )}
      <section className="card">
        <h2>{People}</h2>
        <div className="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>How they&apos;re paid</th><th className="num">Services</th><th className="num">Tips owed</th></tr></thead>
          <tbody>
            {r.rows.length === 0 && <tr><td colSpan={4} className="hint">No {terms.people} yet.</td></tr>}
            {r.rows.map((x) => (
              <tr key={x.id ?? "none"}>
                <td>{x.id ? <Link href={`/b/${businessId}/practitioners/${x.id}?${period.query}`}>{x.name}</Link> : <span className="hint">{x.name}</span>}</td>
                <td>
                  {x.id && (x.arrangement ? LABEL[x.arrangement] : <span className="badge warn">Not set</span>)}
                  {x.contractor && <span className={x.w9OnFile ? "badge ok" : "badge warn"}>{x.w9OnFile ? "W-9 on file" : "No W-9"}</span>}
                </td>
                <td className="num">{money(x.servicesMinor)}</td>
                <td className="num">{money(x.tipsOwedMinor)}</td>
              </tr>
            ))}
            {r.rows.length > 0 && (
              <tr className="sum"><td colSpan={2}>Total</td><td className="num">{money(r.totals.servicesMinor)}</td><td className="num">{money(r.totals.tipsOwedMinor)}</td></tr>
            )}
          </tbody>
        </table>
        </div>
        <p className="hint">Tips owed are as of the end of {period.label}. Services count by payment date, less refunds.</p>
      </section>

      {manage && (
        <section className="card no-print">
          <h2>Add a {terms.person}</h2>
          <form action={addPractitioner.bind(null, businessId)}>
            <input type="hidden" name="entryId" value={randomUUID()} />
            <div className="field-row">
              <div>
                <label htmlFor="pr-name">Name</label>
                <input id="pr-name" name="name" maxLength={120} required autoComplete="off" />
              </div>
              <div>
                <label htmlFor="pr-how">How they&apos;re paid</label>
                <select id="pr-how" name="arrangement" defaultValue={SUGGESTED[arrangement ?? ""] ?? ""}>
                  <option value="">Not sure yet</option>
                  {arrangements.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
                </select>
              </div>
            </div>
            <p className="hint">Name only. two pans never stores Social Security or tax ID numbers.</p>
            <div className="submit-bar"><button className="primary" type="submit">Add {terms.person}</button></div>
          </form>
        </section>
      )}
    </>
  );
}
