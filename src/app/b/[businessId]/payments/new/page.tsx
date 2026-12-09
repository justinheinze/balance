import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { can } from "@/core/roles";
import { recentToRepeat } from "@/core/payments";
import { ledger } from "@/lib/db";
import { formOptions } from "@/lib/queries";
import { requireMembership } from "@/lib/session";
import { PaymentForm } from "./PaymentForm";
import { PageHeader } from "@/components/ui";

export default async function NewPayment({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordPayment")) notFound();
  const options = await formOptions(m.actor);
  // "Same as before" shows what clients paid, so it follows who may see the payments list.
  const repeats = can(m.role, "viewReports") ? await ledger.tx(m.actor, (db) => recentToRepeat(db, businessId, 2)) : [];
  const nowLocal = DateTime.now().setZone(options.timeZone).toFormat("yyyy-MM-dd'T'HH:mm");
  return (
    <>
      <PageHeader title="New payment" />
      <PaymentForm businessId={businessId} userId={m.actor.userId} options={options} nowLocal={nowLocal} repeats={repeats} />
    </>
  );
}
