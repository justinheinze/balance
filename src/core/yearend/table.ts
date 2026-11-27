// A report flattened to tables, so one shape can be written as both a CSV
// and a PDF for the year-end package.

import { formatMoney, minorDigits } from "../money";

/** Text, or an amount in minor units (written as a decimal in CSV, formatted in PDF). */
export type Cell = string | { minor: number } | null;

export interface Section {
  heading?: string;
  /** `weight` shares the width among text columns in the PDF (default 1). */
  columns: { label: string; num?: boolean; weight?: number }[];
  rows: Cell[][];
  /** Drawn with a double rule in the PDF; a normal row in the CSV. */
  total?: Cell[];
}

export interface ReportTable {
  /** File name without extension, e.g. "01 Profit and loss". */
  file: string;
  title: string;
  subtitle: string;
  sections: Section[];
  notes: string[];
}

export const money = (minor: number): Cell => ({ minor });

/** The amount as a plain decimal, "-1234.50": what a spreadsheet reads as a number. */
export function decimal(minor: number, currency: string): string {
  const digits = minorDigits(currency);
  const n = BigInt(minor);
  const abs = (n < 0n ? -n : n).toString().padStart(digits + 1, "0");
  return (n < 0n ? "-" : "") + (digits ? `${abs.slice(0, -digits)}.${abs.slice(-digits)}` : abs);
}

export function cellText(c: Cell, currency: string): string {
  if (c === null) return "";
  return typeof c === "string" ? c : formatMoney(c.minor, currency);
}

function csvCell(c: Cell, currency: string): string {
  if (c === null) return "";
  if (typeof c !== "string") return decimal(c.minor, currency);
  let s = c;
  // A spreadsheet would run text that starts like a formula; make it plain text.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * The report as one CSV. With several sections, each block starts with its
 * heading on a line of its own and its own header row, separated by a blank line.
 */
export function tableCsv(t: ReportTable, currency: string): string {
  const lines: string[] = [csvCell(t.title, currency), csvCell(t.subtitle, currency), ""];
  t.sections.forEach((s, i) => {
    if (i > 0) lines.push("");
    if (s.heading) lines.push(csvCell(s.heading, currency));
    lines.push(s.columns.map((c) => csvCell(c.label, currency)).join(","));
    for (const r of [...s.rows, ...(s.total ? [s.total] : [])]) lines.push(r.map((c) => csvCell(c, currency)).join(","));
  });
  if (t.notes.length) {
    lines.push("");
    for (const n of t.notes) lines.push(csvCell(n, currency));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}
