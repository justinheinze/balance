import Link from "next/link";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { RECEIPT_ACCEPT } from "@/lib/receipts";
import { requireMembership } from "@/lib/session";
import { removeReceipt } from "./actions";
import { AttachReceipt } from "./AttachReceipt";
import { listCategories } from "@/core/categories";
import { CategoryPicker, VoidForm } from "../../_components/Fixes";
import { BackLink, PageHeader } from "@/components/ui";

export default async function Expense({ params }: { params: Promise<{ businessId: string; expenseId: string }> }) {
  const { businessId, expenseId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") && !can(m.role, "recordExpense")) notFound();
  if (!/^[0-9a-f-]{36}$/.test(expenseId)) notFound();
  const data = await ledger.tx(m.actor, async (db) => {
    const expense = (
      await db.query(
        `SELECT to_char(e.incurred_on, 'FMMonth FMDD, YYYY') AS day, e.amount_minor, e.currency, e.memo,
                pa.display_name AS vendor, a.nickname AS account
           FROM expenses e
           LEFT JOIN parties pa ON pa.id = e.vendor_party_id
           LEFT JOIN accounts a ON a.id = e.payment_account_id
          WHERE e.id = $1 AND e.business_id = $2 AND e.voided_at IS NULL`,
        [expenseId, businessId],
      )
    ).rows[0];
    if (!expense) return null;
    const lines = await db.query(
      `SELECT l.id, l.line_key, l.amount_minor, l.business_use_bps, c.id AS category_id, c.name AS category
         FROM effective_expense_lines l LEFT JOIN categories c ON c.id = l.category_id
        WHERE l.expense_id = $1 ORDER BY l.line_key`,
      [expenseId],
    );
    const receipts = await db.query(
      `SELECT id, content_type, byte_size, to_char(uploaded_at AT TIME ZONE (SELECT time_zone FROM businesses WHERE id = $2), 'Mon FMDD, YYYY') AS day
         FROM receipts WHERE expense_id = $1 AND voided_at IS NULL ORDER BY uploaded_at`,
      [expenseId, businessId],
    );
    return { expense, lines: lines.rows, receipts: receipts.rows, categories: await listCategories(db, businessId) };
  });
  if (!data) notFound();
  const { expense, lines, receipts, categories } = data;
  const canFix = can(m.role, "editCategories");
  const money = (v: number | string) => formatMoney(Number(v), expense.currency);
  const canEdit = can(m.role, "recordExpense");

  return (
    <>
      <BackLink href={`/b/${businessId}/expenses`}>Expenses</BackLink>
      <PageHeader
        title={`${expense.vendor ?? "Expense"} · ${money(expense.amount_minor)}`}
        description={<>{expense.day}{expense.account && ` · paid from ${expense.account}`}{expense.memo && ` · ${expense.memo}`}</>}
      />
      <section className="card">
        <h2>Categories</h2>
        {lines.map((l) => (
          <div key={l.line_key} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span className="hint">{l.business_use_bps < 10000 ? `${l.business_use_bps / 100}% business use` : "All business use"}</span>
              <span>{money(l.amount_minor)}</span>
            </div>
            {canFix && l.id
              ? <CategoryPicker businessId={businessId} table="expense_lines" recordId={l.id} current={l.category_id} categories={categories}
                  label="Category" />
              : <strong>{l.category ?? "Uncategorized"}</strong>}
          </div>
        ))}
      </section>
      <section className="card">
        <h2>Receipts</h2>
        {receipts.length === 0 && <p className="hint">No receipt attached yet.</p>}
        {receipts.length > 0 && (
          <table>
            <tbody>
              {receipts.map((r, i) => (
                <tr key={r.id}>
                  <td>
                    <a href={`/b/${businessId}/receipts/${r.id}`} target="_blank" rel="noreferrer">
                      Receipt {i + 1} ({r.content_type === "application/pdf" ? "PDF" : "photo"}, {Math.max(1, Math.round(r.byte_size / 1024))} KB)
                    </a>
                    <span className="hint"> · added {r.day}</span>
                  </td>
                  {canEdit && (
                    <td className="num">
                      <form action={removeReceipt.bind(null, businessId, expenseId, r.id)}>
                        <button className="link" type="submit">Remove</button>
                      </form>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canEdit && <AttachReceipt businessId={businessId} expenseId={expenseId} accept={RECEIPT_ACCEPT} />}
      </section>
      {canEdit && <section className="card"><VoidForm businessId={businessId} table="expenses" id={expenseId} what="expense" /></section>}
    </>
  );
}
