import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { formOptions } from "@/lib/queries";
import { canReadReceipts } from "@/lib/receipt-reading";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { ExpenseForm } from "./ExpenseForm";
import { PageHeader } from "@/components/ui";

export default async function NewExpense({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ category?: string; memo?: string; for?: string; vendor?: string; emailed?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) notFound();
  const [options, canRead] = await Promise.all([keptCall(m, "formOptions", [], () => formOptions(m.actor)), keptCall(m, "canReadReceipts", [], () => canReadReceipts(m.actor))]);
  // A receipt that came by email: start the expense from what was read off it.
  const emailed = /^[0-9a-f-]{36}$/.test(q.emailed ?? "")
    ? await keptRead(m, "/expenses/new#1", [await params, await searchParams], async (db) => (await db.query(
        `SELECT id, subject, file_name, guessed_total_minor::bigint AS total, to_char(guessed_on, 'YYYY-MM-DD') AS guessed_on, guessed_vendor
           FROM emailed_receipts WHERE id = $1 AND business_id = $2 AND filed_at IS NULL AND dismissed_at IS NULL`, [q.emailed, businessId])).rows[0])
    : null;
  const known = emailed?.guessed_vendor ? options.vendors.find((v) => v.name.toLowerCase() === String(emailed.guessed_vendor).toLowerCase()) : undefined;
  const fromEmail = emailed ? {
    emailed: { id: emailed.id as string, label: (emailed.file_name ?? emailed.subject) as string },
    amount: emailed.total === null ? undefined : formatMoney(Number(emailed.total), options.currency).replace(/[^0-9.,-]/g, ""),
    date: emailed.guessed_on ?? undefined,
    vendorId: known?.id, vendorName: known ? undefined : emailed.guessed_vendor ?? undefined,
  } : {};
  return (
    <>
      <PageHeader title={q.for === "sales-tax" ? "Sales tax payment" : q.for === "estimated-tax" ? "Estimated tax payment" : "New expense"}
        description={q.for === "sales-tax" ? "What you paid the state for the sales tax you collected. It reduces what's owed on the sales tax report."
          : q.for === "estimated-tax" ? "An estimated tax payment you made. It shows on the estimate worksheet and stays off the profit and loss." : undefined} />
      <ExpenseForm businessId={businessId} userId={m.actor.userId} options={options} entryId={randomUUID()} canRead={canRead}
        prefill={{ categoryId: q.category, memo: q.memo?.slice(0, 140), vendorId: q.vendor, ...fromEmail }}
        today={DateTime.now().setZone(options.timeZone).toISODate()!} />
    </>
  );
}
