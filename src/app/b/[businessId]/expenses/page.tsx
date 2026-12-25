import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { waitingCount } from "@/core/emailed-receipts";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { Plus } from "lucide-react";
import { DayList, groupRows, PageHeader, Money } from "@/components/ui";
import { formatMoney } from "@/core/money";

/** How many expenses a phone shows before "Show older". */
const PHONE_FIRST = 40;

export default async function Expenses({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ missing?: string; voided?: string; older?: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") && !can(m.role, "recordExpense")) notFound();
  const q = await searchParams;
  const missingOnly = q.missing === "1";
  const rows = await keptRead(m, "/expenses#1", [await params, await searchParams], async (db) =>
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
  const emailed = can(m.role, "viewReports") ? await keptRead(m, "/expenses#2", [await params, await searchParams], (db) => waitingCount(db, businessId)) : 0;
  // Phones: two-line rows under each day, the newest 40 first.
  const phoneRows = q.older === "1" ? rows : rows.slice(0, PHONE_FIRST);
  const groups = groupRows(phoneRows, (r) => r.day as string).map((g) => ({
    key: g.key,
    label: g.key,
    summary: g.rows.length > 1 ? formatMoney(g.rows.reduce((t, r) => t + Number(r.amount_minor), 0), g.rows[0]?.currency ?? "USD") : undefined,
    rows: g.rows.map((r) => ({
      key: r.id as string,
      href: `/b/${businessId}/expenses/${r.id}`,
      title: (r.vendor as string | null) ?? "No vendor",
      sub: r.memo as string | null,
      flag: r.receipts > 0 ? undefined : "No receipt",
      right: <Money amount={Number(r.amount_minor)} currency={r.currency} />,
    })),
  }));
  return (
    <>
      <PageHeader
        title="Expenses"
        actions={<>
          {can(m.role, "viewReports") && <Link className="button" href={`/b/${businessId}/expenses/recurring`}>Recurring costs</Link>}
          {can(m.role, "viewReports") && <Link className="button" href={`/b/${businessId}/expenses/emailed`}>Receipts by email{emailed > 0 ? ` (${emailed})` : ""}</Link>}
          {missingOnly ? <Link className="button" href="?">Show all</Link> : <Link className="button" href="?missing=1">Missing a receipt</Link>}
          {can(m.role, "recordExpense") && <Link className="button primary wide-shell-only" href={`/b/${businessId}/expenses/new`}><Plus size={18} aria-hidden />Record an expense</Link>}
        </>}
      />
      {q.voided && <p className="notice ok" role="status">Expense voided. It no longer counts in any report.</p>}
      <DayList
        groups={groups}
        empty={missingOnly ? "Every expense has a receipt." : "No expenses yet."}
        foot={rows.length > phoneRows.length && (
          <Link className="day-more" href={missingOnly ? "?missing=1&older=1" : "?older=1"}>Show older</Link>
        )}
      />
      <div className="card wide-shell-only">
        <table>
          <thead><tr><th>Date</th><th>Vendor</th><th>Receipt</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={4} className="hint">{missingOnly ? "Every expense has a receipt." : "No expenses yet."}</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap"><Link href={`/b/${businessId}/expenses/${r.id}`}>{r.day}</Link></td>
                <td>{r.vendor ?? "No vendor"}{r.memo && <div className="hint">{r.memo}</div>}</td>
                <td>{r.receipts > 0 ? <span className="badge ok">{r.receipts === 1 ? "Attached" : `${r.receipts} attached`}</span> : <span className="badge warn">Missing</span>}</td>
                <td className="num"><Money amount={Number(r.amount_minor)} currency={r.currency} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 200 && <p className="hint">Showing the 200 most recent.</p>}
      </div>
    </>
  );
}
