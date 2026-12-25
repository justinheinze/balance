import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { RECEIPT_ACCEPT } from "@/lib/receipts";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { chooseApp, decideReceiptCheck, removeReceipt } from "./actions";
import { CheckReceipt } from "./CheckReceipt";
import { receiptCheck } from "@/core/receipt-reading";
import { canReadReceipts } from "@/lib/receipt-reading";
import { DateTime } from "luxon";
import { AttachReceipt } from "./AttachReceipt";
import { BackLink, PageHeader } from "@/components/ui";
import { listCategories } from "@/core/categories";
import { CategoryPicker, VoidForm } from "../../_components/Fixes";

export default async function Expense({ params }: { params: Promise<{ businessId: string; expenseId: string }> }) {
  const { businessId, expenseId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") && !can(m.role, "recordExpense")) notFound();
  if (!/^[0-9a-f-]{36}$/.test(expenseId)) notFound();
  const data = await keptRead(m, "/expenses/[expenseId]#1", [await params], async (db) => {
    const expense = (
      await db.query(
        `SELECT to_char(e.incurred_on, 'FMMonth FMDD, YYYY') AS day, e.amount_minor, e.currency, e.memo, e.app_id,
                pa.display_name AS vendor, pa.default_app_id AS vendor_app_id, e.vendor_party_id, a.nickname AS account
           FROM expenses e
           LEFT JOIN parties pa ON pa.id = e.vendor_party_id
           LEFT JOIN accounts a ON a.id = e.payment_account_id
          WHERE e.id = $1 AND e.business_id = $2 AND e.voided_at IS NULL`,
        [expenseId, businessId],
      )
    ).rows[0];
    if (!expense) return null;
    const lines = await db.query(
      `SELECT l.id, l.line_key, l.amount_minor, l.business_use_bps, c.id AS category_id, c.name AS category, c.template_key
         FROM effective_expense_lines l LEFT JOIN categories c ON c.id = l.category_id
        WHERE l.expense_id = $1 ORDER BY l.line_key`,
      [expenseId],
    );
    const receipts = await db.query(
      `SELECT id, content_type, byte_size, to_char(uploaded_at AT TIME ZONE (SELECT time_zone FROM businesses WHERE id = $2), 'Mon FMDD, YYYY') AS day
         FROM receipts WHERE expense_id = $1 AND voided_at IS NULL ORDER BY uploaded_at`,
      [expenseId, businessId],
    );
    const apps = (await db.query(
      "SELECT id, name FROM apps WHERE business_id = $1 AND (archived_at IS NULL OR id = $2) ORDER BY lower(name)",
      [businessId, expense.app_id],
    )).rows as { id: string; name: string }[];
    // Stock for resale: offer to list the items it bought, so each one's cost counts when it sells.
    const stock = lines.rows.some((l) => l.template_key === "asset_inventory" || l.template_key === "cogs_retail");
    const linkedItems = stock
      ? Number((await db.query("SELECT count(*) AS n FROM items WHERE business_id = $1 AND expense_id = $2 AND voided_at IS NULL", [businessId, expenseId])).rows[0].n)
      : 0;
    const inventoryCategory = stock
      ? ((await db.query("SELECT name FROM categories WHERE business_id = $1 AND template_key = 'asset_inventory' AND archived_at IS NULL", [businessId])).rows[0]?.name as string | undefined) ?? null
      : null;
    return {
      stock, linkedItems, inventoryCategory,
      expense, apps, lines: lines.rows, receipts: receipts.rows, categories: await listCategories(db, businessId),
      check: await receiptCheck(db, businessId, expenseId),
    };
  });
  if (!data) notFound();
  const { expense, apps, lines, receipts, categories, check, stock, linkedItems, inventoryCategory } = data;
  const onPnlStock = lines.some((l) => l.template_key === "cogs_retail");
  const canRead = receipts.length > 0 && can(m.role, "recordExpense") && (await keptCall(m, "canReadReceipts", [], () => canReadReceipts(m.actor)));
  const readable = (t: string) => ["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(t);
  const day = (iso: string) => DateTime.fromISO(iso).toFormat("LLLL d, yyyy");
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
      {stock && (
        <section className="card">
          <h2>Items</h2>
          <p>
            {linkedItems === 0
              ? "No items listed from this purchase yet."
              : <><Link href={`/b/${businessId}/items?show=all`}>{linkedItems} item{linkedItems === 1 ? "" : "s"}</Link> listed from this purchase.</>}
          </p>
          {linkedItems > 0 && onPnlStock && (
            <p className="notice" role="note">
              This purchase is in a category that counts on the profit and loss, and its items count again when they sell.
              {inventoryCategory ? ` Move it to ${inventoryCategory} so the cost counts once.` : " Move it to an off the profit and loss category so the cost counts once."}
            </p>
          )}
          {canEdit && <div className="add-row no-print"><Link className="button" href={`/b/${businessId}/items?expense=${expenseId}`}>Add the items it bought</Link></div>}
        </section>
      )}
      {apps.length > 0 && (
        <section className="card">
          <h2>App</h2>
          {canFix ? (
            <form action={chooseApp.bind(null, businessId, expenseId)} className="field-row">
              <label htmlFor="expense-app" className="visually-hidden">App</label>
              <select id="expense-app" name="app" defaultValue={expense.app_id ?? ""}>
                <option value="">Shared, not tied to one app</option>
                {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              {expense.vendor_party_id && (
                <label>
                  <input type="hidden" name="always_was" value={expense.vendor_app_id && expense.vendor_app_id === expense.app_id ? "on" : ""} />
                  <input type="checkbox" name="always" defaultChecked={Boolean(expense.vendor_app_id) && expense.vendor_app_id === expense.app_id} />
                  {" "}Every expense from {expense.vendor}, earlier ones not tied to an app included
                </label>
              )}
              <button type="submit">Save</button>
            </form>
          ) : (
            <p>{apps.find((a) => a.id === expense.app_id)?.name ?? "Shared, not tied to one app"}</p>
          )}
          <p className="hint">Tie an expense to the app it was for, and it counts in that app&apos;s profit and loss.</p>
        </section>
      )}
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
                  {canRead && (
                    <td className="num">
                      {readable(r.content_type) && <CheckReceipt businessId={businessId} expenseId={expenseId} receiptId={r.id} />}
                    </td>
                  )}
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
        {check && (
          <div className="notice" role="status" style={{ marginTop: 12 }}>
            <p><strong>What the receipt says</strong></p>
            <ul>
              <li>Total: {check.totalMinor === null ? "not found" : money(check.totalMinor)}{check.matches.total === false && " (the expense says " + money(expense.amount_minor) + ")"}{check.matches.total && " (matches)"}</li>
              <li>Date: {check.date === null ? "not found" : day(check.date)}{check.matches.date === false && ` (the expense says ${expense.day})`}{check.matches.date && " (matches)"}</li>
              <li>Vendor: {check.vendor ?? "not found"}{check.matches.vendor === false && ` (the expense says ${expense.vendor ?? "no vendor"})`}{check.matches.vendor && " (matches)"}</li>
            </ul>
            {Object.values(check.matches).includes(false) && (
              <p className="hint">If the expense is wrong, void it and enter it again with the receipt. two pans doesn't change it for you.</p>
            )}
            <div style={{ display: "flex", gap: 12 }}>
              <form action={decideReceiptCheck.bind(null, businessId, expenseId, check.suggestionId, "accepted")}><button type="submit">The receipt reading is right</button></form>
              <form action={decideReceiptCheck.bind(null, businessId, expenseId, check.suggestionId, "rejected")}><button className="link" type="submit">It misread the receipt</button></form>
            </div>
          </div>
        )}
        {canEdit && <AttachReceipt businessId={businessId} expenseId={expenseId} accept={RECEIPT_ACCEPT} />}
      </section>
      {canEdit && <section className="card"><VoidForm businessId={businessId} table="expenses" id={expenseId} what="expense" /></section>}
    </>
  );
}
