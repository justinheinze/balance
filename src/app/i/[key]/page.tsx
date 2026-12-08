import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { formatQuantity } from "@/core/invoice-math";
import { dueMinor, longDate, ratePct } from "@/core/invoice-doc";
import { invoiceByLink } from "@/lib/invoices";
import { addressKey, overLimit } from "@/lib/rate-limit";

export const metadata: Metadata = { title: "Invoice", robots: { index: false, follow: false }, referrer: "no-referrer" };

// What a client sees through their link: the invoice, what's been paid, how
// to pay, and a PDF. No sign-in; the unguessable key in the address is the gate.
export default async function ClientInvoice({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const h = await headers();
  if (await overLimit(addressKey(new Request("http://x", { headers: h }), "invoice-view"), 60, 60)) notFound();
  const v = await invoiceByLink(key, true);
  if (!v) notFound();
  const money = (m: number) => formatMoney(m, v.currency);
  const due = dueMinor(v);
  const taxed = v.taxMinor > 0;

  return (
    <main className="client-invoice">
      <header className="page-head">
        <div>
          <h1>{v.business}</h1>
          {v.fromDetails && <p className="hint pre">{v.fromDetails}</p>}
        </div>
      </header>
      <section className="card">
        <h2>Invoice {v.number}</h2>
        <p className="hint">For {v.client} · {longDate(v.issuedOn)} · due {longDate(v.dueOn)}</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Description</th><th className="num">Qty</th><th className="num wide-only">Price</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {v.lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.description}{taxed && l.taxable ? " *" : ""}</td>
                  <td className="num">{formatQuantity(l.quantityMilli)}</td>
                  <td className="num wide-only">{money(l.unitMinor)}</td>
                  <td className="num">{money(l.amountMinor)}</td>
                </tr>
              ))}
              {taxed && <tr><td colSpan={3}>Subtotal</td><td className="num">{money(v.subtotalMinor)}</td></tr>}
              {taxed && <tr><td colSpan={3}>{v.taxName ?? "Sales tax"}{v.taxMilliPct !== null ? ` (${ratePct(v.taxMilliPct)})` : ""} on taxable items *</td><td className="num">{money(v.taxMinor)}</td></tr>}
              <tr className="sum"><td colSpan={3}>Total</td><td className="num">{money(v.totalMinor)}</td></tr>
              {v.paidMinor > 0 && <tr><td colSpan={3}>Paid, thank you</td><td className="num">{money(-v.paidMinor)}</td></tr>}
            </tbody>
          </table>
        </div>
        {!v.writtenOff && (
          <p className="total"><span>{due === 0 ? "Paid in full" : "Amount due"}</span><span className="num">{money(due)}</span></p>
        )}
        {v.note && <p>{v.note}</p>}
      </section>
      {v.paymentInstructions && due > 0 && !v.writtenOff && (
        <section className="card">
          <h2>How to pay</h2>
          <p className="pre">{v.paymentInstructions}</p>
        </section>
      )}
      <p className="form-actions"><a className="button" href={`/i/${key}/pdf`}>Download PDF</a></p>
      <p className="hint">Questions about this invoice? Reply to the email it came with, or contact {v.business} directly.</p>
    </main>
  );
}
