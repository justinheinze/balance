// History from other programs: QIF files (Microsoft Money, Quicken and most
// older personal finance programs), QuickBooks report exports (CSV) and
// OFX/QFX statement downloads. Each
// transaction becomes one raw event whose payload is a HistoryEntry, and
// normalizes to one bank line in the account the person picked. What each
// line then becomes (an expense, a client payment, a transfer set aside) is
// decided from the person's category choices in src/core/history.ts.
//
// One history connection per business holds those choices. Its source is
// "history:<connection id>".
//
// External ids: OFX lines use the bank's own id (hashed). QIF has no ids, so a
// line is a hash of its account and fields plus how many identical lines came
// before it in the file, as the CSV import does. The same export uploaded
// again adds nothing; a line edited in the old program and exported again
// comes in as a new line.

import { createHash } from "node:crypto";
import { z } from "zod";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput, UploadedFile } from "@/core/adapter";
import { AdapterInputError } from "@/core/adapter";
import type { CanonicalRecord } from "@/core/canonical";
import { HistoryEntry, HistorySettings } from "@/core/history";
import { maskDigits } from "@/core/mask";
import { detectDateOrder, detectDecimal, parseQif, parseQifAmount, parseQifDate, type DateOrder } from "./qif";
import { looksLikeOfx, parseOfx } from "./ofx";
import { looksLikeQuickBooks, parseQuickBooks } from "./quickbooks";

const MAX_ROWS = 50000;
const ConnSettings = HistorySettings.extend({ dateOrder: z.enum(["auto", "mdy", "dmy", "ymd"]).default("auto") });

export const HISTORY_PROGRAMS = [
  {
    key: "money",
    label: "Microsoft Money",
    howToExport:
      "In Money, choose File, then Export, then Loose QIF. Export each account to its own file and name the file after the account. Money can't export loan or investment accounts.",
  },
  {
    key: "quicken",
    label: "Quicken",
    howToExport:
      "In Quicken, choose File, then Export, then QIF File. Pick All Accounts (or one account) and include Transactions. If your version can't export QIF, download OFX or QFX files from your bank instead.",
  },
  {
    key: "quickbooks",
    label: "QuickBooks",
    howToExport:
      "QuickBooks has no QIF export, so use a report. In QuickBooks Online, open Reports, then Transaction Detail by Account. Set the dates to cover all your history, filter the accounts to your bank and credit card accounts, run it, and export it to CSV (or to Excel, then save it as CSV). In QuickBooks Desktop, use Reports, Accountant and Taxes, Transaction Detail by Account, and export it to a CSV file.",
  },
] as const;

export function sourceFor(connection: Connection): string {
  if (!connection.id) throw new AdapterInputError("History imports need a saved connection");
  return `history:${connection.id}`;
}

const short = (v: string | undefined, max = 200) => {
  const t = v ? maskDigits(v.replace(/\s+/g, " ").trim()).slice(0, max).trim() : "";
  return t || undefined;
};
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

function dateOrderOf(connection: Connection, raws: string[]): DateOrder {
  const set = ConnSettings.safeParse(connection.settings ?? {});
  const chosen = set.success ? set.data.dateOrder : "auto";
  return chosen === "auto" ? detectDateOrder(raws) : chosen;
}

function fromQif(file: UploadedFile, connection: Connection, business: BusinessContext): HistoryEntry[] {
  const parsed = parseQif(file.text, file.name);
  const txs = parsed.transactions;
  const order = dateOrderOf(connection, txs.map((t) => t.date));
  const decimal = detectDecimal(txs.flatMap((t) => [t.amount, ...t.splits.map((s) => s.amount)]));
  return txs.map((t) => {
    const postedOn = parseQifDate(t.date, order);
    if (!postedOn) throw new AdapterInputError(`Transaction ${t.n} in ${file.name} has a date two pans can't read: "${t.date}"`);
    const name = short(t.account.name, 120) ?? "Imported account";
    return HistoryEntry.parse({
      account: { key: `qif:${name.toLowerCase()}`, name, type: t.account.type },
      postedOn,
      amountMinor: parseQifAmount(t.amount || "0", business.currency, decimal),
      payee: short(t.payee),
      memo: short(t.memo),
      number: short(t.number, 20),
      category: short(t.category),
      transferAccount: short(t.transferAccount),
      splits: t.splits.map((s) => ({
        category: short(s.category),
        transferAccount: short(s.transferAccount),
        memo: short(s.memo),
        amountMinor: parseQifAmount(s.amount, business.currency, decimal),
      })),
    });
  });
}

function fromQuickBooks(file: UploadedFile, connection: Connection, business: BusinessContext): HistoryEntry[] {
  const txs = parseQuickBooks(file.text, (raw) => parseQifAmount(raw, business.currency, "."));
  const order = dateOrderOf(connection, txs.map((t) => t.date));
  return txs.map((t, i) => {
    const postedOn = parseQifDate(t.date, order);
    if (!postedOn) throw new AdapterInputError(`Transaction ${i + 1} in ${file.name} has a date two pans can't read: "${t.date}"`);
    const name = short(t.account.name, 120) ?? "Imported account";
    return HistoryEntry.parse({
      account: { key: `qb:${name.toLowerCase()}`, name, type: t.account.type },
      postedOn,
      amountMinor: t.amount,
      payee: short(t.name),
      memo: short(t.memo),
      number: short(t.number, 20),
      category: short(t.category),
      transferAccount: short(t.transferAccount),
      splits: [],
    });
  });
}

function readFile(file: UploadedFile, connection: Connection, business: BusinessContext): { entry: HistoryEntry; id?: string }[] {
  if (looksLikeOfx(file.text)) {
    return parseOfx(file.text).map((t) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date)) throw new AdapterInputError(`A line in ${file.name} has a date two pans can't read: "${t.date}"`);
      return {
        id: t.fitId ? `ofx:${hash([t.account.key, t.fitId])}` : undefined,
        entry: HistoryEntry.parse({
          account: t.account,
          postedOn: t.date,
          amountMinor: parseQifAmount(t.amount || "0", business.currency, "."),
          payee: short(t.name),
          memo: short(t.memo),
          number: short(t.number, 20),
          splits: [],
        }),
      };
    });
  }
  if (looksLikeQuickBooks(file.text)) return fromQuickBooks(file, connection, business).map((entry) => ({ entry }));
  if (!/^\s*!(type|account|option)/im.test(file.text)) {
    throw new AdapterInputError(
      `${file.name} isn't a file two pans can read here. Use QIF from the program, OFX or QFX from your bank, or a QuickBooks Transaction Detail by Account report saved as CSV. Other spreadsheets go through Import a file.`,
    );
  }
  return fromQif(file, connection, business).map((entry) => ({ entry }));
}

function description(e: HistoryEntry): string {
  const words = [e.payee, e.memo].filter(Boolean).join(" · ");
  const d = words || (e.number ? `Check ${e.number}` : e.category ?? (e.transferAccount ? `Transfer: ${e.transferAccount}` : "(no description)"));
  return maskDigits(d).slice(0, 500);
}

export const historyAdapter: Adapter = {
  key: "history",
  displayName: "History from another program",
  docsPage: "history",
  capabilities: ["bank_transactions"],
  history: { programs: HISTORY_PROGRAMS, fileTypes: [".qif", ".ofx", ".qfx", ".csv"] },

  async connect() {
    return {}; // choices are saved when the person confirms the first file
  },
  async sync() {
    return { events: [], nextCursor: null }; // files are uploaded, never pulled
  },

  async parseFile(file: UploadedFile, connection: Connection, business: BusinessContext): Promise<RawEventInput[]> {
    const source = sourceFor(connection);
    const read = readFile(file, connection, business);
    if (read.length > MAX_ROWS) throw new AdapterInputError(`${file.name} has more than ${MAX_ROWS} transactions; export it in parts`);
    const seen = new Map<string, number>();
    return read.map(({ entry, id }) => {
      let externalId = id;
      if (!externalId) {
        const h = hash(entry);
        const n = (seen.get(h) ?? 0) + 1;
        seen.set(h, n);
        externalId = `qif:${h}:${n}`;
      }
      return { source, externalId, payload: entry };
    });
  },

  fileNotes(file: UploadedFile): string[] {
    if (looksLikeQuickBooks(file.text)) return ["Accounts that aren't bank or card accounts are left out unless you pick them. Transactions marked -Split- in QuickBooks wait in the inbox."];
    if (looksLikeOfx(file.text)) return ["Bank statement files have no categories, so these lines wait in the inbox to be sorted."];
    const { skipped } = parseQif(file.text, file.name);
    const notes: string[] = [];
    if (skipped.investment) notes.push(`${skipped.investment} investment transaction${skipped.investment === 1 ? "" : "s"} left out. two pans doesn't track investments.`);
    if (skipped.openingBalances) notes.push(`${skipped.openingBalances === 1 ? "The opening balance was" : `${skipped.openingBalances} opening balances were`} left out, since no money moved.`);
    return notes;
  },

  normalize(raw: RawEvent, ctx): CanonicalRecord[] {
    const e = HistoryEntry.parse(raw.payload);
    if (e.amountMinor === 0) return [];
    const settings = ConnSettings.parse(ctx.connection.settings ?? {});
    const accountId = settings.accountMap[e.account.key];
    if (!accountId) throw new AdapterInputError(`Choose a two pans account for ${e.account.name}`);
    return [{ type: "bank_transaction", externalId: raw.externalId, accountId, postedOn: e.postedOn, amountMinor: e.amountMinor, description: description(e) }];
  },

  async disconnect() {},
};
