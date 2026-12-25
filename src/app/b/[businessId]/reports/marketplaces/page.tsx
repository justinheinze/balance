import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { formatMoney } from "@/core/money";
import { rowKey, type PnlRow } from "@/core/reports/pnl";
import { marketplacesPnl, type MarketplacePnl } from "@/core/reports/marketplaces";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

// What each marketplace brought in and kept, and what the items sold there
// cost. The columns add up to the profit and loss.
export default async function MarketplacesReport({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch> }) {
  const { businessId } = await params;
  const { m, ctx, period, range } = await reportPage(businessId, await searchParams);
  const r = await keptRead(m, "/reports/marketplaces#1", [await params, await searchParams], (db) => marketplacesPnl(db, businessId, range));
  const money = (v: number) => formatMoney(v, r.currency);

  const line = (mk: MarketplacePnl, section: "income" | "expenses", row: PnlRow) => (
    <Link href={`/b/${businessId}/reports/pnl/detail?${period.query}&section=${section}&row=${encodeURIComponent(rowKey(row))}&from_report=marketplaces&marketplace=${encodeURIComponent(mk.key)}`}>{row.name}</Link>
  );
  const card = (mk: MarketplacePnl) => (
    <section className="card" key={mk.key}>
      <h2>{mk.name}</h2>
      {mk.salesCount > 0 && <p className="hint">{mk.salesCount === 1 ? "1 sale" : `${mk.salesCount} sales`} in {period.label}</p>}
      <table>
        <tbody>
          {mk.income.map((row) => <tr key={`i${row.categoryId ?? row.name}`}><td>{line(mk, "income", row)}</td><td className="num">{money(row.amountMinor)}</td></tr>)}
          <tr className="sum"><td>Came in</td><td className="num">{money(mk.totals.incomeMinor)}</td></tr>
          {mk.expenses.map((row) => <tr key={`e${row.categoryId ?? row.name}`}><td>{line(mk, "expenses", row)}</td><td className="num">{money(row.amountMinor)}</td></tr>)}
          <tr className="sum"><td>Went out</td><td className="num">{money(mk.totals.expensesMinor)}</td></tr>
          <tr className="sum net"><td>Kept</td><td className="num">{money(mk.totals.netMinor)}</td></tr>
        </tbody>
      </table>
    </section>
  );

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader
        title="Profit by marketplace"
        description="What each marketplace brought in, what it kept in fees and labels, and what the items sold there cost you."
      />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {r.notes.map((n) => <p className="hint" key={n}>{n}</p>)}
      {r.marketplaces.map(card)}
      <section className="card">
        <table><tbody><tr className="sum net"><td>All marketplaces and the rest: net profit</td><td className="num">{money(r.totals.netMinor)}</td></tr></tbody></table>
        <p className="hint">
          The same as the <Link href={`/b/${businessId}/reports/pnl?${period.query}`}>profit and loss</Link> for {period.label}.{" "}
          <Link href={`/b/${businessId}/reports/marketplaces/items?${period.query}`}>See profit by item</Link>.
        </p>
      </section>
    </>
  );
}
