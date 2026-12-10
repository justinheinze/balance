import { randomUUID } from "node:crypto";
import { notFound, redirect } from "next/navigation";
import { formatMoney } from "@/core/money";
import { formatQuantity, invoiceDetail } from "@/core/invoices";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { saveInvoice } from "../../actions";
import { InvoiceForm } from "../../new/InvoiceForm";
import { invoiceFormData } from "../../new/load";

export const metadata = { title: "Change draft invoice" };

export default async function EditInvoice({ params }: { params: Promise<{ businessId: string; invoiceId: string }> }) {
  const { businessId, invoiceId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageInvoices") || !/^[0-9a-f-]{36}$/.test(invoiceId)) notFound();
  const d = await keptCall(m, "invoiceFormData", [], () => invoiceFormData(m.actor));
  const inv = await keptRead(m, "/invoices/[invoiceId]/edit#1", [await params], (db) => invoiceDetail(db, businessId, invoiceId, d.today));
  if (!inv) notFound();
  if (inv.issued || inv.voided) redirect(`/b/${businessId}/invoices/${invoiceId}`);
  // Two-decimal currencies: the price box takes the plain amount.
  const plain = (minor: number) => formatMoney(minor, d.currency).replace(/[^0-9.]/g, "");
  return (
    <>
      <BackLink href={`/b/${businessId}/invoices/${invoiceId}`}>Draft invoice</BackLink>
      <PageHeader title="Change draft invoice" />
      <InvoiceForm action={saveInvoice.bind(null, businessId, invoiceId)} currency={d.currency} clients={d.clients} categories={d.categories} rates={d.rates}
        defaults={d.defaults} entryId={randomUUID()}
        initial={{
          clientId: inv.partyId, issuedOn: inv.issuedOn, dueOn: inv.dueOn, rateId: inv.salesTax?.id ?? "", note: inv.note ?? "",
          lines: inv.lines.map((l) => ({ kind: l.kind, description: l.description, quantity: formatQuantity(l.quantityMilli), price: plain(l.unitMinor), categoryId: l.categoryId ?? "", taxable: l.taxable })),
        }} />
    </>
  );
}
