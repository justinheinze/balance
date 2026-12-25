import { IntentLink as Link } from "@/components/IntentLink";
import { revalidatePath } from "next/cache";
import { formatMoney, minorDigits, parseAmount } from "@/core/money";
import { payoutReconciliation, setReportedCardTotal, type PayoutSourceRow } from "@/core/reports/payouts";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

// Card payments, refunds and fees against the deposits that arrived, per
// source. For a calendar year, also against the gross the source reported.
export default async function Payouts({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<ReportSearch & { saved?: string; error?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx, period, range } = await reportPage(businessId, q);
  const r = await keptRead(m, "/reports/payouts#1", [await params, await searchParams], (db) => payoutReconciliation(db, businessId, range));
  const money = (v: number) => formatMoney(v, r.currency);
  const less = (v: number) => (v === 0 ? money(0) : money(-v));
  const editable = can(m.role, "enterReportedTotals");
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const year = r.calendarYear;
  const yearQuery = `period=${Number(period.from.slice(0, 4))}`;

  async function saveReported(form: FormData) {
    "use server";
    const mm = await requireMembership(businessId);
    if (!can(mm.role, "enterReportedTotals")) return;
    const y = Number(form.get("year"));
    const conn = String(form.get("connectionId") ?? "");
    let gross: number;
    try {
      gross = parseAmount(String(form.get("gross") ?? ""), ctx.currency);
    } catch {
      return;
    }
    await ledger.tx(mm.actor, (db) => setReportedCardTotal(db, businessId, { calendarYear: y, connectionId: conn || null, grossMinor: gross }));
    revalidatePath(`/b/${businessId}/reports/payouts`);
  }

  // A store or marketplace sells for the business: its "card payments" are every sale it made.
  const sells = (s: PayoutSourceRow) => s.soldForYou || s.marketplace;
  const source = (s: PayoutSourceRow) => (
    <section className="card" key={s.connectionId ?? "by-hand"}>
      <h2>{s.name}</h2>
      <table>
        <tbody>
          <tr><td>{s.marketplace ? "Sales, with shipping and the sales tax buyers paid" : s.soldForYou ? "Sales, before what the store kept" : "Card payments"} <span className="hint">{plural(s.cardPaymentCount, "payment", "payments")}</span></td><td className="num">{money(s.cardPaymentsMinor)}</td></tr>
          <tr><td>{sells(s) ? "Less refunds" : "Less card refunds"}</td><td className="num">{less(s.cardRefundsMinor)}</td></tr>
          <tr><td>{s.marketplace ? "Less fees, labels and the sales tax it paid" : s.soldForYou ? "Less commission and tax the store kept" : "Less processing fees"}</td><td className="num">{less(s.feesMinor)}</td></tr>
          <tr className="sum"><td>Expected in deposits</td><td className="num">{money(s.expectedNetMinor)}</td></tr>
          {s.tracksDeposits && <><tr>
            <td>
              Deposits that arrived <span className="hint">{plural(s.depositCount, "deposit", "deposits")}, {s.depositsAtBankCount} found at the bank</span>
            </td>
            <td className="num">{money(s.depositsMinor)}</td>
          </tr>
          <tr className="sum net">
            <td>Difference {s.differenceMinor === 0 ? <span className="badge ok">Ties out</span> : <span className="badge warn">Off by {money(Math.abs(s.differenceMinor))}</span>}</td>
            <td className="num">{money(s.differenceMinor)}</td>
          </tr></>}
        </tbody>
      </table>
      {!s.tracksDeposits && (
        <p className="hint">These were entered by hand, so there are no deposit records to compare. Their deposits show up as money in on your bank lines.</p>
      )}
      {year !== null && s.reported && (
        <>
          <h3>Compared with the {year} 1099-K</h3>
          <table>
            <tbody>
              <tr><td>{sells(s) ? "Sales" : "Card payments"} in the books for {year}</td><td className="num">{money(s.cardPaymentsMinor)}</td></tr>
              {s.marketplace && s.marketplaceTaxMinor > 0 && (
                <tr><td>Of that, sales tax the marketplace collected</td><td className="num">{money(s.marketplaceTaxMinor)}</td></tr>
              )}
              <tr><td>Gross reported on the form</td><td className="num">{s.reported.grossMinor === null ? <span className="badge">Not entered</span> : money(s.reported.grossMinor)}</td></tr>
              {s.reported.differenceMinor !== null && (s.reported.differenceWithoutTaxMinor === undefined || s.marketplaceTaxMinor === 0) && (
                <tr className="sum">
                  <td>Difference {s.reported.differenceMinor === 0 ? <span className="badge ok">Matches</span> : <span className="badge warn">Off by {money(Math.abs(s.reported.differenceMinor))}</span>}</td>
                  <td className="num">{money(s.reported.differenceMinor)}</td>
                </tr>
              )}
              {s.reported.differenceMinor !== null && s.reported.differenceWithoutTaxMinor !== undefined && s.reported.differenceWithoutTaxMinor !== null && s.marketplaceTaxMinor > 0 && (
                <>
                  <tr className="sum">
                    <td>Difference, counting the sales tax {s.reported.differenceMinor === 0 ? <span className="badge ok">Matches</span> : null}</td>
                    <td className="num">{money(s.reported.differenceMinor)}</td>
                  </tr>
                  <tr className="sum">
                    <td>Difference, leaving the sales tax out {s.reported.differenceWithoutTaxMinor === 0 ? <span className="badge ok">Matches</span> : null}</td>
                    <td className="num">{money(s.reported.differenceWithoutTaxMinor)}</td>
                  </tr>
                </>
              )}
            </tbody>
          </table>
          {s.marketplace && (
            <p className="hint">
              A marketplace reports what buyers paid before its fees and any refunds, sales of your own things included. Some count the sales tax
              they collected and some don&apos;t, so both differences are shown: one of them should be close to zero. What&apos;s left is usually
              a sale near New Year that the marketplace dated in the other year. Royalties aren&apos;t on a 1099-K; they come on a 1099-MISC, if at all.
            </p>
          )}
          {s.soldForYou && (
            <p className="hint">
              A store or reseller reports the full amount customers paid, before its commission and the tax it kept. Not every store sends a 1099-K;
              if this one didn&apos;t, leave it blank and ask your preparer how to report these sales.
            </p>
          )}
          {editable && (
            <form action={saveReported} className="reported-form no-print">
              <input type="hidden" name="year" value={year} />
              <input type="hidden" name="connectionId" value={s.connectionId ?? ""} />
              <label htmlFor={`gross-${s.connectionId ?? "hand"}`}>Gross amount on the {year} form</label>
              <div className="field-row">
                <input id={`gross-${s.connectionId ?? "hand"}`} name="gross" className="num short" inputMode="decimal" required placeholder="0.00"
                  defaultValue={s.reported.grossMinor === null ? "" : (s.reported.grossMinor / 10 ** minorDigits(r.currency)).toFixed(minorDigits(r.currency))} />
                <button type="submit">{s.reported.grossMinor === null ? "Save" : "Update"}</button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader
        title="Payout reconciliation"
        description="For each source: card payments, less refunds and fees, against the deposits that arrived. Deposits lag payments by a few days, so a small difference at the edge of a period is normal."
      />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {year === null && (
        <p className="hint no-print">
          To compare with the 1099-K, <Link href={`?${yearQuery}`}>view a calendar year</Link>.
          {ctx.fiscalYearStartMonth !== 1 && " The form covers January to December, so use Custom dates for a fiscal year that starts in another month."}
        </p>
      )}
      {r.sources.length === 0 ? (
        <section className="card"><p className="empty">No card payments or deposits in {period.label}.</p></section>
      ) : (
        r.sources.map(source)
      )}
      {r.sources.filter((x) => x.tracksDeposits).length > 1 && (
        <section className="card">
          <h2>All sources</h2>
          <table>
            <tbody>
              <tr><td>Expected in deposits</td><td className="num">{money(r.totals.expectedNetMinor)}</td></tr>
              <tr><td>Deposits that arrived</td><td className="num">{money(r.totals.depositsMinor)}</td></tr>
              <tr className="sum net"><td>Difference</td><td className="num">{money(r.totals.differenceMinor)}</td></tr>
            </tbody>
          </table>
        </section>
      )}
      <p className="hint no-print"><Link href={`/b/${businessId}/deposits`}>See each deposit</Link> to find which one is off.</p>
    </>
  );
}
