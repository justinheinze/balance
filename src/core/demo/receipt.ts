// Draws a made-up receipt as a small PDF, so sample expenses have something
// to open. Every one says "Sample receipt" across the top.

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { formatMoney } from "../money";
import type { ReceiptPlan } from "./generate";

export async function sampleReceiptPdf(plan: ReceiptPlan, currency: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Sample receipt, ${plan.vendor}`);
  pdf.setProducer("two pans sample data");
  const page = pdf.addPage([288, 400]);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.13, 0.17, 0.16);
  const muted = rgb(0.42, 0.47, 0.45);
  let y = 368;
  const text = (s: string, x: number, size: number, font = regular, color = ink) => page.drawText(s, { x, y, size, font, color });
  const right = (s: string, size: number, font = regular) => page.drawText(s, { x: 264 - font.widthOfTextAtSize(s, size), y, size, font, color: ink });

  text("SAMPLE RECEIPT", 24, 9, bold, muted);
  y -= 12;
  text("Made up for a demo. Not a real purchase.", 24, 7, regular, muted);
  y -= 26;
  text(plan.vendor.slice(0, 40), 24, 13, bold);
  y -= 16;
  text(plan.date, 24, 9, regular, muted);
  y -= 26;
  page.drawLine({ start: { x: 24, y: y + 12 }, end: { x: 264, y: y + 12 }, thickness: 0.5, color: muted });
  for (const item of plan.items.slice(0, 8)) {
    text(item.label.slice(0, 34), 24, 9);
    right(formatMoney(item.amountMinor, currency), 9);
    y -= 16;
  }
  y -= 6;
  page.drawLine({ start: { x: 24, y: y + 12 }, end: { x: 264, y: y + 12 }, thickness: 0.5, color: muted });
  text("Total", 24, 11, bold);
  right(formatMoney(plan.totalMinor, currency), 11, bold);
  y -= 30;
  text("Thank you!", 24, 9, regular, muted);
  return pdf.save();
}
