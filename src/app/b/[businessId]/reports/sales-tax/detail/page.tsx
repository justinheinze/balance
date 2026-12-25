import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { salesTaxEntries } from "@/core/reports/sales-tax";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

const KINDS = { payment: "Payment", refund: "Refund", expense: "Expense" };
const KEY = /^(sales|nontaxable|unrecorded|other|paid|taxable|collected|store|(taxable|collected):[0-9a-f-]{36}|(taxable|collected):none|place:[A-Z]{2}(-[A-Z0-9]{1,3})?:(sales|taxable|collected))$/;

// The entries behind one number on the sales tax report.
export default async function SalesTaxDetail({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<ReportSearch & { key?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  if (!q.key || !KEY.test(q.key)) notFound();
  const { m, ctx, period, range } = await reportPage(businessId, q);
  const r = await keptRead(m, "/reports/sales-tax/detail#1", [await params, await searchParams], (db) => salesTaxEntries(db, businessId, range, q.key!));
  const money = (v: number) => formatMoney(v, r.currency);
  const total = r.entries.reduce((t, e) => t + e.amountMinor, 0);
  const day = (d: string) => DateTime.fromISO(d).toFormat(period.kind === "month" ? "LLL d" : "LLL d, yyyy");

  return (
    <>
      <BackLink href={`/b/${businessId}/reports/sales-tax?${period.query}`}>Sales tax</BackLink>
      <PageHeader title={r.title} description={period.label} />
      <PeriodNav period={period} ctx={ctx} keep={`key=${encodeURIComponent(q.key)}`} />
      <div className="card">
        <div className="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Entry</th><th>Type</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {r.entries.length === 0 && <tr><td colSpan={4} className="hint">Nothing here for {period.label}.</td></tr>}
            {r.entries.map((e, i) => (
              <tr key={i}>
                <td className="nowrap">{day(e.date)}</td>
                <td>{e.source.type === "expense" ? <Link href={`/b/${businessId}/expenses/${e.source.id}`}>{e.description}</Link>
                  : e.source.type === "payment" ? <Link href={`/b/${businessId}/payments/${e.source.id}`}>{e.description}</Link> : e.description}</td>
                <td>{KINDS[e.source.type]}</td>
                <td className="num">{money(e.amountMinor)}</td>
              </tr>
            ))}
            {r.entries.length > 0 && <tr className="sum"><td colSpan={3}>Total</td><td className="num">{money(total)}</td></tr>}
          </tbody>
        </table>
        </div>
      </div>
    </>
  );
}
