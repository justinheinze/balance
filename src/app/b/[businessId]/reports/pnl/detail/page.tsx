import Link from "next/link";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { pnlEntries, type PnlSection } from "@/core/reports/pnl";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";

const SECTIONS: Record<PnlSection, string> = { income: "Income", expenses: "Expenses", notOnPnl: "Held, not income or expense" };
const KINDS = { payment: "Payment", refund: "Refund", fee: "Fee", expense: "Expense" };

// The entries behind one line of the profit and loss.
export default async function PnlDetail({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ month?: string; section?: string; row?: string }>;
}) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const q = await searchParams;
  if (!q.month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month) || !q.row || !q.section || !(q.section in SECTIONS)) notFound();
  const section = q.section as PnlSection;
  const { entries, currency } = await ledger.tx(m.actor, async (db) => ({
    entries: await pnlEntries(db, businessId, q.month!, section, q.row!),
    currency: (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0].currency as string,
  }));
  const money = (v: number) => formatMoney(v, currency);
  const total = entries.reduce((t, e) => t + e.amountMinor, 0);
  const showFull = entries.some((e) => e.fullAmountMinor !== undefined && e.fullAmountMinor !== e.amountMinor);
  const monthLabel = DateTime.fromFormat(q.month, "yyyy-MM").toFormat("LLLL yyyy");
  const day = (d: string) => DateTime.fromISO(d).toFormat("LLL d");

  return (
    <>
      <BackLink href={`/b/${businessId}/reports/pnl?month=${q.month}`}>Profit and loss, {monthLabel}</BackLink>
      <PageHeader title={entries[0]?.name ?? "No entries"} description={`${SECTIONS[section]} · ${monthLabel}`} />
      <div className="card">
        <table>
          <thead><tr><th>Date</th><th>Entry</th><th>Type</th>{showFull && <th className="num">Full amount</th>}<th className="num">Amount</th></tr></thead>
          <tbody>
            {entries.length === 0 && <tr><td colSpan={5} className="hint">Nothing in this line for {monthLabel}.</td></tr>}
            {entries.map((e, i) => (
              <tr key={i}>
                <td className="nowrap">{day(e.date)}</td>
                <td>{e.source.type === "expense" ? <Link href={`/b/${businessId}/expenses/${e.source.id}`}>{e.description}</Link>
                  : e.source.type === "payment" ? <Link href={`/b/${businessId}/payments/${e.source.id}`}>{e.description}</Link> : e.description}</td>
                <td>{KINDS[e.source.type]}</td>
                {showFull && <td className="num hint">{e.fullAmountMinor !== undefined && e.fullAmountMinor !== e.amountMinor ? money(e.fullAmountMinor) : ""}</td>}
                <td className="num">{money(e.amountMinor)}</td>
              </tr>
            ))}
            {entries.length > 0 && <tr className="sum"><td colSpan={showFull ? 4 : 3}>Total</td><td className="num">{money(total)}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
