import { afterAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { manualAdapter } from "../adapters/manual";
import type { AiAdapter, ExtractRequest } from "./assist";
import { askBooks, uncheckedNumbers } from "./ask";
import { checkAndSaveAiKey, loadAssistance, saveAssistanceSettings } from "./assistance";
import { Ledger, manualConnection } from "./ledger";
import { app, closePools, hasDb, newBusiness } from "../../tests/helpers/db";

describe("number check", () => {
  const data = '{"income":"1234.50","expenses":"300.00","rows":[{"day":"2026-11-03","amount":"84.00"}]}';
  it("passes amounts that are in the data, in any common format", () => {
    expect(uncheckedNumbers("You took in $1,234.50 and spent 300.00, including 84.00 on Nov 3, 2026.", data)).toEqual([]);
  });
  it("flags amounts the model worked out itself, but not years or small counts", () => {
    expect(uncheckedNumbers("Net was $934.50 over 2 months in 2026, about 1,000 a month.", data)).toEqual(["$934.50", "1,000"]);
  });
});

const keys = [{ id: "k1", key: randomBytes(32) }];

/** Plans with `plan`, then answers with `answer`. */
function model(plan: unknown, answer: (req: ExtractRequest) => unknown): AiAdapter & { seen: ExtractRequest[] } {
  const seen: ExtractRequest[] = [];
  return {
    key: "fakeextract", label: "Fake", description: "", capabilities: ["extract"], keyUrl: "https://example.test", seen,
    async checkKey() {},
    async extract(_k, req) {
      seen.push(req);
      const value = req.size === "large" ? answer(req) : plan;
      return { value, usage: { model: `fake-${req.size}`, inputTokens: 100, outputTokens: 20, costMicros: 5 } };
    },
  };
}

describe.skipIf(!hasDb)("ask your books", () => {
  afterAll(closePools);

  async function setup(adapter: AiAdapter) {
    const biz = await newBusiness();
    const ledger = new Ledger(app());
    const me = { userId: biz.ownerUserId, businessId: biz.businessId };
    await ledger.tx(me, async (db) => {
      const a = await loadAssistance(db, biz.businessId);
      await saveAssistanceSettings(db, biz.businessId, { ...a.settings, features: { ...a.settings.features, questions: true } });
    });
    await checkAndSaveAiKey({ ledger, keys }, me, adapter, "fake-key-for-extract-0000");
    const conn = manualConnection(biz.businessId);
    const body = { entryType: "payment", entryId: crypto.randomUUID(), occurredAt: "2026-11-05T15:00:00Z", client: { name: "Maya Fakename" },
      lines: [{ kind: "service", amountMinor: 12000 }], tenders: [{ tender: "card", amountMinor: 12000 }] };
    await ledger.ingest(me, manualAdapter, conn, await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: me.userId }, conn));
    const deps = {
      ledger, keys, adapters: [adapter],
      toolCtx: { businessId: biz.businessId, userId: me.userId, grantId: "", role: "owner" as const, scope: "read" as const, ledger,
        entry: { adapter: manualAdapter, connection: conn }, inboxOptions: async () => ({ bank: true, deposits: true }) },
    };
    return { me, deps };
  }

  it("runs the reports it planned, answers from them, and shows names only to the person asking", async () => {
    const adapter = model(
      { tax_rule_question: false, calls: [{ tool: "list_payments", args_json: '{"period":"2026-11"}' }, { tool: "set_category", args_json: "{}" }] },
      (req) => {
        const code = /Client [0-9A-F]{4}/.exec(req.text!)![0];
        return { answer: `${code} paid 120.00 in November 2026.`, answerable: true };
      },
    );
    const { me, deps } = await setup(adapter);
    const r = await askBooks(deps, me, "What did Maya Fakename pay in November?");
    expect(r).toMatchObject({ kind: "answer", answer: "Maya Fakename paid 120.00 in November 2026." });
    if (r.kind !== "answer") throw new Error();
    expect(r.sources.map((s) => s.tool)).toEqual(["list_payments"]); // a write tool is never run
    expect(JSON.stringify(adapter.seen)).not.toMatch(/Maya|Fakename/);
  });

  it("holds back an answer with a number that isn't in the rows", async () => {
    const adapter = model(
      { tax_rule_question: false, calls: [{ tool: "get_profit_and_loss", args_json: '{"period":"2026-11"}' }] },
      () => ({ answer: "You made about 5,000.00 this month.", answerable: true }),
    );
    const { me, deps } = await setup(adapter);
    const r = await askBooks(deps, me, "How much did we make this month?");
    expect(r).toMatchObject({ kind: "unchecked", unmatched: ["5,000.00"] });
  });

  it("sends tax rule questions to the preparer without running anything", async () => {
    const adapter = model({ tax_rule_question: true, calls: [] }, () => { throw new Error("not called"); });
    const { me, deps } = await setup(adapter);
    expect(await askBooks(deps, me, "Can I deduct my car?")).toMatchObject({ kind: "preparer" });
    expect(adapter.seen).toHaveLength(1);
  });
});
