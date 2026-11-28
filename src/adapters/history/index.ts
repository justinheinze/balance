// History from other programs: QIF files (Microsoft Money, Quicken and most
// older personal finance programs) and OFX/QFX statement downloads. Each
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
    if (!postedOn) throw new AdapterInputError(`Transaction ${t.n} in ${file.name} has a date Balance can't read: "${t.date}"`);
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

function readFile(file: UploadedFile, connection: Connection, business: BusinessContext): { entry: HistoryEntry; id?: string }[] {
  if (looksLikeOfx(file.text)) {
    return parseOfx(file.text).map((t) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date)) throw new AdapterInputError(`A line in ${file.name} has a date Balance can't read: "${t.date}"`);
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
  if (!/^\s*!(type|account|option)/im.test(file.text)) {
    throw new AdapterInputError(`${file.name} isn't a QIF or OFX file. Export QIF from the program, or download OFX or QFX from your bank.`);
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
  capabilities: ["bank_transactions"],
  history: { programs: HISTORY_PROGRAMS, fileTypes: [".qif", ".ofx", ".qfx"] },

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
    if (looksLikeOfx(file.text)) return ["Bank statement files have no categories, so these lines wait in the inbox to be sorted."];
    const { skipped } = parseQif(file.text, file.name);
    const notes: string[] = [];
    if (skipped.investment) notes.push(`${skipped.investment} investment transaction${skipped.investment === 1 ? "" : "s"} left out. Balance doesn't track investments.`);
    if (skipped.openingBalances) notes.push(`${skipped.openingBalances === 1 ? "The opening balance was" : `${skipped.openingBalances} opening balances were`} left out, since no money moved.`);
    return notes;
  },

  normalize(raw: RawEvent, ctx): CanonicalRecord[] {
    const e = HistoryEntry.parse(raw.payload);
    if (e.amountMinor === 0) return [];
    const settings = ConnSettings.parse(ctx.connection.settings ?? {});
    const accountId = settings.accountMap[e.account.key];
    if (!accountId) throw new AdapterInputError(`Choose a Balance account for ${e.account.name}`);
    return [{ type: "bank_transaction", externalId: raw.externalId, accountId, postedOn: e.postedOn, amountMinor: e.amountMinor, description: description(e) }];
  },

  async disconnect() {},
};
