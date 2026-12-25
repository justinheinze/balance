import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { formatMoney } from "@/core/money";
import { adjacent, currentPeriod, lastDay } from "@/core/reports/period";
import { NO_RATE, placeName, salesTaxReport, type RateRow } from "@/core/reports/sales-tax";
import { formatRate } from "@/core/sales-tax";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

type Filing = "monthly" | "quarterly" | "yearly";
const KIND: Record<Filing, "month" | "quarter" | "year"> = { monthly: "month", quarterly: "quarter", yearly: "year" };

// Sales tax for a filing period: taxable sales by rate against the tax
// collected, tax paid to the state, and what's still owed. Opens on the last
// complete filing period, since that's the one being filed.
export default async function SalesTax({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch> }) {
  const { businessId } = await params;
  const q = await searchParams;
  let filing: Filing | null = null;
  const page = await reportPage(businessId, q, async (db) => {
    const t = (await db.query("SELECT sales_tax_filing_frequency FROM business_tax_settings WHERE business_id = $1", [businessId])).rows[0];
    filing = t?.sales_tax_filing_frequency ?? null;
    return filing ? KIND[filing] : "month";
  });
  const { m, ctx } = page;
  const chosen = Boolean(q.period || q.month || (q.from && q.to));
  const period = chosen ? page.period : adjacent(currentPeriod(filing ? KIND[filing as Filing] : "month", ctx), ctx).prev;
  const range = { from: period.from, to: period.to };

  const r = await keptRead(m, "/reports/sales-tax#1", [await params, await searchParams], (db) => salesTaxReport(db, businessId, range));
  const money = (v: number) => formatMoney(v, r.currency);
  const detail = (key: string) => `/b/${businessId}/reports/sales-tax/detail?${period.query}&key=${encodeURIComponent(key)}`;
  const row = (label: React.ReactNode, key: string, v: number, cls?: string) => (
    <tr className={cls}><td><Link href={detail(key)}>{label}</Link></td><td className="num">{money(v)}</td></tr>
  );
  const owner = can(m.role, "editTaxSettings");
  const end = DateTime.fromISO(lastDay(period)).toFormat("LLL d, yyyy");
  const paidLink = r.salesTaxCategoryId && can(m.role, "recordExpense")
    ? `/b/${businessId}/expenses/new?for=sales-tax&category=${r.salesTaxCategoryId}&memo=${encodeURIComponent(`Sales tax, ${period.label}`)}`
    : null;

  const rateCard = (x: RateRow) => (
    <section className="card" key={x.rateId}>
      <h2>{x.name}{x.milliPct !== null && <span className="hint"> {formatRate(x.milliPct)}</span>}{x.archived && <span className="badge">Retired</span>}</h2>
      <table>
        <tbody>
          {row("Taxable sales", x.taxableKey, x.taxableMinor)}
          {x.expectedMinor !== null && (
            <tr><td>Tax at {formatRate(x.milliPct!)} of taxable sales</td><td className="num">{money(x.expectedMinor)}</td></tr>
          )}
          {row("Tax collected", x.collectedKey, x.collectedMinor, "sum")}
          {x.differenceMinor !== null && (x.taxableMinor !== 0 || x.collectedMinor !== 0) && (
            <tr>
              <td colSpan={2}>
                {x.differenceMinor === 0
                  ? <span className="badge ok">Matches the rate</span>
                  : <span className="badge warn">{x.differenceMinor > 0 ? "Collected" : "Short"} {money(Math.abs(x.differenceMinor))} {x.differenceMinor > 0 ? "more than the rate" : "of the rate"}</span>}
                {x.differenceMinor !== 0 && <span className="hint"> Rounding on each sale can add a few cents. Open the lines above to find a larger gap.</span>}
              </td>
            </tr>
          )}
          {x.rateId === NO_RATE && <tr><td colSpan={2} className="hint">Sales or tax lines entered without a rate, or brought in from a source that doesn&apos;t record one.</td></tr>}
        </tbody>
      </table>
    </section>
  );

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader
        title="Sales tax"
        description={<span className="no-print">What was recorded on each sale, for the return you or your preparer file. Select a line to see the entries behind it.</span>}
      />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />

      {!filing && (
        <p className="notice">
          How often you file isn&apos;t set, so this opens on last month.{" "}
          {owner && <Link href={`/b/${businessId}/settings/tax#sales-tax`}>Set your filing frequency</Link>}
        </p>
      )}
      {r.rates.every((x) => x.rateId === NO_RATE) && (
        <p className="notice">
          No sales tax rates are set up, so the payment form can&apos;t fill in the tax.{" "}
          {owner && <Link href={`/b/${businessId}/settings/tax#sales-tax`}>Add a rate</Link>}
        </p>
      )}
      {r.notRecordedMinor !== 0 && (
        <p className="notice">
          {money(r.notRecordedMinor)} of sales don&apos;t say whether they were taxable: older entries, or a source that doesn&apos;t record it.{" "}
          <Link href={detail(r.keys.notRecorded)}>See them</Link>
        </p>
      )}
      {r.taxWithoutTaxableCount > 0 && (
        <p className="notice">
          {r.taxWithoutTaxableCount === 1 ? "One payment has" : `${r.taxWithoutTaxableCount} payments have`} sales tax but no line marked taxable.
          Open them from Tax collected to fix the line.
        </p>
      )}

      <section className="card">
        <h2>Sales</h2>
        <table>
          <tbody>
            {row("Services and products, after discounts and refunds", r.keys.sales, r.salesMinor, "sum")}
            {row("Taxable", r.keys.taxable, r.taxableMinor)}
            {row("Not taxable", r.keys.nonTaxable, r.nonTaxableMinor)}
            {r.notRecordedMinor !== 0 && row("Taxable not recorded", r.keys.notRecorded, r.notRecordedMinor)}
          </tbody>
        </table>
        {r.otherMinor !== 0 && (
          <p className="hint">
            <Link href={detail(r.keys.other)}>Tips, gift cards, packages and room rent</Link> of {money(r.otherMinor)} aren&apos;t counted as sales here.
            Whether any of them is taxable is a question for your preparer.
          </p>
        )}
        {r.byStoreMinor !== 0 && (
          <p className="hint">
            <Link href={detail(r.keys.byStore)}>Sales by app stores and resellers</Link> of {money(r.byStoreMinor)} aren&apos;t here either.
            The store or reseller was the seller, so it collected and paid that tax.
          </p>
        )}
      </section>

      {r.rates.map(rateCard)}

      {r.places.length > 0 && (
        <section className="card">
          <h2>By where the customer was</h2>
          <table>
            <thead><tr><th>Place</th><th className="num">Sales</th><th className="num">Taxable</th><th className="num">Tax collected</th></tr></thead>
            <tbody>
              {r.places.map((p) => (
                <tr key={p.place}>
                  <td>{placeName(p.place)}</td>
                  <td className="num"><Link href={detail(p.salesKey)}>{money(p.salesMinor)}</Link></td>
                  <td className="num">{p.taxableMinor !== 0 ? <Link href={detail(p.taxableKey)}>{money(p.taxableMinor)}</Link> : money(0)}</td>
                  <td className="num">{p.collectedMinor !== 0 ? <Link href={detail(p.collectedKey)}>{money(p.collectedMinor)}</Link> : money(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">
            Only sales whose source says where the customer was. Each state sets its own point at which a seller from elsewhere must register and
            collect; these totals are what your preparer needs to check that.
          </p>
        </section>
      )}

      <section className="card">
        <h2>Owed to the state</h2>
        <table>
          <tbody>
            {row("Tax collected in this period", r.keys.collected, r.collectedMinor)}
            {row("Paid to the state in this period", r.keys.paid, r.paidMinor)}
            <tr className="sum net"><td>Collected and not yet paid, as of {end}</td><td className="num">{money(r.owedAtEndMinor)}</td></tr>
          </tbody>
        </table>
        <p className="hint">Includes tax from earlier periods that hasn&apos;t been paid. Payments are expenses in the Sales tax collected category.</p>
        {paidLink && <p className="no-print"><Link className="button" href={paidLink}>Record a payment to the state</Link></p>}
      </section>
    </>
  );
}
