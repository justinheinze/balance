import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { listPayments } from "@/core/payments";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { DayList, groupRows, MonthNav, PageHeader, Initials, Money } from "@/components/ui";

export default async function Payments({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ month?: string; voided?: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const q = await searchParams;
  const { payments, currency, month } = await keptRead(m, "/payments#1", [await params, await searchParams], async (db) => {
    const b = (await db.query("SELECT currency, time_zone FROM businesses WHERE id = $1", [businessId])).rows[0];
    const month = q.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(q.month) ? q.month : DateTime.now().setZone(b.time_zone).toFormat("yyyy-MM");
    return { payments: await listPayments(db, businessId, month), currency: b.currency as string, month };
  });
  const money = (v: number) => formatMoney(v, currency);
  const d = DateTime.fromFormat(month, "yyyy-MM");
  const total = payments.reduce((t, p) => t + p.grossMinor - p.refundedMinor, 0);
  // Phones: two-line rows under each day, with the day's total.
  const groups = groupRows(payments, (p) => p.date).map((g) => ({
    key: g.key,
    label: DateTime.fromISO(g.key).toFormat("cccc, LLL d"),
    summary: money(g.rows.reduce((t, p) => t + p.grossMinor - p.refundedMinor, 0)),
    rows: g.rows.map((p) => ({
      key: p.id,
      href: `/b/${businessId}/payments/${p.id}`,
      title: p.client ?? "Walk-in",
      sub: p.refundedMinor > 0 ? `${p.time}, ${money(p.refundedMinor)} refunded` : p.time,
      right: <Money amount={p.grossMinor} currency={currency} />,
    })),
  }));
  return (
    <>
      <PageHeader title="Payments" />
      {q.voided && <p className="notice ok" role="status">Payment voided. It no longer counts in any report.</p>}
      <MonthNav
        prevHref={`?month=${d.minus({ months: 1 }).toFormat("yyyy-MM")}`} prevLabel={d.minus({ months: 1 }).toFormat("LLLL")}
        current={d.toFormat("LLLL yyyy")}
        nextHref={`?month=${d.plus({ months: 1 }).toFormat("yyyy-MM")}`} nextLabel={d.plus({ months: 1 }).toFormat("LLLL")}
      />
      <DayList
        groups={groups}
        empty="No payments this month."
        foot={payments.length > 0 && <p className="day-total"><span>Total after refunds</span><Money amount={total} currency={currency} /></p>}
      />
      <div className="card wide-shell-only">
        <table>
          <thead><tr><th>When</th><th>Client</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {payments.length === 0 && <tr><td colSpan={3} className="hint">No payments this month.</td></tr>}
            {payments.map((p) => (
              <tr key={p.id}>
                <td className="nowrap"><Link href={`/b/${businessId}/payments/${p.id}`}>{DateTime.fromISO(p.date).toFormat("LLL d")}</Link><div className="hint">{p.time}</div></td>
                <td><div className="who"><Initials name={p.client} /><span>{p.client ?? "Walk-in"}</span></div></td>
                <td className="num">
                  <Money amount={p.grossMinor} currency={currency} />
                  {p.refundedMinor > 0 && <div className="hint">{money(p.refundedMinor)} refunded</div>}
                </td>
              </tr>
            ))}
            {payments.length > 0 && <tr className="sum"><td colSpan={2}>Total after refunds</td><td className="num"><Money amount={total} currency={currency} /></td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
