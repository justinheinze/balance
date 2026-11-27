import Link from "next/link";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

export default async function Expenses({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ missing?: string; voided?: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") && !can(m.role, "recordExpense")) notFound();
  const q = await searchParams;
  const missingOnly = q.missing === "1";
  const rows = await ledger.tx(m.actor, async (db) =>
    (
      await db.query(
        `SELECT e.id, to_char(e.incurred_on, 'Mon FMDD, YYYY') AS day, e.amount_minor, e.currency, e.memo, pa.display_name AS vendor,
                (SELECT count(*) FROM receipts r WHERE r.expense_id = e.id AND r.voided_at IS NULL)::int AS receipts
           FROM expenses e LEFT JOIN parties pa ON pa.id = e.vendor_party_id
          WHERE e.business_id = $1 AND e.voided_at IS NULL
            AND (NOT $2 OR NOT EXISTS (SELECT 1 FROM receipts r WHERE r.expense_id = e.id AND r.voided_at IS NULL))
          ORDER BY e.incurred_on DESC, e.created_at DESC LIMIT 200`,
        [businessId, missingOnly],
      )
    ).rows,
  );
  return (
    <>
      <h1>Expenses</h1>
      {q.voided && <p className="notice" role="status">Expense voided. It no longer counts in any report.</p>}
      <p>
        {can(m.role, "recordExpense") && <><Link href={`/b/${businessId}/expenses/new`}>Record an expense</Link>{" · "}</>}
        {missingOnly ? <Link href="?">Show all</Link> : <Link href="?missing=1">Show only those missing a receipt</Link>}
      </p>
      <div className="card">
        <table>
          <thead><tr><th>Date</th><th>Vendor</th><th>Receipt</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={4} className="hint">{missingOnly ? "Every expense has a receipt." : "No expenses yet."}</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/b/${businessId}/expenses/${r.id}`}>{r.day}</Link></td>
                <td>{r.vendor ?? "No vendor"}{r.memo && <span className="hint"> · {r.memo}</span>}</td>
                <td>{r.receipts > 0 ? (r.receipts === 1 ? "Attached" : `${r.receipts} attached`) : <span className="hint">Missing</span>}</td>
                <td className="num">{formatMoney(Number(r.amount_minor), r.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 200 && <p className="hint">Showing the 200 most recent.</p>}
      </div>
    </>
  );
}
