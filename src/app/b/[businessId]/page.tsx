import Link from "next/link";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

export default async function Today({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  // Staff see only what they entered today (enforced by RLS); others see everyone's.
  const rows = await ledger.tx(m.actor, async (db) =>
    (
      await db.query(
        `SELECT p.id, p.occurred_at, p.gross_minor, p.currency, pa.display_name,
                (SELECT time_zone FROM businesses WHERE id = $1) AS tz
           FROM payments p LEFT JOIN parties pa ON pa.id = p.party_id
          WHERE p.business_id = $1 AND p.voided_at IS NULL AND app.local_date($1, p.occurred_at) = app.local_date($1, now())
          ORDER BY p.occurred_at DESC`,
        [businessId],
      )
    ).rows,
  );
  const total = rows.reduce((s, r) => s + Number(r.gross_minor), 0);
  const currency = rows[0]?.currency ?? "USD";
  return (
    <>
      <h1>Today</h1>
      {can(m.role, "recordPayment") && (
        <p><Link href={`/b/${businessId}/payments/new`}>Record a payment</Link></p>
      )}
      <div className="card">
        <table>
          <thead><tr><th>Time</th><th>Client</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={3} className="hint">No payments recorded today.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{new Date(r.occurred_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: r.tz })}</td>
                <td>{r.display_name ?? "Walk-in"}</td>
                <td className="num">{formatMoney(Number(r.gross_minor), r.currency)}</td>
              </tr>
            ))}
            {rows.length > 0 && <tr className="sum"><td colSpan={2}>Total</td><td className="num">{formatMoney(total, currency)}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
