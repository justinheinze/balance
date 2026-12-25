// Draws a report table as a plain, printable PDF: US Letter, the business
// name and title on top, tables with right-aligned amounts, a double rule
// on totals, and page numbers. Standard fonts only, so nothing is embedded.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { cellText, type Cell, type ReportTable, type Section } from "./table";

const W = 612, H = 792, M = 48;
const INK = rgb(0.086, 0.125, 0.114);
const MUTED = rgb(0.318, 0.376, 0.353);
const LINE = rgb(0.867, 0.894, 0.882);
const RULE = rgb(0.114, 0.29, 0.259);

// The standard fonts use WinAnsi encoding; swap what it can't hold.
function safe(s: string): string {
  return s
    .replace(/[−]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/ | /g, " ")
    .replace(/[^\x20-\x7E -ÿ–—•…€]/g, "?");
}

function fit(text: string, font: PDFFont, size: number, width: number): string {
  let s = safe(text);
  if (font.widthOfTextAtSize(s, size) <= width) return s;
  while (s.length > 1 && font.widthOfTextAtSize(s + "…", size) > width) s = s.slice(0, -1);
  return s + "…";
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of safe(text).split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > width && line) {
      out.push(line);
      line = word;
    } else line = next;
  }
  if (line) out.push(line);
  return out;
}

/** One report as PDF bytes. */
export async function tablePdf(t: ReportTable, meta: { business: string; currency: string; generated: string }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${t.title}: ${meta.business}`);
  doc.setProducer("two pans");
  doc.setCreationDate(new Date(meta.generated));
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;

  const newPage = () => {
    page = doc.addPage([W, H]);
    pages.push(page);
    y = H - M;
    page.drawText(fit(meta.business, regular, 9, W - 2 * M), { x: M, y, size: 9, font: regular, color: MUTED });
    y -= 14;
  };
  const need = (h: number) => { if (y - h < M + 20) newPage(); };
  const text = (s: string, x: number, size: number, font: PDFFont, color = INK) => page.drawText(s, { x, y, size, font, color });

  newPage();
  for (const l of wrap(t.title, bold, 18, W - 2 * M)) { need(24); y -= 18; text(l, M, 18, bold); y -= 6; }
  for (const l of wrap(t.subtitle, regular, 10, W - 2 * M)) { need(14); y -= 12; text(l, M, 10, regular, MUTED); }
  y -= 10;

  const drawSection = (s: Section) => {
    const usable = W - 2 * M;
    // Amount columns are fixed; text columns share the rest by weight.
    const numW = 84;
    const numCount = s.columns.filter((c) => c.num).length;
    const weights = s.columns.map((c) => (c.num ? 0 : c.weight ?? 1));
    const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
    const textSpace = usable - numW * numCount;
    const widths = s.columns.map((c, i) => (c.num ? numW : (textSpace * weights[i]!) / totalWeight));
    const xs = widths.reduce<number[]>((acc, _w, i) => [...acc, i === 0 ? M : acc[i - 1]! + widths[i - 1]!], []);
    const LINE_H = 11.5, PAD = 5;
    const MAX_LINES = 8;
    const lines = (v: string, font: PDFFont, size: number, i: number, num: boolean) => {
      if (num) return [fit(v, font, size, widths[i]! - 8)];
      const w = wrap(v, font, size, widths[i]! - 8).map((l) => fit(l, font, size, widths[i]! - 8));
      return w.length > MAX_LINES ? [...w.slice(0, MAX_LINES - 1), fit(w.slice(MAX_LINES - 1).join(" "), font, size, widths[i]! - 8)] : w.length ? w : [""];
    };
    const header = () => {
      const cells = s.columns.map((c, i) => lines(c.label, bold, 8.5, i, false));
      const h = Math.max(...cells.map((l) => l.length)) * LINE_H + PAD;
      need(h + 20);
      page.drawRectangle({ x: M, y: y - h, width: usable, height: h, color: rgb(0.933, 0.949, 0.941) });
      s.columns.forEach((c, i) => cells[i]!.forEach((l, k) => {
        const x = c.num ? xs[i]! + widths[i]! - 4 - bold.widthOfTextAtSize(l, 8.5) : xs[i]! + 4;
        page.drawText(l, { x, y: y - LINE_H * (k + 1) + 2, size: 8.5, font: bold, color: MUTED });
      }));
      y -= h;
    };
    const row = (cells: Cell[], isTotal: boolean) => {
      const font = isTotal ? bold : regular;
      const cl = s.columns.map((c, i) => lines(cellText(cells[i] ?? null, meta.currency), font, 9.5, i, Boolean(c.num)));
      const h = Math.max(...cl.map((l) => l.length)) * LINE_H + PAD;
      if (y - h < M + 20) { newPage(); header(); }
      if (isTotal) {
        page.drawLine({ start: { x: M, y: y - 1 }, end: { x: W - M, y: y - 1 }, thickness: 0.8, color: RULE });
        page.drawLine({ start: { x: M, y: y - 3.5 }, end: { x: W - M, y: y - 3.5 }, thickness: 0.8, color: RULE });
      }
      s.columns.forEach((c, i) => cl[i]!.forEach((l, k) => {
        const x = c.num ? xs[i]! + widths[i]! - 4 - font.widthOfTextAtSize(l, 9.5) : xs[i]! + 4;
        page.drawText(l, { x, y: y - LINE_H * (k + 1) - (isTotal ? 2 : 0), size: 9.5, font, color: INK });
      }));
      y -= h + (isTotal ? 2 : 0);
      if (!isTotal) page.drawLine({ start: { x: M, y: y + 1 }, end: { x: W - M, y: y + 1 }, thickness: 0.5, color: LINE });
    };
    if (s.heading) { need(60); y -= 16; text(fit(s.heading, bold, 12, usable), M, 12, bold); y -= 6; }
    if (s.columns.some((c) => c.label)) header();
    if (!s.rows.length && !s.total) { need(20); y -= 14; text("None", M + 4, 9.5, regular, MUTED); y -= 4; }
    for (const r of s.rows) row(r, false);
    if (s.total) row(s.total, true);
    y -= 14;
  };
  for (const s of t.sections) drawSection(s);

  for (const note of t.notes) {
    for (const l of wrap(note, regular, 9, W - 2 * M)) { need(13); y -= 12; text(l, M, 9, regular, MUTED); }
    y -= 4;
  }

  pages.forEach((p, i) => {
    const label = `${t.title} · page ${i + 1} of ${pages.length} · generated ${meta.generated.slice(0, 10)}`;
    p.drawText(safe(label), { x: M, y: M - 16, size: 8, font: regular, color: MUTED });
  });
  return doc.save();
}
