import { invoiceDetail, loadInvoiceSettings } from "@/core/invoices";
import { invoicePdf } from "@/core/invoice-doc";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { businessToday, viewOf } from "@/lib/invoices";
import { requireMembership } from "@/lib/session";

// The invoice as PDF, for a member to print or attach themselves.
export async function GET(_req: Request, { params }: { params: Promise<{ businessId: string; invoiceId: string }> }) {
  const { businessId, invoiceId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") || !/^[0-9a-f-]{36}$/.test(invoiceId)) return new Response("Not found", { status: 404 });
  const today = await businessToday(m.actor);
  const view = await ledger.tx(m.actor, async (db) => {
    const d = await invoiceDetail(db, businessId, invoiceId, today);
    if (!d) return null;
    return viewOf(d, m.name, await loadInvoiceSettings(db, businessId));
  });
  if (!view) return new Response("Not found", { status: 404 });
  return pdfResponse(await invoicePdf(view), view.number);
}

function pdfResponse(bytes: Uint8Array, number: string): Response {
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="Invoice ${number.replace(/[^A-Za-z0-9 -]/g, "")}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
