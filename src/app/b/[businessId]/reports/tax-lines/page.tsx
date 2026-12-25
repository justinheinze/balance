import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { formatMoney } from "@/core/money";
import { taxLineSummary, type TaxLine } from "@/core/reports/tax-lines";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

// Totals by tax form line: the P&L regrouped by each category's mapping.
export default async function TaxLines({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch> }) {
  const { businessId } = await params;
  const { m, ctx, period, range } = await reportPage(businessId, await searchParams, "year");
  const r = await keptRead(m, "/reports/tax-lines#1", [await params, await searchParams], (db) => taxLineSummary(db, businessId, range));
  const money = (v: number) => formatMoney(v, r.currency);
  const detail = (section: string, rowKey: string) =>
    `/b/${businessId}/reports/pnl/detail?${period.query}&section=${section}&row=${encodeURIComponent(rowKey)}&from_report=tax-lines`;

  const lines = (section: "income" | "expenses", rows: TaxLine[], total: number, label: string) => (
    <table>
      <thead><tr><th>Tax form line</th><th className="num">Amount</th></tr></thead>
      <tbody>
        {rows.length === 0 && <tr><td colSpan={2} className="hint">None in this period.</td></tr>}
        {rows.map((l) => (
          <tr key={`${l.code}|${l.label}`}>
            <td>
              <strong>{l.label}</strong>{" "}
              {l.code === null ? <span className="badge warn">Needs a line</span> : l.placeholder ? <span className="badge warn">Placeholder</span> : null}
              <div className="hint">
                {l.categories.map((c, i) => (
                  <span key={c.rowKey}>{i > 0 && " · "}<Link href={detail(section, c.rowKey)}>{c.name}</Link> {money(c.amountMinor)}</span>
                ))}
              </div>
            </td>
            <td className="num">{money(l.amountMinor)}</td>
          </tr>
        ))}
        <tr className="sum"><td>{label}</td><td className="num">{money(total)}</td></tr>
      </tbody>
    </table>
  );

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader
        title="Tax category summary"
        description="Income and expenses grouped by the tax form line each category maps to. Select a category to see its entries."
      />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {r.mappingUnconfirmed && (
        <p className="notice">
          Some tax form lines are placeholders that haven't been confirmed with your preparer.{" "}
          {can(m.role, "editCategories") && <Link href={`/b/${businessId}/settings/categories`}>Review categories</Link>}
        </p>
      )}
      <section className="card"><h2>Income</h2>{lines("income", r.income, r.totals.incomeMinor, "Total income")}</section>
      <section className="card"><h2>Expenses</h2>{lines("expenses", r.expenses, r.totals.expensesMinor, "Total expenses")}</section>
      <section className="card">
        <table><tbody><tr className="sum net"><td>Net profit</td><td className="num">{money(r.totals.netMinor)}</td></tr></tbody></table>
      </section>
      <p className="hint">The app organizes these numbers; it doesn't decide which line anything belongs on. Your preparer does.</p>
    </>
  );
}
