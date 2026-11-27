import Link from "next/link";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { monthlyPnl, rowKey, type PnlRow, type PnlSection } from "@/core/reports/pnl";
import { can } from "@/core/roles";
import { TAX_QUESTIONS } from "@/core/onboarding";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { MonthNav, PageHeader } from "@/components/ui";

export default async function Pnl({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ month?: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const tz = await ledger.tx(m.actor, async (db) => (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone);
  const requested = (await searchParams).month;
  const month = requested && /^\d{4}-\d{2}$/.test(requested) ? requested : DateTime.now().setZone(tz).toFormat("yyyy-MM");
  const r = await ledger.tx(m.actor, (db) => monthlyPnl(db, businessId, month));
  const d = DateTime.fromFormat(month, "yyyy-MM");
  const money = (v: number) => formatMoney(v, r.currency);
  const showFull = r.expenses.some((e) => e.fullAmountMinor !== undefined && e.fullAmountMinor !== e.amountMinor);

  const table = (section: PnlSection, rows: PnlRow[], total?: number, label?: string, full = false) => (
    <table>
      <tbody>
        {rows.length === 0 && <tr><td className="hint">None this month.</td></tr>}
        {rows.map((row) => (
          <tr key={(row.categoryId ?? "") + row.name}>
            <td><Link href={`/b/${businessId}/reports/pnl/detail?month=${month}&section=${section}&row=${encodeURIComponent(rowKey(row))}`}>{row.name}</Link></td>
            {full && <td className="num hint">{row.fullAmountMinor !== undefined && row.fullAmountMinor !== row.amountMinor ? `of ${money(row.fullAmountMinor)}` : ""}</td>}
            <td className="num">{money(row.amountMinor)}</td>
          </tr>
        ))}
        {total !== undefined && <tr className="sum"><td colSpan={full ? 2 : 1}>{label}</td><td className="num">{money(total)}</td></tr>}
      </tbody>
    </table>
  );

  return (
    <>
      <PageHeader title="Profit and loss" description={<span className="no-print">Select any line to see the entries behind it.</span>} />
      <h2 className="print-only">{d.toFormat("LLLL yyyy")}</h2>
      <MonthNav
        prevHref={`?month=${d.minus({ months: 1 }).toFormat("yyyy-MM")}`} prevLabel={d.minus({ months: 1 }).toFormat("LLLL")}
        current={d.toFormat("LLLL yyyy")}
        nextHref={`?month=${d.plus({ months: 1 }).toFormat("yyyy-MM")}`} nextLabel={d.plus({ months: 1 }).toFormat("LLLL")}
      />
      {r.unconfirmedSettings.length > 0 && (
        <p className="notice">
          Not yet confirmed with your preparer:{" "}
          {r.unconfirmedSettings.map((k) => TAX_QUESTIONS.find((q) => q.key === k)?.question ?? k).join(" ")}{" "}
          <Link href={`/b/${businessId}/settings/tax`}>Review</Link>
        </p>
      )}
      {r.notes.map((n) => <p className="hint" key={n}>{n}</p>)}
      <section className="card"><h2>Income</h2>{table("income", r.income, r.totals.incomeMinor, "Total income")}</section>
      <section className="card"><h2>Expenses</h2>{table("expenses", r.expenses, r.totals.expensesMinor, "Total expenses", showFull)}</section>
      <section className="card">
        <table><tbody><tr className="sum net"><td>Net profit</td><td className="num">{money(r.totals.netMinor)}</td></tr></tbody></table>
      </section>
      <section className="card">
        <h2>Held, not income or expense</h2>
        <p className="hint">Tips owed, sales tax collected, gift cards, transfers and owner draws, under your current settings.</p>
        {table("notOnPnl", r.notOnPnl)}
      </section>
    </>
  );
}
