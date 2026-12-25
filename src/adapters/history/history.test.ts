import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { Connection, UploadedFile } from "@/core/adapter";
import { HistoryEntry, recordHistory, summarizeHistory, guessChoice, type CategoryOption, type HistorySettings } from "@/core/history";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { manualAdapter } from "../manual";
import { app, closePools, counts, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { historyAdapter } from "./index";

const file = (name: string): UploadedFile => ({ name, text: fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8") });
const FILES = ["Business Checking.qif", "Business Visa.qif", "statement.ofx"];
const biz = { businessId: "00000000-0000-4000-8000-00000000b12e", currency: "USD", timeZone: "America/Chicago" };
const scratch = (settings: Record<string, unknown> = {}): Connection => ({ id: "00000000-0000-4000-8000-0000000000c0", businessId: biz.businessId, adapterKey: "history", settings, syncCursor: null });

async function entries(name: string, settings?: Record<string, unknown>) {
  const inputs = await historyAdapter.parseFile!(file(name), scratch(settings), biz);
  return { inputs, entries: inputs.map((i) => HistoryEntry.parse(i.payload)) };
}

/** Reads the files once to learn their accounts, makes a two pans account for each, then uploads them for real. */
async function uploadAll(env: FixtureEnv, categoryMap: HistorySettings["categoryMap"] = {}) {
  const keys = new Set<string>();
  for (const f of FILES) for (const e of (await entries(f)).entries) keys.add(e.account.key);
  const accountMap: Record<string, string> = {};
  for (const k of keys) accountMap[k] = await env.makeAccount(k.slice(0, 40), "0000");
  const connection = await env.makeConnection("History", { accountMap, categoryMap });
  const batches = [];
  for (const f of FILES) batches.push({ connection, inputs: await historyAdapter.parseFile!(file(f), connection, env.biz) });
  return batches;
}

runAdapterContract({
  adapter: historyAdapter,
  fixture: (env) => uploadAll(env),
  snapshotFile: path.join(__dirname, "fixtures", "expected.json"),
});

describe("reading QIF and OFX files", () => {
  it("reads a single-account export, naming the account after the file", async () => {
    const { entries: es } = await entries("Business Checking.qif");
    expect(es.every((e) => e.account.key === "qif:business checking" && e.account.type === "checking")).toBe(true);
    expect(es[0]).toMatchObject({ postedOn: "2024-01-03", amountMinor: -8412, payee: "Example Phone Co (fake)", memo: "January bill", category: "Bills:Telephone" });
  });

  it("leaves out the opening balance and says so", async () => {
    const { entries: es } = await entries("Business Checking.qif");
    expect(es.some((e) => e.payee === "Opening balance")).toBe(false);
    expect(historyAdapter.fileNotes!(file("Business Checking.qif"))).toEqual(["The opening balance was left out, since no money moved."]);
  });

  it("keeps splits and transfers", async () => {
    const { entries: es } = await entries("Business Checking.qif");
    expect(es.find((e) => e.payee?.startsWith("Sample Warehouse"))!.splits).toEqual([
      { category: "Supplies", memo: "Oils and lotions", amountMinor: -12040 },
      { category: "Groceries", amountMinor: -4200 },
    ]);
    expect(es.find((e) => e.payee === "Payment to card")).toMatchObject({ transferAccount: "Business Visa", category: undefined });
  });

  it("masks long numbers and keeps identical lines apart", async () => {
    const { inputs, entries: es } = await entries("Business Checking.qif");
    expect(es.find((e) => e.payee?.startsWith("Unknown"))!.payee).toBe("Unknown merchant ••••7890");
    expect(JSON.stringify(inputs.map((i) => i.payload))).not.toMatch(/\d{8,}/);
    const fees = inputs.filter((i) => (i.payload as HistoryEntry).payee === "Monthly service charge");
    expect(fees).toHaveLength(2);
    expect(new Set(fees.map((f) => f.externalId)).size).toBe(2);
    // The same file again gives the same ids, so nothing is imported twice.
    expect((await entries("Business Checking.qif")).inputs.map((i) => i.externalId)).toEqual(inputs.map((i) => i.externalId));
  });

  it("reads multi-account files with day-first dates, apostrophe years and decimal commas", async () => {
    const { entries: es } = await entries("quicken-all-accounts.qif");
    expect(es.map((e) => [e.account.name, e.postedOn, e.amountMinor, e.category])).toEqual([
      ["Operating Account", "2025-03-02", -123456, "Rent"],
      ["Operating Account", "2025-02-14", 200000, "Sales"],
    ]);
    expect(historyAdapter.fileNotes!(file("quicken-all-accounts.qif"))).toEqual(["1 investment transaction left out. two pans doesn't track investments."]);
  });

  it("follows the date order the person picks", async () => {
    const qif = { name: "x.qif", text: "!Type:Bank\nD03/04/2025\nT-1.00\nPX\n^\n" };
    const read = (dateOrder: string) => historyAdapter.parseFile!(qif, scratch({ dateOrder }), biz).then((i) => (i[0]!.payload as HistoryEntry).postedOn);
    expect(await read("auto")).toBe("2025-03-04");
    expect(await read("dmy")).toBe("2025-04-03");
  });

  it("reads OFX statements without keeping the account number", async () => {
    const { inputs, entries: es } = await entries("statement.ofx");
    expect(es.map((e) => [e.account.name, e.account.type, e.postedOn, e.amountMinor, e.payee ?? null, e.number ?? null])).toEqual([
      ["Example Bank checking ending 5678", "checking", "2025-02-03", -4210, "Sample Laundry Service", null],
      ["Example Bank checking ending 5678", "checking", "2025-02-05", 21000, "Example transfer from client", null],
      ["Example Bank checking ending 5678", "checking", "2025-02-10", -7500, null, "2044"],
    ]);
    expect(JSON.stringify(inputs)).not.toContain("12345678");
    expect(inputs.every((i) => i.externalId.startsWith("ofx:"))).toBe(true);
  });

  it("reads a QuickBooks Transaction Detail by Account export", async () => {
    const { entries: es } = await entries("quickbooks-transaction-detail.csv");
    expect(es.map((e) => [e.account.name, e.account.type, e.postedOn, e.amountMinor, e.category ?? null, e.transferAccount ?? null])).toEqual([
      ["Business Checking", "checking", "2025-01-03", 120000, "Services:Massage", null],
      ["Business Checking", "checking", "2025-01-06", -8412, "Utilities:Phone", null],
      ["Business Checking", "checking", "2025-01-10", -30000, null, "Business Card"],
      ["Business Checking", "checking", "2025-01-15", -16240, null, null],
      ["Business Checking", "checking", "2025-01-20", -50000, "Owner's Draw", null],
      // The card section shows charges as positive amounts; two pans reads them as money out.
      ["Business Card", "credit_card", "2025-01-04", -4900, "Software", null],
      ["Business Card", "credit_card", "2025-01-10", 30000, null, "Business Checking"],
      ["Business Card", "credit_card", "2025-01-18", -1234, "Interest Paid", null],
      // Category sections are listed as "other" accounts, which the screen leaves out by default.
      ["Utilities:Phone", "other", "2025-01-06", -8412, null, "Business Checking"],
    ]);
    expect(es[0]).toMatchObject({ payee: "Sample Client (fake)", memo: "Massage session" });
    expect(es[1]!.number).toBe("1043");
  });

  it("refuses files that aren't QIF or OFX", async () => {
    await expect(historyAdapter.parseFile!({ name: "notes.txt", text: "Date,Amount\n1/1/2025,5" }, scratch(), biz)).rejects.toThrow(/isn't a file two pans can read here/);
  });
});

describe("matching categories", () => {
  const options: CategoryOption[] = [
    { id: "00000000-0000-4000-8000-000000000001", name: "Massage services", type: "income" },
    { id: "00000000-0000-4000-8000-000000000002", name: "Other income", type: "income" },
    { id: "00000000-0000-4000-8000-000000000003", name: "Phone and internet", type: "expense" },
    { id: "00000000-0000-4000-8000-000000000004", name: "Utilities", type: "expense" },
    { id: "00000000-0000-4000-8000-000000000005", name: "Rent", type: "expense" },
    { id: "00000000-0000-4000-8000-000000000010", name: "Office supplies", type: "expense" },
    { id: "00000000-0000-4000-8000-000000000006", name: "Treatment supplies (oils, lotions)", type: "expense" },
    { id: "00000000-0000-4000-8000-000000000007", name: "Bank fees", type: "expense" },
    { id: "00000000-0000-4000-8000-000000000008", name: "Vehicle expenses", type: "expense" },
    { id: "00000000-0000-4000-8000-000000000009", name: "Software and subscriptions", type: "expense" },
  ];
  const id = (name: string) => `cat:${options.find((o) => o.name === name)!.id}`;

  it("guesses from common names and leaves the rest for the person", async () => {
    const all = [];
    for (const f of FILES) all.push(...(await entries(f)).entries);
    const guesses = Object.fromEntries(summarizeHistory(all).categories.map((c) => [c.label, guessChoice(c, options)]));
    expect(guesses).toEqual({
      "Automobile:Gasoline": id("Vehicle expenses"),
      "Bank Charges:Service Fees": id("Bank fees"),
      "Bills:Electricity": id("Utilities"),
      "Bills:Telephone": id("Phone and internet"),
      "Business Income:Massage Sessions": id("Massage services"),
      "Computer:Software": id("Software and subscriptions"),
      Groceries: "not_business",
      "No category": "leave",
      Rent: id("Rent"),
      Supplies: id("Treatment supplies (oils, lotions)"),
      "Transfer: Business Checking": "transfer",
      "Transfer: Business Visa": "transfer",
      "Transfer: Personal Checking": "transfer",
    });
  });

  it("leaves look-alike and two-way names for the person instead of guessing", () => {
    const guess = (label: string, money: "in" | "out" = "out") =>
      guessChoice({ key: `c:${label.toLowerCase()}`, label, transfer: false, rows: 1, inMinor: money === "in" ? 100 : 0, outMinor: money === "out" ? 100 : 0 }, options);
    // "miscellaneous" holds "cell", "homeowner" holds "owner", "withdrawal" holds "draw".
    expect(guess("Miscellaneous")).toBe("leave");
    expect(guess("Insurance:Homeowner's/Renter's")).toBe("leave");
    expect(guess("Cash Withdrawal")).toBe("leave");
    expect(guess("Bills:Cell Phone")).toBe(id("Phone and internet"));
    expect(guess("Owner Draw")).toBe("owner_draw");
    // Personal in most homes, deductible in some businesses: not ours to pick.
    expect(guess("Meals & Entertainment")).toBe("leave");
    expect(guess("Home Repair")).toBe("leave");
    expect(guess("Client Gifts")).toBe("leave");
    expect(guess("Gifts")).toBe("not_business");
    expect(guess("Gift Certificates", "in")).toBe("leave");
    expect(guess("Other Income:Gifts Received", "in")).toBe("not_business");
  });

  it("summarizes accounts and categories", async () => {
    const s = summarizeHistory((await entries("Business Checking.qif")).entries);
    expect(s.accounts).toEqual([{ key: "qif:business checking", name: "Business Checking", type: "checking", rows: 11, firstOn: "2024-01-03", lastOn: "2024-01-31" }]);
    expect(s.categories.find((c) => c.label === "Groceries")).toMatchObject({ rows: 2, outMinor: 7700, inMinor: 0 });
  });
});

describe.skipIf(!hasDb)("recording history in the books", () => {
  afterAll(closePools);

  it("records mapped lines, sets aside transfers and personal spending, and leaves the rest in the inbox", async () => {
    const b = await newBusiness();
    const ledger = new Ledger(app());
    const actor: Actor = { userId: b.ownerUserId, businessId: b.businessId };
    const cat = async (name: string) =>
      `cat:${(await owner().query("SELECT id FROM categories WHERE business_id = $1 AND name = $2", [b.businessId, name])).rows[0].id}` as const;
    const categoryMap: HistorySettings["categoryMap"] = {
      "c:bills:telephone": await cat("Phone and internet"),
      "c:rent": await cat("Rent"),
      "c:business income:massage sessions": await cat("Massage services"),
      "c:supplies": await cat("Treatment supplies (oils, lotions)"),
      "c:groceries": "not_business",
      "c:bank charges:service fees": await cat("Bank fees"),
      "t:personal checking": "owner_draw",
      "c:computer:software": await cat("Software and subscriptions"),
    };
    const env: FixtureEnv = {
      biz: b, actor,
      makeConnection: (name, settings) => ledger.createConnection(actor, "history", name, settings),
      makeAccount: (nickname) => ledger.createAccount(actor, { type: "checking", nickname }),
    };
    const batches = await uploadAll(env, categoryMap);
    for (const batch of batches) expect((await ledger.ingest(actor, historyAdapter, batch.connection, batch.inputs)).failed).toEqual([]);
    const connection = batches[0]!.connection as { id: string; settings: unknown };
    const deps = { ledger, entry: { adapter: manualAdapter, connection: manualConnection(b.businessId) } };

    // Small batches, to check that continuing from `next` covers every line once.
    const total = { checked: 0, expenses: 0, payments: 0, setAside: 0, left: 0 };
    let next: string | null = null;
    do {
      const p = await ledger.tx(actor, (db) => recordHistory(db, deps, actor, connection, next, 4));
      for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += p[k];
      next = p.next;
    } while (next);
    // 17 lines: phone, rent, 2 bank fees and software are expenses (5), the session is a payment,
    // the transfers both ways (2) plus owner pay and coffee are set aside (4), and the split,
    // unknown merchant, electricity, gas and the 3 OFX lines stay for a person.
    expect(total).toEqual({ checked: 17, expenses: 5, payments: 1, setAside: 4, left: 7 });

    const c = await counts(b.businessId);
    expect(c.bank_transactions).toBe(17);
    expect(c.expenses).toBe(5);
    expect(c.payments).toBe(1);
    const { rows } = await owner().query(
      `SELECT p.display_name FROM expenses e JOIN parties p ON p.id = e.vendor_party_id
        WHERE e.business_id = $1 ORDER BY p.display_name`, [b.businessId]);
    expect(rows.map((r) => r.display_name)).toContain("Example Phone Co (fake)");
    // Each expense keeps what the other program called it.
    const memos = (await owner().query("SELECT memo FROM expenses WHERE business_id = $1", [b.businessId])).rows.map((r) => r.memo);
    expect(memos).toContain("Imported as: Bills:Telephone");
    expect(memos.every((m) => /^Imported as: /.test(m))).toBe(true);

    // Running it again changes nothing: matched and set-aside lines aren't open any more.
    const again = await ledger.tx(actor, (db) => recordHistory(db, deps, actor, connection, null));
    expect(again).toMatchObject({ checked: 7, expenses: 0, payments: 0, setAside: 0, left: 7 });
  });
});
