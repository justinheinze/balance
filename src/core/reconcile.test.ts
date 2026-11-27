import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { getAdapter } from "@/adapters/registry";
import { bankMapping, paymentsMapping, payoutsMapping } from "@/adapters/csv/fixtures/mappings";
import { manualAdapter } from "@/adapters/manual";
import { importFile } from "./import";
import { Ledger, manualConnection } from "./ledger";
import { depositDetail, listBankLines, listDeposits, matchBankLine, unmatchBankLine } from "./reconcile";
import { app, closePools, hasDb, newBusiness } from "../../tests/helpers/db";

const file = (name: string) => ({ name, text: fs.readFileSync(path.join(__dirname, "../adapters/csv/fixtures", name), "utf8") });
const csv = getAdapter("csv");

describe.skipIf(!hasDb)("deposits and bank lines", () => {
  afterAll(closePools);

  async function seeded() {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const accountId = await ledger.createAccount(actor, { type: "checking", nickname: "Operating" });
    for (const [name, f, mapping] of [
      ["Payments", "payments.csv", paymentsMapping], ["Deposits", "payouts.csv", payoutsMapping], ["Checking", "bank.csv", bankMapping(accountId)],
    ] as const) {
      const conn = await ledger.createConnection(actor, "csv", name, mapping as Record<string, unknown>);
      expect((await importFile(ledger, actor, csv, file(f), conn)).problems).toEqual([]);
    }
    // One of the two identical linen charges on the statement has an expense entered by hand.
    const conn = manualConnection(biz.businessId);
    const body = { entryType: "expense", entryId: crypto.randomUUID(), incurredOn: "2026-11-05", vendor: { name: "Fresh Linen Co (fake)" }, lines: [{ amountMinor: 8400, businessUseBps: 10000 }] };
    const res = await ledger.ingest(actor, manualAdapter, conn, await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn));
    expect(res.failed).toEqual([]);
    return { biz, actor, ledger, expenseId: res.records.find((r) => r.type === "expense")!.id };
  }

  it("a deposit adds up to its linked payments and fees, and suggests its bank line", async () => {
    const { biz, actor, ledger } = await seeded();
    const [d] = await ledger.tx(actor, (db) => listDeposits(db, biz.businessId));
    expect(d).toMatchObject({ reference: "PO-77", arrivalOn: "2026-11-05", netMinor: 24794, linkedNetMinor: 24794, linkedCount: 4, bankTransactionId: null });
    const detail = (await ledger.tx(actor, (db) => depositDetail(db, biz.businessId, d!.id)))!;
    expect(detail.reported).toEqual({ grossMinor: 25598, feesMinor: 804, refundsMinor: 0 });
    expect(detail.linked).toEqual({ paymentsMinor: 25598, feesMinor: 804, refundsMinor: 0 });
    expect(detail.items.reduce((t, i) => t + i.amountMinor, 0)).toBe(24794);
    expect(detail.candidates).toHaveLength(1);
    expect(detail.candidates[0]).toMatchObject({ postedOn: "2026-11-05", amountMinor: 24794, account: "Operating" });
  });

  it("matching ties a bank line to one deposit or expense, and can be undone", async () => {
    const { biz, actor, ledger, expenseId } = await seeded();
    const lines = () => ledger.tx(actor, (db) => listBankLines(db, biz.businessId, "2026-11"));
    const before = await lines();
    const deposit = before.find((l) => l.amountMinor === 24794)!;
    const linen = before.filter((l) => l.amountMinor === -8400);
    expect(deposit.suggestions).toMatchObject([{ type: "deposit", label: "Deposit PO-77 on Nov 5" }]);
    expect(linen.map((l) => l.suggestions)).toMatchObject([[{ type: "expense", id: expenseId }], [{ type: "expense", id: expenseId }]]);
    expect(before.find((l) => l.amountMinor === -50000)!.suggestions).toEqual([]);

    const match = (id: string, to: { type: "deposit" | "expense"; id: string }) => ledger.tx(actor, (db) => matchBankLine(db, biz.businessId, id, to));
    expect(await match(deposit.id, deposit.suggestions[0]!)).toBe(true);
    expect(await match(linen[0]!.id, { type: "expense", id: expenseId })).toBe(true);
    // The expense is taken, so the second identical charge can't claim it; wrong amounts never match.
    expect(await match(linen[1]!.id, { type: "expense", id: expenseId })).toBe(false);
    expect(await match(linen[1]!.id, deposit.suggestions[0]!)).toBe(false);

    const after = await lines();
    expect(after.find((l) => l.id === deposit.id)!.match).toMatchObject({ type: "deposit", label: "Deposit PO-77" });
    expect(after.find((l) => l.id === linen[0]!.id)!.match).toMatchObject({ type: "expense", label: "Fresh Linen Co (fake)" });
    expect(after.find((l) => l.id === linen[1]!.id)).toMatchObject({ match: null, suggestions: [] });
    const [d] = await ledger.tx(actor, (db) => listDeposits(db, biz.businessId));
    expect(d!.bankTransactionId).toBe(deposit.id);

    await ledger.tx(actor, (db) => unmatchBankLine(db, biz.businessId, deposit.id));
    expect((await lines()).find((l) => l.id === deposit.id)!.match).toBeNull();
  });

  it("other months are left out", async () => {
    const { biz, actor, ledger } = await seeded();
    expect(await ledger.tx(actor, (db) => listBankLines(db, biz.businessId, "2026-10"))).toEqual([]);
  });
});
