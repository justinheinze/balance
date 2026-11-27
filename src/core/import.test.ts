import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getAdapter } from "@/adapters/registry";
import { bankMapping, paymentsMapping } from "@/adapters/csv/fixtures/mappings";
import type { Connection } from "./adapter";
import { importFile, previewFile } from "./import";
import { Ledger } from "./ledger";
import { app, closePools, counts, hasDb, newBusiness, owner } from "../../tests/helpers/db";

const file = (name: string) => ({ name, text: fs.readFileSync(path.join(__dirname, "../adapters/csv/fixtures", name), "utf8") });
const csv = getAdapter("csv");

describe.skipIf(!hasDb)("file import", () => {
  afterAll(closePools);

  async function setup() {
    const biz = await newBusiness();
    return { biz, actor: { userId: biz.ownerUserId, businessId: biz.businessId }, ledger: new Ledger(app()) };
  }
  const unsaved = (businessId: string, settings: object): Connection => ({ id: null, businessId, adapterKey: "csv", settings: settings as Record<string, unknown>, syncCursor: null });

  it("a preview reads every row and stores nothing", async () => {
    const { biz } = await setup();
    const p = await previewFile(csv, file("payments.csv"), unsaved(biz.businessId, paymentsMapping), biz);
    expect(p.problems).toEqual([]);
    expect(p.ready).toBe(p.rows);
    expect(p.samples[0]).toEqual({ line: 2, date: "2026-11-03", description: "Pat Example", amountMinor: 15098 });
    expect((await counts(biz.businessId)).raw_events).toBe(0);
  });

  it("a preview reports the lines a wrong column choice can't read", async () => {
    const { biz } = await setup();
    const p = await previewFile(csv, file("payments.csv"), unsaved(biz.businessId, { ...paymentsMapping, dateFormat: "YYYY-MM-DD" }), biz);
    expect(p.ready).toBe(0);
    expect(p.problems[0]).toEqual({ line: 2, error: 'Date "11/03/2026" does not match YYYY-MM-DD' });
  });

  it("importing the same file twice adds nothing the second time", async () => {
    const { biz, actor, ledger } = await setup();
    const conn = await ledger.createConnection(actor, "csv", "Payments export", paymentsMapping as Record<string, unknown>);
    const first = await importFile(ledger, actor, csv, file("payments.csv"), conn);
    expect(first).toMatchObject({ added: first.rows, alreadyImported: 0, problems: [] });
    const before = await counts(biz.businessId);
    const second = await importFile(ledger, actor, csv, file("payments.csv"), conn);
    expect(second).toMatchObject({ added: 0, alreadyImported: first.rows, problems: [] });
    expect(await counts(biz.businessId)).toEqual(before);
  });

  it("rows that failed are tried again on the next upload instead of being skipped", async () => {
    const { biz, actor, ledger } = await setup();
    const accountId = randomUUID(); // not created yet, so every row fails
    const conn = await ledger.createConnection(actor, "csv", "Checking", bankMapping(accountId) as Record<string, unknown>);
    const first = await importFile(ledger, actor, csv, file("bank.csv"), conn);
    expect(first.added).toBe(0);
    expect(first.problems.length).toBe(first.rows);
    expect(first.problems[0]!.line).toBe(2);

    await owner().query("INSERT INTO accounts (id, business_id, type, nickname, currency) VALUES ($1, $2, 'checking', 'Operating', 'USD')", [accountId, biz.businessId]);
    const second = await importFile(ledger, actor, csv, file("bank.csv"), conn);
    expect(second).toMatchObject({ added: first.rows, alreadyImported: 0, problems: [] });
    expect((await counts(biz.businessId)).bank_transactions).toBe(first.rows);
  });
});
