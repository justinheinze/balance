import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { formatMoney, minorDigits } from "@/core/money";
import { headingTerms, loadTerms } from "@/core/business-types";
import { payArrangements, payee, payeeExpenses, practitionerSummary } from "@/core/practitioners";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";
import { classify, payOutTips } from "../actions";

const UUID = /^[0-9a-f-]{36}$/;

// One practitioner (or a vendor paid as a contractor): how they're paid,
// W-9 on file, their totals for the period, and what was paid to them.
export default async function PractitionerDetail({ params, searchParams }: {
  params: Promise<{ businessId: string; partyId: string }>;
  searchParams: Promise<ReportSearch & { error?: string; saved?: string }>;
}) {
  const { businessId, partyId } = await params;
  if (!UUID.test(partyId)) notFound();
  const q = await searchParams;
  const { m, ctx, period, range } = await reportPage(businessId, q, "year");
  const data = await keptRead(m, "/practitioners/[partyId]#1", [await params, await searchParams], async (db) => {
    const p = await payee(db, businessId, partyId);
    if (!p) return null;
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string;
    const accounts = (await db.query(
      "SELECT id, nickname, last_four FROM accounts WHERE business_id = $1 AND archived_at IS NULL ORDER BY nickname", [businessId],
    )).rows.map((a) => ({ id: a.id as string, label: a.last_four ? `${a.nickname} ••${a.last_four}` : (a.nickname as string) }));
    const summary = await practitionerSummary(db, businessId, range);
    return {
      terms: await loadTerms(db, businessId),
      p, accounts, currency: summary.currency, row: summary.rows.find((x) => x.id === partyId) ?? null,
      expenses: await payeeExpenses(db, businessId, partyId, range), today: DateTime.now().setZone(tz).toISODate()!,
    };
  });
  if (!data) notFound();
  const { p, row, expenses, accounts, today, terms } = data;
  const { Person, People } = headingTerms(terms);
  const money = (v: number) => formatMoney(v, data.currency);
  const manage = can(m.role, "managePayees");
  const practitioner = p.type === "practitioner";
  const contractCategory = await keptRead(m, "/practitioners/[partyId]#2", [await params, await searchParams], async (db) =>
    (await db.query("SELECT id FROM categories WHERE business_id = $1 AND template_key = 'exp_contractors'", [businessId])).rows[0]?.id as string | undefined);
  const contractorLink = `/b/${businessId}/expenses/new?vendor=${p.id}${contractCategory ? `&category=${contractCategory}` : ""}&memo=${encodeURIComponent(`${p.name}, ${period.label}`)}`;

  return (
    <>
      <BackLink href={`/b/${businessId}/practitioners?${period.query}`}>{People}</BackLink>
      <PageHeader title={p.name} description={practitioner ? Person : "Vendor"} />
      {q.error && <p className="error" role="alert">{q.error}</p>}
      {q.saved && <p className="notice ok" role="status">{q.saved}</p>}

      <section className="card">
        <h2>How they&apos;re paid</h2>
        <form action={classify.bind(null, businessId, p.id)}>
          <fieldset disabled={!manage}>
            {practitioner && (
              <>
                <legend>Arrangement</legend>
                <div className="options">
                  {payArrangements(terms).map((a) => (
                    <label className="choice" key={a.value}>
                      <input type="radio" name="arrangement" value={a.value} defaultChecked={p.arrangement === a.value} /> {a.label}
                      <span className="hint block">{a.hint}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
            <div className="options">
              <label className="choice">
                <input type="checkbox" name="contractor" defaultChecked={p.contractor} /> Paid as an independent contractor
                <span className="hint block">Lists them on the Contractor payments report for your preparer.</span>
              </label>
              <label className="choice">
                <input type="checkbox" name="w9" defaultChecked={p.w9OnFile} /> W-9 on file
                <span className="hint block">Keep the form itself somewhere safe. two pans only records that you have it, never the tax ID number.</span>
              </label>
            </div>
          </fieldset>
          {manage ? <div className="submit-bar"><button className="primary" type="submit">Save</button></div> : <p className="hint">Only an owner or bookkeeper can change these.</p>}
        </form>
        <p className="hint">Whether someone is an employee or a contractor, and who needs a 1099-NEC, are questions for your preparer.</p>
      </section>

      <PeriodNav period={period} ctx={ctx} />
      <section className="card">
        <h2>{period.label}</h2>
        <table>
          <tbody>
            {practitioner && <tr><td>Services they performed</td><td className="num">{money(row?.servicesMinor ?? 0)}</td></tr>}
            <tr><td>Paid to them for their work</td><td className="num">{money(row?.paidMinor ?? expenses.filter((e) => !e.tips).reduce((t, e) => t + e.amountMinor, 0))}</td></tr>
            {practitioner && (row?.roomRentMinor ?? 0) !== 0 && <tr><td>{terms.rentLabel} they paid you</td><td className="num">{money(row!.roomRentMinor)}</td></tr>}
            {practitioner && <tr><td>Tips collected for them</td><td className="num">{money(row?.tipsCollectedMinor ?? 0)}</td></tr>}
            {practitioner && <tr><td>Tips paid out to them</td><td className="num">{money(row?.tipsPaidMinor ?? 0)}</td></tr>}
            {practitioner && <tr className="sum"><td>Tips still owed, end of {period.label}</td><td className="num">{money(row?.tipsOwedMinor ?? 0)}</td></tr>}
          </tbody>
        </table>
        {manage && (
          <div className="add-row no-print">
            <Link className="button" href={contractorLink}>Record a payment to them</Link>
            {practitioner && p.arrangement === "room_renter" && can(m.role, "recordPayment") && <Link className="button" href={`/b/${businessId}/payments/new`}>Record {terms.rentLabel.toLowerCase()}</Link>}
          </div>
        )}
      </section>

      {manage && practitioner && (
        <section className="card no-print">
          <h2>Pay out tips</h2>
          <form action={payOutTips.bind(null, businessId, p.id)}>
            <input type="hidden" name="entryId" value={randomUUID()} />
            <div className="field-row">
              <div>
                <label htmlFor="tip-amt">Amount</label>
                <input id="tip-amt" name="amount" className="num" inputMode="decimal" required placeholder="0.00"
                  defaultValue={row && row.tipsOwedMinor > 0 ? (row.tipsOwedMinor / 10 ** minorDigits(data.currency)).toFixed(minorDigits(data.currency)) : ""} />
              </div>
              <div>
                <label htmlFor="tip-date">Date</label>
                <input id="tip-date" name="date" type="date" defaultValue={today} max={today} required />
              </div>
              {accounts.length > 0 && (
                <div>
                  <label htmlFor="tip-acct">Paid from</label>
                  <select id="tip-acct" name="accountId" defaultValue="">
                    <option value="">Cash or not recorded</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  </select>
                </div>
              )}
            </div>
            <p className="hint">Saved as an expense in Tips owed to {terms.people}, so it lowers what&apos;s owed and stays off the P&amp;L. Tips paid through payroll go through your payroll provider instead.</p>
            <div className="submit-bar"><button className="primary" type="submit">Record tip payout</button></div>
          </form>
        </section>
      )}

      <section className="card">
        <h2>Paid to them in {period.label}</h2>
        <table>
          <thead><tr><th>Date</th><th>Memo</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {expenses.length === 0 && <tr><td colSpan={3} className="hint">Nothing paid to them in {period.label}.</td></tr>}
            {expenses.map((e) => (
              <tr key={e.id}>
                <td className="nowrap"><Link href={`/b/${businessId}/expenses/${e.id}`}>{DateTime.fromISO(e.date).toFormat("LLL d, yyyy")}</Link></td>
                <td>{e.memo ?? "—"}{e.tips && <span className="badge">Tips</span>}</td>
                <td className="num">{money(e.amountMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
