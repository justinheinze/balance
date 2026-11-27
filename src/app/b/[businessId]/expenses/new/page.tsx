import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { can } from "@/core/roles";
import { formOptions } from "@/lib/queries";
import { requireMembership } from "@/lib/session";
import { ExpenseForm } from "./ExpenseForm";
import { PageHeader } from "@/components/ui";

export default async function NewExpense({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) notFound();
  const options = await formOptions(m.actor);
  return (
    <>
      <PageHeader title="New expense" />
      <ExpenseForm businessId={businessId} options={options} entryId={randomUUID()}
        today={DateTime.now().setZone(options.timeZone).toISODate()!} />
    </>
  );
}
