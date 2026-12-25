// Finds the numbers, dates and names on a receipt's text that could be its
// total, its date and its vendor. two pans does this itself, so a model is only
// ever asked to pick among options two pans found, never to invent a number.
// Works on text that has already been redacted.

import { DateTime } from "luxon";

export interface Candidate {
  /** The value two pans would use: a decimal amount ("57.09"), an ISO date, or a name. */
  value: string;
  /** What the model is shown: the value and where it came from. */
  label: string;
}

export interface ReceiptCandidates {
  totals: Candidate[];
  dates: Candidate[];
  vendors: Candidate[];
}

const MAX_TOTALS = 8;
const MAX_DATES = 6;
const MAX_VENDORS = 5;

// Words near the amount actually paid. Lines with these come first.
const TOTAL_WORDS = /\b(grand\s+total|total|amount\s+due|balance\s+due|amount\s+paid|charged|paid|visa|mastercard|amex|debit|credit|card)\b/i;
const NOT_TOTAL = /\b(sub\s*-?\s*total|tax|tip\s+suggest|change|savings|you\s+saved|discount)\b/i;
// 1,234.56 / 1234.56 / $57.09, with two decimals. Whole numbers are too often quantities or street numbers.
const AMOUNT = /(?<![\d.,])-?[$€£]?\s?((?:\d{1,3}(?:,\d{3})+|\d{1,7})\.\d{2})(?![\d%])(?!\s%)/g;

const HAS_AMOUNT = new RegExp(AMOUNT.source);

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH_NAME = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const ISO = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const NUMERIC = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g;
const NAMED_MDY = new RegExp(`\\b${MONTH_NAME}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi");
const NAMED_DMY = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_NAME}\\.?,?\\s+(\\d{4})\\b`, "gi");

const NOT_VENDOR = /\b(receipt|invoice|order|date|time|thank|welcome|cashier|server|table|guest|subtotal|total|tax|visa|mastercard|card|change|store\s*#|tel|phone|www\.|http)\b|\[phone\]|\[email\]/i;

export interface CandidateOptions {
  /** Today in the business's time zone, as an ISO date. Dates after tomorrow are dropped. */
  today: string;
  /** Read 03/11/2026 as March 11 (true, the US way) before November 3. Both are offered either way. */
  monthFirst: boolean;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const short = (s: string) => (s.length > 70 ? `${s.slice(0, 67)}...` : s);

export function receiptCandidates(text: string, opts: CandidateOptions): ReceiptCandidates {
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean);
  return { totals: totals(lines), dates: dates(lines, opts), vendors: vendors(lines) };
}

function totals(lines: string[]): Candidate[] {
  const found: { value: string; line: string; rank: number; n: number }[] = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(AMOUNT)) {
      const value = m[1]!.replace(/,/g, "");
      const n = Number(value);
      if (!(n > 0)) continue;
      // Total-like lines first, then the later lines of the receipt (totals sit near the bottom).
      const rank = (TOTAL_WORDS.test(line) && !NOT_TOTAL.test(line) ? 0 : NOT_TOTAL.test(line) ? 2 : 1) * 10_000 - i;
      found.push({ value, line, rank, n });
    }
  });
  found.sort((a, b) => a.rank - b.rank || b.n - a.n);
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const f of found) {
    if (seen.has(f.value)) continue;
    seen.add(f.value);
    out.push({ value: f.value, label: `${f.value}, on the line "${short(f.line)}"` });
    if (out.length === MAX_TOTALS) break;
  }
  return out;
}

function isoDate(y: number, m: number, d: number): string | null {
  const dt = DateTime.fromObject({ year: y, month: m, day: d });
  return dt.isValid ? dt.toISODate() : null;
}

function dates(lines: string[], opts: CandidateOptions): Candidate[] {
  const today = DateTime.fromISO(opts.today);
  const latest = today.plus({ days: 1 });
  const earliest = today.minus({ years: 3 });
  const out: Candidate[] = [];
  const add = (iso: string | null, written: string, how?: string) => {
    if (!iso || out.some((c) => c.value === iso)) return;
    const dt = DateTime.fromISO(iso);
    if (dt > latest || dt < earliest) return;
    out.push({ value: iso, label: `${iso}, written "${written}"${how ? `, read as ${how}` : ""}` });
  };
  const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  for (const line of lines) {
    for (const m of line.matchAll(ISO)) add(isoDate(Number(m[1]), Number(m[2]), Number(m[3])), m[0]);
    for (const m of line.matchAll(NAMED_MDY)) add(isoDate(year(m[3]!), MONTHS[m[1]!.slice(0, 3).toLowerCase()]!, Number(m[2])), m[0]);
    for (const m of line.matchAll(NAMED_DMY)) add(isoDate(year(m[3]!), MONTHS[m[2]!.slice(0, 3).toLowerCase()]!, Number(m[1])), m[0]);
    for (const m of line.matchAll(NUMERIC)) {
      const a = Number(m[1]), b = Number(m[2]), y = year(m[3]!);
      const mdy = isoDate(y, a, b), dmy = isoDate(y, b, a);
      const order = opts.monthFirst ? [[mdy, "month/day"], [dmy, "day/month"]] : [[dmy, "day/month"], [mdy, "month/day"]];
      const both = mdy && dmy && mdy !== dmy;
      for (const [iso, how] of order) add(iso!, m[0], both ? how! : undefined);
    }
    if (out.length >= MAX_DATES) break;
  }
  return out.slice(0, MAX_DATES);
}

function vendors(lines: string[]): Candidate[] {
  const out: Candidate[] = [];
  // The business name is nearly always printed at the top.
  for (const line of lines.slice(0, 8)) {
    const name = line.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.)&']+$/gu, "");
    const letters = (name.match(/\p{L}/gu) ?? []).length;
    if (letters < 3 || name.length > 60) continue;
    if (/^\d/.test(name)) continue; // a street address
    if (NOT_VENDOR.test(name) || HAS_AMOUNT.test(name)) continue;
    if (/\b[A-Z]{2}\s+\d{5}\b/.test(name)) continue; // city, state and ZIP
    if (out.some((c) => c.value.toLowerCase() === name.toLowerCase())) continue;
    out.push({ value: name, label: name });
    if (out.length === MAX_VENDORS) break;
  }
  return out;
}

/** Compares vendor names the way people write them: case, punctuation and "Inc"/"LLC"/"Co" don't matter. */
export function sameVendor(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/\b(inc|llc|ltd|co|corp|company|the)\b/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
  const x = norm(a), y = norm(b);
  return x.length > 0 && x === y;
}
