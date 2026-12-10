import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { can } from "@/core/roles";
import { requireMembership, keptCall } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { saveInvoice } from "../actions";
import { InvoiceForm } from "./InvoiceForm";
import { invoiceFormData } from "./load";

export const metadata = { title: "New invoice" };

export default async function NewInvoice({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ client?: string }> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageInvoices")) notFound();
  const d = await keptCall(m, "invoiceFormData", [], () => invoiceFormData(m.actor));
  const client = d.clients.some((c) => c.id === q.client) ? q.client! : "";
  return (
    <>
      <BackLink href={`/b/${businessId}/invoices`}>Invoices</BackLink>
      <PageHeader title="New invoice" />
      <InvoiceForm action={saveInvoice.bind(null, businessId, null)} currency={d.currency} clients={d.clients} categories={d.categories} rates={d.rates}
        defaults={d.defaults} entryId={randomUUID()}
        initial={{ clientId: client, issuedOn: d.today, dueOn: d.due, rateId: "", note: "",
          lines: [{ kind: "service", description: "", quantity: "1", price: "", categoryId: d.defaults.service, taxable: d.defaults.taxService }] }} />
    </>
  );
}
