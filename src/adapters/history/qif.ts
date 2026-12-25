// Reads QIF (Quicken Interchange Format), the export format of Microsoft
// Money, Quicken and many older personal finance programs. A file is a list
// of records ended by "^", grouped under "!Type:" headers. Programs that
// export several accounts put an "!Account" record before each one.
//
// Only the fields bookkeeping needs are read: date (D), amount (T or U),
// payee (P), memo (M), check number (N), category (L) and splits (S, E, $).
// Addresses (A) are never read, so they never reach two pans.

import { DateTime } from "luxon";
import { AdapterInputError } from "@/core/adapter";
import type { HistoryAccountType } from "@/core/history";
import { parseAmount } from "@/core/money";

export type DateOrder = "mdy" | "dmy" | "ymd";

export interface QifSplit {
  category?: string;
  transferAccount?: string;
  memo?: string;
  amount: string;
}

export interface QifTransaction {
  /** Position in the file, from 1, for error messages. */
  n: number;
  account: { name: string; type: HistoryAccountType };
  date: string;
  amount: string;
  payee?: string;
  memo?: string;
  number?: string;
  category?: string;
  transferAccount?: string;
  splits: QifSplit[];
}

export interface QifFile {
  transactions: QifTransaction[];
  /** Records the file holds that aren't brought in. */
  skipped: { investment: number; openingBalances: number };
}

const TYPES: Record<string, HistoryAccountType | "investment"> = {
  bank: "checking", ccard: "credit_card", cash: "cash_drawer", "oth a": "other", "oth l": "other", invst: "investment",
};

function accountType(qifType: string, name: string): HistoryAccountType | "investment" | undefined {
  const t = TYPES[qifType.trim().toLowerCase()];
  return t === "checking" && /saving/i.test(name) ? "savings" : t;
}

/** "Bills:Telephone/Business" → category "Bills:Telephone"; "[Savings]" → a transfer to Savings. */
function category(raw: string | undefined): { category?: string; transferAccount?: string } {
  const v = (raw ?? "").trim();
  if (!v || v === "--Split--") return {};
  const transfer = /^\[([^\]]+)\]/.exec(v);
  if (transfer) return { transferAccount: transfer[1]!.trim() };
  const name = v.split("/")[0]!.trim();
  return name ? { category: name } : {};
}

const clean = (v: string | undefined) => {
  const t = (v ?? "").trim();
  return t ? t : undefined;
};

export function parseQif(text: string, fileName: string): QifFile {
  const fallbackName = fileName.replace(/\.[^.]*$/, "").trim() || "Imported account";
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  const out: QifFile = { transactions: [], skipped: { investment: 0, openingBalances: 0 } };

  let section = ""; // the current !Type, lowercased
  let inAccountRecord = false;
  let account: { name: string; qifType?: string } = { name: fallbackName };
  let fields: [string, string][] = [];
  let n = 0;

  const finish = () => {
    if (fields.length === 0) return;
    const record = fields;
    fields = [];
    if (inAccountRecord) {
      const name = clean(record.find(([k]) => k === "N")?.[1]);
      account = { name: name ?? fallbackName, qifType: record.find(([k]) => k === "T")?.[1] };
      return;
    }
    const type = accountType(section, account.name);
    if (type === undefined) return; // category lists, classes, memorized payees: not transactions
    if (type === "investment") return void out.skipped.investment++;

    const get = (k: string) => record.find(([key]) => key === k)?.[1];
    const splits: QifSplit[] = [];
    for (const [k, v] of record) {
      if (k === "S") splits.push({ ...category(v), amount: "" });
      else if (k === "E" && splits.length) splits.at(-1)!.memo = clean(v);
      else if (k === "$" && splits.length) splits.at(-1)!.amount = v.trim();
    }
    const tx: QifTransaction = {
      n: ++n,
      account: { name: account.name, type },
      date: (get("D") ?? "").trim(),
      amount: (get("T") ?? get("U") ?? "").trim(),
      payee: clean(get("P")),
      memo: clean(get("M")),
      number: clean(get("N")),
      ...category(get("L")),
      splits: splits.filter((s) => s.amount !== ""),
    };
    // The opening balance is a starting figure, not money that moved.
    const opening = /^opening balance$/i.test(tx.payee ?? "") &&
      (!tx.transferAccount || tx.transferAccount.toLowerCase() === account.name.toLowerCase());
    if (opening) return void out.skipped.openingBalances++;
    out.transactions.push(tx);
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line) continue;
    if (line.startsWith("!")) {
      finish();
      const header = line.toLowerCase();
      if (header === "!account") inAccountRecord = true;
      else if (header.startsWith("!type:")) {
        inAccountRecord = false;
        // A single-account export has no !Account record, so the file name stands for the account.
        section = header.slice(6).trim();
      }
      // !Option:AutoSwitch and !Clear:AutoSwitch only mark the account list.
      continue;
    }
    if (line === "^") {
      finish();
      continue;
    }
    fields.push([line[0]!, line.slice(1)]);
  }
  finish();
  return out;
}

// ---------------------------------------------------------------------------
// Dates and amounts. Programs write them the way the computer's region was
// set: 1/31/2005, 31/01/2005, 1/31'05 (the apostrophe means 2000s) or
// 2005-01-31. The order is worked out from the whole file.
// ---------------------------------------------------------------------------

function dateParts(raw: string): { a: number; b: number; c: number; apostrophe: boolean; yearFirst: boolean } | null {
  const apostrophe = raw.includes("'");
  const parts = raw.replace(/\s+/g, "").split(/[/'.-]/).filter(Boolean);
  if (parts.length !== 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  return { a: Number(parts[0]), b: Number(parts[1]), c: Number(parts[2]), apostrophe, yearFirst: parts[0]!.length === 4 };
}

export function detectDateOrder(raws: string[]): DateOrder {
  let dmy = false;
  for (const r of raws) {
    const p = dateParts(r);
    if (!p) continue;
    if (p.yearFirst) return "ymd";
    if (p.a > 12) dmy = true;
  }
  return dmy ? "dmy" : "mdy";
}

export function parseQifDate(raw: string, order: DateOrder): string | null {
  const p = dateParts(raw);
  if (!p) return null;
  let [month, day, year] = order === "ymd" ? [p.b, p.c, p.a] : order === "dmy" ? [p.b, p.a, p.c] : [p.a, p.b, p.c];
  if (year < 100) year = p.apostrophe ? 2000 + year : year < 50 ? 2000 + year : 1900 + year;
  const d = DateTime.fromObject({ year, month, day }, { zone: "UTC" });
  return d.isValid ? d.toISODate() : null;
}

export function detectDecimal(raws: string[]): "." | "," {
  if (raws.some((r) => /\.\d{1,2}$/.test(r.trim()))) return ".";
  if (raws.some((r) => /,\d{1,2}$/.test(r.trim()))) return ",";
  return ".";
}

export function parseQifAmount(raw: string, currency: string, decimal: "." | ","): number {
  try {
    return parseAmount(raw, currency, { decimalSeparator: decimal });
  } catch {
    throw new AdapterInputError(`Amount "${raw}" can't be read`);
  }
}
