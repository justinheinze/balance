import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { can } from "@/core/roles";
import { formOptions } from "@/lib/queries";
import { canReadReceipts } from "@/lib/receipt-reading";
import { requireMembership } from "@/lib/session";
import { ExpenseForm } from "./ExpenseForm";
import { PageHeader } from "@/components/ui";

export default async function NewExpense({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ category?: string; memo?: string; for?: string; vendor?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) notFound();
  const [options, canRead] = await Promise.all([formOptions(m.actor), canReadReceipts(m.actor)]);
  return (
    <>
      <PageHeader title={q.for === "sales-tax" ? "Sales tax payment" : q.for === "estimated-tax" ? "Estimated tax payment" : "New expense"}
        description={q.for === "sales-tax" ? "What you paid the state for the sales tax you collected. It reduces what's owed on the sales tax report."
          : q.for === "estimated-tax" ? "An estimated tax payment you made. It shows on the estimate worksheet and stays off the profit and loss." : undefined} />
      <ExpenseForm businessId={businessId} userId={m.actor.userId} options={options} entryId={randomUUID()} canRead={canRead}
        prefill={{ categoryId: q.category, memo: q.memo?.slice(0, 140), vendorId: q.vendor }}
        today={DateTime.now().setZone(options.timeZone).toISODate()!} />
    </>
  );
}
