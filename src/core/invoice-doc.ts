// What a client sees of an invoice: the page behind their link, the PDF and
// the email. All three are drawn from one InvoiceView, read through
// app.invoice_by_link (for the client) or built from the member's own view,
// so they can't disagree.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { DateTime } from "luxon";
import { formatMoney } from "./money";
import { formatQuantity } from "./invoice-math";

export interface InvoiceView {
  business: string;
  currency: string;
  number: string;
  issuedOn: string;
  dueOn: string;
  client: string;
  note: string | null;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  taxName: string | null;
  taxMilliPct: number | null;
  fromDetails: string | null;
  paymentInstructions: string | null;
  writtenOff: boolean;
  paidMinor: number;
  lines: { description: string; quantityMilli: number; unitMinor: number; amountMinor: number; taxable: boolean }[];
}

/** The view as app.invoice_by_link returns it (dates and amounts may arrive as strings). */
export function toView(j: Record<string, unknown>): InvoiceView {
  const n = (v: unknown) => Number(v ?? 0);
  return {
    business: String(j.business), currency: String(j.currency), number: String(j.number),
    issuedOn: String(j.issuedOn).slice(0, 10), dueOn: String(j.dueOn).slice(0, 10), client: String(j.client),
    note: (j.note as string | null) ?? null, subtotalMinor: n(j.subtotalMinor), taxMinor: n(j.taxMinor), totalMinor: n(j.totalMinor),
    taxName: (j.taxName as string | null) ?? null, taxMilliPct: j.taxMilliPct == null ? null : n(j.taxMilliPct),
    fromDetails: (j.fromDetails as string | null) ?? null, paymentInstructions: (j.paymentInstructions as string | null) ?? null,
    writtenOff: Boolean(j.writtenOff), paidMinor: n(j.paidMinor),
    lines: ((j.lines as Record<string, unknown>[]) ?? []).map((l) => ({
      description: String(l.description), quantityMilli: n(l.quantityMilli), unitMinor: n(l.unitMinor), amountMinor: n(l.amountMinor), taxable: Boolean(l.taxable),
    })),
  };
}

export const longDate = (iso: string) => DateTime.fromISO(iso).toFormat("LLLL d, yyyy");
export const ratePct = (milli: number) => `${Number((milli / 1000).toFixed(3))}%`;

/** What's left to pay, never below zero. */
export const dueMinor = (v: InvoiceView) => Math.max(0, v.totalMinor - v.paidMinor);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The email that carries the link. A reminder says so and gives what's still owed. */
export function invoiceEmail(v: InvoiceView, link: string, opts: { reminder: boolean; today: string }): { subject: string; text: string; html: string } {
  const money = (m: number) => formatMoney(m, v.currency);
  const due = dueMinor(v);
  const late = opts.reminder && v.dueOn < opts.today;
  const subject = opts.reminder
    ? `Reminder: invoice ${v.number} from ${v.business}, ${money(due)} ${late ? `was due ${longDate(v.dueOn)}` : `due ${longDate(v.dueOn)}`}`
    : `Invoice ${v.number} from ${v.business}: ${money(v.totalMinor)} due ${longDate(v.dueOn)}`;
  const lead = opts.reminder
    ? `This is a reminder that ${money(due)} on invoice ${v.number} ${late ? `was due on ${longDate(v.dueOn)}` : `is due on ${longDate(v.dueOn)}`}. If you've already paid, thank you, and please ignore this.`
    : `Here's invoice ${v.number} for ${money(v.totalMinor)}, due on ${longDate(v.dueOn)}.`;
  const text = [
    `Hi ${v.client},`, "", lead, "", `See the invoice and download a PDF: ${link}`,
    ...(v.paymentInstructions ? ["", "How to pay:", v.paymentInstructions] : []),
    "", "Thank you,", v.business, "",
  ].join("\n");
  const p = (t: string, style = "margin:0 0 12px") => `<p style="${style}">${t}</p>`;
  const html = `<div style="font-family:-apple-system,'Segoe UI',sans-serif;color:#1b2a38;max-width:520px;margin:0 auto;padding:24px">
${p(esc(v.business), "font-size:20px;margin:0 0 24px")}
${p(`Hi ${esc(v.client)},`)}
${p(esc(lead))}
${p(`<a href="${esc(link)}" style="display:inline-block;background:#2b5f8e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:999px">View invoice ${esc(v.number)}</a>`, "margin:24px 0")}
${v.paymentInstructions ? p("How to pay", "margin:20px 0 4px;color:#56697c;font-size:14px") + p(esc(v.paymentInstructions).replace(/\n/g, "<br>")) : ""}
${p(`Thank you,<br>${esc(v.business)}`)}
</div>`;
  return { subject, text, html };
}

const W = 612, H = 792, M = 54;
const INK = rgb(0.106, 0.165, 0.22);
const MUTED = rgb(0.337, 0.412, 0.486);
const LINE = rgb(0.867, 0.89, 0.91);

// The standard fonts use WinAnsi encoding; swap what it can't hold.
function safe(s: string): string {
  return s
    .replace(/[−]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[  ]/g, " ")
    .replace(/[^\x20-\x7E -ÿ–—•…€]/g, "?");
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of safe(text).split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

/** The invoice as a one-or-more page PDF, US Letter, standard fonts only. */
export async function invoicePdf(v: InvoiceView): Promise<Uint8Array> {
  const money = (m: number) => safe(formatMoney(m, v.currency));
  const doc = await PDFDocument.create();
  doc.setTitle(`Invoice ${v.number}: ${v.business}`);
  doc.setProducer("two pans");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page!: PDFPage;
  let y = 0;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const need = (h: number) => { if (y - h < M) newPage(); };
  const text = (s: string, x: number, size: number, font: PDFFont = regular, color = INK) => page.drawText(safe(s), { x, y, size, font, color });
  const right = (s: string, xRight: number, size: number, font: PDFFont = regular, color = INK) =>
    page.drawText(safe(s), { x: xRight - font.widthOfTextAtSize(safe(s), size), y, size, font, color });
  const rule = () => page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.75, color: LINE });

  newPage();
  // Who it's from, and the invoice's own facts on the right.
  y -= 20;
  text(v.business, M, 20, bold);
  right("Invoice", W - M, 20, bold);
  const left = v.fromDetails ? wrap(v.fromDetails, regular, 10, 260) : [];
  const facts: [string, string][] = [["Number", v.number], ["Date", longDate(v.issuedOn)], ["Due", longDate(v.dueOn)]];
  const rows = Math.max(left.length, facts.length);
  y -= 8;
  for (let i = 0; i < rows; i++) {
    y -= 14;
    if (left[i]) text(left[i]!, M, 10, regular, MUTED);
    if (facts[i]) { right(facts[i]![1], W - M, 10); right(`${facts[i]![0]}  `, W - M - regular.widthOfTextAtSize(safe(facts[i]![1]), 10), 10, regular, MUTED); }
  }
  y -= 30;
  text("Bill to", M, 10, regular, MUTED);
  y -= 16;
  text(v.client, M, 12, bold);
  y -= 30;

  // Lines.
  const cQty = W - M - 230, cUnit = W - M - 110, cAmt = W - M;
  const descW = cQty - 60 - M;
  text("Description", M, 9, bold, MUTED); right("Qty", cQty, 9, bold, MUTED); right("Price", cUnit, 9, bold, MUTED); right("Amount", cAmt, 9, bold, MUTED);
  y -= 8; rule();
  for (const l of v.lines) {
    const desc = wrap(l.description + (l.taxable && v.taxMinor > 0 ? " *" : ""), regular, 10, descW);
    need(16 * desc.length + 10);
    y -= 16;
    text(desc[0]!, M, 10);
    right(formatQuantity(l.quantityMilli), cQty, 10); right(money(l.unitMinor), cUnit, 10); right(money(l.amountMinor), cAmt, 10);
    for (const more of desc.slice(1)) { y -= 13; text(more, M, 10); }
    y -= 8; rule();
  }

  // Totals.
  const total = (label: string, amount: string, strong = false) => {
    need(20); y -= 18;
    right(label, cUnit, strong ? 11 : 10, strong ? bold : regular, strong ? INK : MUTED);
    right(amount, cAmt, strong ? 11 : 10, strong ? bold : regular);
  };
  if (v.taxMinor > 0 || v.paidMinor > 0) total("Subtotal", money(v.subtotalMinor));
  if (v.taxMinor > 0) total(`${v.taxName ?? "Sales tax"}${v.taxMilliPct !== null ? ` (${ratePct(v.taxMilliPct)})` : ""}`, money(v.taxMinor));
  total("Total", money(v.totalMinor), v.paidMinor === 0);
  if (v.paidMinor > 0) { total("Paid", money(-v.paidMinor)); total("Amount due", money(dueMinor(v)), true); }
  if (v.taxMinor > 0) { need(20); y -= 20; text("* Taxable", M, 9, regular, MUTED); }

  const block = (title: string, body: string) => {
    const lines = wrap(body, regular, 10, W - 2 * M);
    need(30 + 13 * lines.length);
    y -= 30; text(title, M, 10, bold);
    for (const l of lines) { y -= 14; text(l, M, 10, regular, MUTED); }
  };
  if (v.paymentInstructions) block("How to pay", v.paymentInstructions);
  if (v.note) block("Note", v.note);
  return doc.save();
}
