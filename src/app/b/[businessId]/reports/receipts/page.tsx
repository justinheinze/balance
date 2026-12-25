import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { formatMoney } from "@/core/money";
import { missingReceipts } from "@/core/reports/receipts";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

// Expenses in the period with no receipt, at or above the owner's threshold.
export default async function MissingReceipts({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch> }) {
  const { businessId } = await params;
  const { m, ctx, period, range } = await reportPage(businessId, await searchParams);
  const r = await keptRead(m, "/reports/receipts#1", [await params, await searchParams], (db) => missingReceipts(db, businessId, range));
  const money = (v: number) => formatMoney(v, r.currency);
  const day = (d: string) => DateTime.fromISO(d).toFormat(period.kind === "month" ? "LLL d" : "LLL d, yyyy");
  const canAttach = can(m.role, "recordExpense");

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader
        title="Missing receipts"
        description={r.thresholdMinor === null
          ? "Every expense without a receipt attached."
          : `Expenses of ${money(r.thresholdMinor)} or more without a receipt attached.`}
      />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {r.thresholdMinor === null && (
        <p className="notice">
          {r.askPreparer ? "You're asking your preparer which expenses need a receipt. " : "No receipt threshold is set. "}
          Until a threshold is set, every expense is listed.{" "}
          {can(m.role, "editTaxSettings") && <Link href={`/b/${businessId}/settings/tax`}>Set a threshold</Link>}
        </p>
      )}
      <section className="card">
        {r.items.length === 0 ? (
          <p className="empty">
            {r.consideredCount === 0 ? `No expenses in ${period.label}.` : `Every expense in ${period.label} has a receipt.`}
          </p>
        ) : (
          <table>
            <thead><tr><th>Date</th><th>Expense</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {r.items.map((i) => (
                <tr key={i.expenseId}>
                  <td className="nowrap">{day(i.date)}</td>
                  <td>
                    <Link href={`/b/${businessId}/expenses/${i.expenseId}`}>{[i.vendor ?? "No vendor", i.memo].filter(Boolean).join(", ")}</Link>
                    <div className="hint">{i.categories.join(", ")}</div>
                  </td>
                  <td className="num">{money(i.amountMinor)}</td>
                </tr>
              ))}
              <tr className="sum">
                <td colSpan={2}>{r.items.length} of {r.consideredCount} {r.consideredCount === 1 ? "expense" : "expenses"} missing a receipt</td>
                <td className="num">{money(r.totalMinor)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </section>
      {r.items.length > 0 && canAttach && <p className="hint no-print">Open an expense to attach its receipt.</p>}
    </>
  );
}
