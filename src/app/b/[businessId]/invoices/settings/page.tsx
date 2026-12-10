import { notFound } from "next/navigation";
import { loadInvoiceSettings } from "@/core/invoices";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { saveSettings } from "../actions";
import { SettingsForm } from "./SettingsForm";

export const metadata = { title: "Invoice settings" };

export default async function InvoiceSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageInvoices")) notFound();
  const s = await keptRead(m, "/invoices/settings#1", [await params], (db) => loadInvoiceSettings(db, businessId));
  return (
    <>
      <BackLink href={`/b/${businessId}/invoices`}>Invoices</BackLink>
      <PageHeader title="Invoice settings" />
      <SettingsForm action={saveSettings.bind(null, businessId)} s={s} emailOn={emailConfigured()} />
    </>
  );
}
