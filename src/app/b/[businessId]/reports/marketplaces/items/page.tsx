import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { formatMoney } from "@/core/money";
import { itemProfit } from "@/core/reports/marketplaces";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

// Each item sold in the period: its share of the sale and of the fees, what
// it cost, and what was left.
export default async function ItemProfitReport({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch> }) {
  const { businessId } = await params;
  const { m, ctx, period, range } = await reportPage(businessId, await searchParams);
  const r = await keptRead(m, "/reports/marketplaces/items#1", [await params, await searchParams], (db) => itemProfit(db, businessId, range));
  const money = (v: number) => formatMoney(v, r.currency);
  const day = (d: string) => DateTime.fromISO(d).toFormat("LLL d, yyyy");
  const bundles = r.items.some((i) => i.bundle);

  return (
    <>
      <BackLink href={`/b/${businessId}/reports/marketplaces?${period.query}`}>Profit by marketplace</BackLink>
      <PageHeader
        title="Profit by item"
        description="Each item sold: what it brought in after refunds, its share of the fees and labels, what it cost you, and what was left. Sales tax is never in it."
      />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {r.salesWithoutItems > 0 && (
        <p className="notice">
          {r.salesWithoutItems === 1 ? "1 marketplace sale" : `${r.salesWithoutItems} marketplace sales`} in {period.label} {r.salesWithoutItems === 1 ? "has" : "have"} no item linked, so {r.salesWithoutItems === 1 ? "it isn't" : "they aren't"} here.{" "}
          <Link href={`/b/${businessId}/items`}>Link them on Items</Link>.
        </p>
      )}
      <section className="card">
        {r.items.length === 0 ? (
          <p className="empty">No items sold in {period.label}.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Sold</th><th>Item</th><th>Where</th><th className="num">Sale</th><th className="num">Fees</th><th className="num">Cost</th><th className="num">Profit</th></tr>
              </thead>
              <tbody>
                {r.items.map((i) => (
                  <tr key={i.itemId}>
                    <td className="nowrap">{day(i.soldOn)}</td>
                    <td>
                      <Link href={`/b/${businessId}/items/${i.itemId}`}>{i.name}</Link>
                      {i.sku && <span className="hint"> · {i.sku}</span>}
                      {i.bundle && <span className="hint"> · in a bundle</span>}
                    </td>
                    <td>{i.marketplace ?? <span className="hint">Sold directly</span>}</td>
                    <td className="num"><Link href={`/b/${businessId}/payments/${i.paymentId}`}>{money(i.saleMinor)}</Link></td>
                    <td className="num">{money(i.feesMinor)}</td>
                    <td className="num">{money(i.costMinor)}</td>
                    <td className="num">{money(i.profitMinor)}</td>
                  </tr>
                ))}
                <tr className="sum net">
                  <td colSpan={3}>{r.items.length === 1 ? "1 item" : `${r.items.length} items`}</td>
                  <td className="num">{money(r.totals.saleMinor)}</td>
                  <td className="num">{money(r.totals.feesMinor)}</td>
                  <td className="num">{money(r.totals.costMinor)}</td>
                  <td className="num">{money(r.totals.profitMinor)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {bundles && <p className="hint">A bundle&apos;s sale and fees are split evenly between the items in it. Each item keeps its own cost.</p>}
      </section>
    </>
  );
}
