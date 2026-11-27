import { afterAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import type { AiAdapter, ChooseRequest } from "./assist";
import { checkAndSaveAiKey, loadAssistance, saveAssistanceSettings } from "./assistance";
import { flatColumns, guessMapping, profileColumns, settleMappingGuess } from "./import-mapping-guess";
import { Ledger } from "./ledger";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

const HEADERS = ["Col A", "Col B", "Col C", "Col D", "Col E"];
const ROWS = [
  { "Col A": "11/03/2026", "Col B": "Maya Fakename", "Col C": "90.00", "Col D": "Visa", "Col E": "Ana" },
  { "Col A": "11/04/2026", "Col B": "Rob Example", "Col C": "120.00", "Col D": "Cash", "Col E": "Ana" },
  { "Col A": "11/05/2026", "Col B": "Maya Fakename", "Col C": "45.50", "Col D": "Visa", "Col E": "Ben" },
  { "Col A": "11/06/2026", "Col B": "Lee Sample", "Col C": "60.00", "Col D": "Cash", "Col E": "Ben" },
];

describe("column profiles", () => {
  it("describes each column by its values, with examples only where they can't be a name", () => {
    expect(profileColumns(HEADERS, ROWS)).toEqual([
      { header: "Col A", shape: "date", examples: ["11/03/2026", "11/04/2026", "11/05/2026"] },
      { header: "Col B", shape: "text", examples: [] },
      { header: "Col C", shape: "amount", examples: ["90.00", "120.00", "45.50"] },
      { header: "Col D", shape: "code", examples: ["Visa", "Cash"] },
      { header: "Col E", shape: "code", examples: [] }, // repeated words that aren't payment methods: could be names
    ]);
  });

  it("flattens saved columns to field keys", () => {
    expect(flatColumns({ date: "A", lines: { service: "B", tip: "C" } })).toEqual({ date: "A", "lines.service": "B", "lines.tip": "C" });
  });
});

function chooser(picks: Record<string, [string, number]>): AiAdapter & { seen: ChooseRequest[] } {
  const seen: ChooseRequest[] = [];
  return {
    key: "fakechoice", label: "Fake", description: "", capabilities: ["choose"], keyUrl: "https://example.test", seen,
    async checkKey() {},
    async choose(_k, req) {
      seen.push(req);
      const answers = Object.fromEntries(Object.entries(req.questions).map(([id, q]) => {
        const hit = Object.entries(picks).find(([label]) => q.instructions.toLowerCase().includes(label));
        const [choice, confidence] = hit ? hit[1] : ["none", 0.8];
        return [id, { choice, confidence, probabilities: { [choice]: confidence } }];
      }));
      return { answers, usage: { model: "fake-choose-1", inputTokens: 400, outputTokens: 0, costMicros: 17 } };
    },
  };
}

describe.skipIf(!hasDb)("column guess", () => {
  afterAll(closePools);

  async function setup(adapter: AiAdapter) {
    const biz = await newBusiness();
    const ledger = new Ledger(app());
    const me = { userId: biz.ownerUserId, businessId: biz.businessId };
    await ledger.tx(me, async (db) => {
      const a = await loadAssistance(db, biz.businessId);
      await saveAssistanceSettings(db, biz.businessId, { ...a.settings, features: { ...a.settings.features, import_mapping: true } });
    });
    await checkAndSaveAiKey({ ledger, keys }, me, adapter, "fake-key-for-choose-0000");
    return { ledger, me, deps: { ledger, keys, adapters: [adapter] } };
  }
  const keys = [{ id: "k1", key: randomBytes(32) }];

  it("maps confident picks, leaves unsure ones, never sends names, and settles on import", async () => {
    const adapter = chooser({
      "the date": ["h1", 0.95], "client name": ["h2", 0.9], "service amount": ["h3", 0.85],
      "payment method": ["h4", 0.9], "total collected": ["h3", 0.6], "tip": ["h5", 0.3],
    });
    const { ledger, me, deps } = await setup(adapter);
    const g = await guessMapping(deps, me, {
      target: "payments", fieldKeys: ["date", "client", "lines.service", "lines.tip", "gross", "tender"], headers: HEADERS, rows: ROWS,
    });
    // "Total collected" wanted Col C too, but the surer "service amount" keeps it; the tip guess is too unsure.
    expect(g.columns).toEqual({ date: "Col A", client: "Col B", "lines.service": "Col C", tender: "Col D" });
    expect(JSON.stringify(adapter.seen)).not.toMatch(/Maya|Rob|Lee|Ana|Ben/);

    await ledger.tx(me, (db) => settleMappingGuess(db, me, g.suggestionId, { ...g.columns, "lines.tip": "Col E" }));
    const g2 = await guessMapping(deps, me, { target: "payments", fieldKeys: ["date", "client"], headers: HEADERS, rows: ROWS });
    await ledger.tx(me, (db) => settleMappingGuess(db, me, g2.suggestionId, { date: "Col A", client: "Col E" }));
    const rows = (await owner().query("SELECT id, status FROM ai_suggestions WHERE id IN ($1, $2)", [g.suggestionId, g2.suggestionId])).rows;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({ [g.suggestionId]: "accepted", [g2.suggestionId]: "rejected" });
  });
});
