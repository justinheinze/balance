import { afterAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { csvAdapter } from "../adapters/csv";
import { manualAdapter } from "../adapters/manual";
import type { AiAdapter, ChooseRequest } from "./assist";
import { checkAndSaveAiKey, loadAssistance, saveAssistanceSettings } from "./assistance";
import { expenseFromBankLine } from "./bank-actions";
import { listCategories } from "./categories";
import { linesWaitingForSuggestions, suggestCategories } from "./category-suggestions";
import { importFile } from "./import";
import { dismiss, loadInbox } from "./inbox";
import { Ledger, manualConnection } from "./ledger";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

const keys = [{ id: "k1", key: randomBytes(32) }];
const CSV = `Date,Description,Amount
2026-11-03,FRESH LINEN CO,-84.00
2026-11-04,GIFT FOR Maya Fakename CARD 4111111111111111,-30.00
2026-11-05,MISC PURCHASE 0042,-12.00
2026-11-06,PAYROLL DEPOSIT,500.00`;

/** Answers by description: linen -> the "laundry"-ish first category, confident; the gift a weak guess; misc unsure. */
function chooser(): AiAdapter & { seen: ChooseRequest[] } {
  const seen: ChooseRequest[] = [];
  return {
    key: "fakechoice", label: "Fake", description: "", capabilities: ["choose"], keyUrl: "https://example.test", seen,
    async checkKey() {},
    async choose(_k, req) {
      seen.push(req);
      const answers = Object.fromEntries(Object.entries(req.questions).map(([id, q]) => {
        const [choice, confidence] = /LINEN/.test(q.instructions) ? ["c2", 0.92] : /GIFT/.test(q.instructions) ? ["c3", 0.2] : ["unsure", 0.6];
        return [id, { choice, confidence, probabilities: { [choice]: confidence } }];
      }));
      return { answers, usage: { model: "fake-choose-1", inputTokens: 900, outputTokens: 0, costMicros: 38 } };
    },
  };
}

describe.skipIf(!hasDb)("category suggestions", () => {
  afterAll(closePools);

  async function setup(on = true) {
    const biz = await newBusiness();
    const ledger = new Ledger(app());
    const me = { userId: biz.ownerUserId, businessId: biz.businessId };
    await ledger.tx(me, async (db) => {
      const a = await loadAssistance(db, biz.businessId);
      await saveAssistanceSettings(db, biz.businessId, { ...a.settings, features: { ...a.settings.features, categories: on } });
    });
    const adapter = chooser();
    await checkAndSaveAiKey({ ledger, keys }, me, adapter, "fake-key-for-choose-0000");
    const accountId = await ledger.createAccount(me, { type: "checking", nickname: "Operating" });
    const conn = await ledger.createConnection(me, "csv", "Bank export", {
      target: "bank_transactions", dateFormat: "YYYY-MM-DD", decimalSeparator: ".", accountId, columns: { date: "Date", description: "Description", amount: "Amount" },
    });
    // A client whose name shows up in a bank description.
    const pay = { entryType: "payment", entryId: crypto.randomUUID(), occurredAt: "2026-11-02T15:00:00Z", client: { name: "Maya Fakename" },
      lines: [{ kind: "service", amountMinor: 9000 }], tenders: [{ tender: "card", amountMinor: 9000 }] };
    const mc = manualConnection(biz.businessId);
    await ledger.ingest(me, manualAdapter, mc, await manualAdapter.handleWebhook!({ headers: {}, body: pay, authenticatedUserId: me.userId }, mc));
    expect((await importFile(ledger, me, csvAdapter, { name: "bank.csv", text: CSV }, conn)).problems).toEqual([]);
    const lines = (await owner().query("SELECT id, description FROM bank_transactions WHERE business_id = $1", [biz.businessId])).rows;
    const line = (re: RegExp) => lines.find((l) => re.test(l.description))!.id as string;
    const categories = (await ledger.tx(me, (db) => listCategories(db, biz.businessId))).filter((c) => c.type === "expense");
    const deps = { ledger, keys, adapters: [adapter] };
    return { biz, ledger, me, adapter, deps, line, categories };
  }

  it("suggests from the business's own categories, sends no client names or card numbers, and asks once per line", async () => {
    const { ledger, me, adapter, deps, line, categories } = await setup();
    expect(await ledger.tx(me, (db) => linesWaitingForSuggestions(db, me.businessId))).toBe(3); // money out only
    expect(await suggestCategories(deps, me)).toEqual({ suggested: 1, looked: 3 });
    const sent = JSON.stringify(adapter.seen);
    expect(sent).not.toMatch(/Maya|Fakename|4111111111111111/);
    expect(sent).toMatch(/Client [0-9A-F]{4}/);
    expect(Object.values(adapter.seen[0]!.questions)[0]!.options).toMatchObject({ c1: expect.stringContaining(categories[0]!.name), unsure: expect.any(String) });

    const inbox = await ledger.tx(me, (db) => loadInbox(db, me.businessId, { bank: true, deposits: false }));
    const out = inbox.items.filter((i) => i.kind === "money_out");
    const ai = (id: string) => { const i = out.find((x) => x.id === id); return i && "aiSuggestion" in i ? i.aiSuggestion : undefined; };
    expect(ai(line(/LINEN/))).toMatchObject({ categoryId: categories[1]!.id, confidence: 0.92 });
    expect(ai(line(/GIFT/))).toBeNull(); // too unsure to show
    expect(ai(line(/MISC/))).toBeNull();

    // Already asked about every line: a second press asks nothing.
    expect(await ledger.tx(me, (db) => linesWaitingForSuggestions(db, me.businessId))).toBe(0);
    expect(await suggestCategories(deps, me)).toEqual({ suggested: 0, looked: 0 });
    expect(adapter.seen).toHaveLength(1);
  });

  it("is accepted when the person adds the expense with it, and rejected when they pick another or set the line aside", async () => {
    const { ledger, me, deps, line, categories } = await setup();
    await suggestCategories(deps, me);
    const entry = { adapter: manualAdapter, connection: manualConnection(me.businessId) };
    await ledger.tx(me, (db) => expenseFromBankLine(db, { ledger, entry }, me, line(/LINEN/), { categoryId: categories[1]!.id }));
    await ledger.tx(me, (db) => dismiss(db, me.businessId, "money_out", line(/GIFT/), "not_expense"));
    const rows = (await owner().query(
      "SELECT target_id, status, decided_by FROM ai_suggestions WHERE business_id = $1 AND kind = 'category'", [me.businessId],
    )).rows;
    const status = (id: string) => rows.find((r) => r.target_id === id);
    expect(status(line(/LINEN/))).toMatchObject({ status: "accepted", decided_by: me.userId });
    expect(status(line(/GIFT/))).toMatchObject({ status: "rejected", decided_by: me.userId });
    expect(status(line(/MISC/))!.status).toBe("pending");
  });

  it("doesn't run when the helper is off", async () => {
    const { me, deps } = await setup(false);
    await expect(suggestCategories(deps, me)).rejects.toThrow(/turned off/);
  });
});
