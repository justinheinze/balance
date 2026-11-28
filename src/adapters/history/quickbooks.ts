// Reads QuickBooks "Transaction Detail by Account" (or General Ledger) report
// exports saved as CSV, from QuickBooks Online or Desktop. QuickBooks has no
// QIF export, and this report is the one that carries every transaction with
// its category.
//
// The layout: a few title rows, a header row (Date, Transaction Type, Num,
// Name, Memo/Description, Split or Distribution account, Amount, Balance),
// then one section per account: a row naming the account, its transactions,
// and a "Total for <account>" row. "Split" names the other side of each
// transaction: a category, another account (a transfer), or "-Split-".
//
// Which way money moved is read from the transaction type where it says
// (a Deposit is money in, an Expense or Check is money out). Each section's
// sign convention is learned from those rows, so a credit card section that
// shows charges as positive amounts still comes out right, and types that
// don't say (transfers, journal entries) follow the section's convention.

import Papa from "papaparse";
import type { HistoryAccountType } from "@/core/history";

export interface QbTransaction {
  account: { name: string; type: HistoryAccountType };
  date: string;
  /** Signed: + money in to this account, - money out. */
  amount: number;
  /** The amount as written, for error messages. */
  raw: string;
  type?: string;
  number?: string;
  name?: string;
  memo?: string;
  category?: string;
  transferAccount?: string;
}

const MONEY_IN = /^(deposit|sales receipt|payment|receive payment|credit card credit|bank deposit|customer deposit)$/i;
const MONEY_OUT = /^(expense|check|bill payment|bill payment \(check\)|bill payment \(credit card\)|credit card expense|credit card charge|cash expense|purchase|refund receipt|paycheck|liability check|sales tax payment)$/i;

const cell = (row: string[], i: number | undefined) => (i === undefined ? "" : (row[i] ?? "").trim());

function headerIndex(rows: string[][]) {
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const cells = rows[r]!.map((c) => c.trim().toLowerCase());
    const at = (...names: string[]) => {
      const i = cells.findIndex((c) => names.includes(c));
      return i < 0 ? undefined : i;
    };
    const date = at("date");
    const amount = at("amount");
    const split = at("split", "distribution account", "split account");
    if (date !== undefined && amount !== undefined && split !== undefined) {
      return {
        row: r, date, amount, split,
        type: at("transaction type", "type"), num: at("num", "no.", "number"), name: at("name", "payee"),
        memo: at("memo/description", "memo", "description"),
      };
    }
  }
  return null;
}

export function looksLikeQuickBooks(text: string): boolean {
  const head = Papa.parse<string[]>(text.replace(/^﻿/, "").split(/\r?\n/).slice(0, 30).join("\n"), { skipEmptyLines: true }).data;
  return headerIndex(head) !== null;
}

function accountType(name: string): HistoryAccountType {
  const n = name.toLowerCase();
  if (/card|visa|master|amex|american express|discover/.test(n)) return "credit_card";
  if (/saving|money market/.test(n)) return "savings";
  if (/checking|bank|operating|cash management/.test(n)) return "checking";
  if (/petty cash|^cash\b/.test(n)) return "cash_drawer";
  // Income, expense and other accounts: left out unless the person picks them.
  return "other";
}

export function parseQuickBooks(text: string, parseAmount: (raw: string) => number): QbTransaction[] {
  const rows = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: true }).data;
  const h = headerIndex(rows);
  if (!h) return [];
  const sections = new Set<string>();
  const found: (Omit<QbTransaction, "amount" | "category" | "transferAccount"> & { written: number; split: string; direction?: 1 | -1 })[] = [];
  let account: string | null = null;

  for (const row of rows.slice(h.row + 1)) {
    const date = cell(row, h.date);
    const amount = cell(row, h.amount);
    if (!date) {
      const label = row.map((c) => c.trim()).find(Boolean) ?? "";
      if (/^total\b/i.test(label) || label === "") account = /^total for/i.test(label) ? null : account;
      else if (!amount) {
        account = label.replace(/\s+\(\d+\)$/, "").trim(); // "Checking (1234)" keeps its name, not the number
        sections.add(account.toLowerCase());
      }
      continue;
    }
    if (!account || !amount) continue;
    const type = cell(row, h.type) || undefined;
    found.push({
      account: { name: account, type: accountType(account) },
      date, raw: amount, written: parseAmount(amount), type,
      number: cell(row, h.num) || undefined, name: cell(row, h.name) || undefined, memo: cell(row, h.memo) || undefined,
      split: cell(row, h.split),
      direction: type && MONEY_IN.test(type) ? 1 : type && MONEY_OUT.test(type) ? -1 : undefined,
    });
  }

  // Per section: does a positive amount mean money in (1) or money out (-1)?
  const votes = new Map<string, number>();
  for (const t of found) {
    if (t.direction && t.written) votes.set(t.account.name, (votes.get(t.account.name) ?? 0) + Math.sign(t.written) * t.direction);
  }
  return found.map(({ written, split, direction, ...t }) => {
    const convention = (votes.get(t.account.name) ?? 0) < 0 ? -1 : 1;
    const amount = direction ? direction * Math.abs(written) : convention * written;
    const other = split.replace(/\s+\(\d+\)$/, "").trim();
    // Only a bank, card or cash account in the file makes it a transfer; a category section doesn't.
    const isTransfer = other !== "" && sections.has(other.toLowerCase()) && accountType(other) !== "other";
    return {
      ...t,
      amount,
      ...(isTransfer ? { transferAccount: other } : other && !/^-?split-?$/i.test(other) ? { category: other } : {}),
    };
  });
}
