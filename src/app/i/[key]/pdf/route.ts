import { invoicePdf } from "@/core/invoice-doc";
import { invoiceByLink } from "@/lib/invoices";
import { addressKey, overLimit, tooMany } from "@/lib/rate-limit";

// The client's PDF, through their link. No sign-in: the link's key is the gate.
export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (await overLimit(addressKey(req, "invoice-pdf"), 60, 30)) return tooMany(60);
  const view = await invoiceByLink(key, false);
  if (!view) return new Response("This invoice isn't available. Ask the business for a new link.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  return new Response(Buffer.from(await invoicePdf(view)), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="Invoice ${view.number.replace(/[^A-Za-z0-9 -]/g, "")}.pdf"`,
      "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex",
    },
  });
}
