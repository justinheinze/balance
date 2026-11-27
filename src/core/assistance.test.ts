import { afterAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { AiError, type AiAdapter } from "./assist";
import {
  AssistanceError, checkAndSaveAiKey, loadAssistance, removeAiKey, saveAssistanceSettings, spentThisMonth, whyUnavailable, withAi,
} from "./assistance";
import { Ledger } from "./ledger";
import { addMember } from "./members";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

const keys = [{ id: "k1", key: randomBytes(32) }];
const FAKE_KEY = "fake-provider-key-0000-ABCD";

function fakeAdapter(opts: { costMicros?: number; fail?: AiError } = {}): AiAdapter & { seenKeys: string[] } {
  const seenKeys: string[] = [];
  return {
    key: "fakechoice", label: "Fake", description: "Test only", capabilities: ["choose"], keyUrl: "https://example.test",
    seenKeys,
    async checkKey(k) { if (k.includes("bad")) throw new AiError("bad_key", "Refused."); },
    async choose(k, req) {
      seenKeys.push(k);
      if (opts.fail) throw opts.fail;
      const [id, q] = Object.entries(req.questions)[0]!;
      const choice = Object.keys(q.options)[0]!;
      return { answers: { [id]: { choice, confidence: 0.9, probabilities: { [choice]: 0.9 } } }, usage: { model: "fake-1", inputTokens: 100, outputTokens: 5, costMicros: opts.costMicros ?? 50 } };
    },
  };
}

const question = { state: { description: "LINEN SVC" }, questions: { category: { instructions: "Which?", options: { laundry: "Laundry" } } } };

describe.skipIf(!hasDb)("assistance", () => {
  afterAll(closePools);

  async function setup() {
    const biz = await newBusiness();
    const ledger = new Ledger(app());
    const me = { userId: biz.ownerUserId, businessId: biz.businessId };
    const memberAs = async (role: "bookkeeper" | "staff" | "accountant") => {
      const email = `${role}-${randomUUID()}@example.test`;
      await ledger.tx(me, (db) => addMember(db, biz.businessId, email, role));
      const id = (await owner().query("SELECT id FROM auth.users WHERE email = $1", [email])).rows[0].id as string;
      return { userId: id, businessId: biz.businessId };
    };
    const turnOn = () => ledger.tx(me, async (db) => {
      const a = await loadAssistance(db, biz.businessId);
      await saveAssistanceSettings(db, biz.businessId, { ...a.settings, features: { ...a.settings.features, categories: true } });
    });
    return { biz, ledger, me, memberAs, turnOn };
  }

  it("starts with everything off and a $10 cap", async () => {
    const { ledger, me } = await setup();
    const a = await ledger.tx(me, (db) => loadAssistance(db, me.businessId));
    expect(a.settings.features).toEqual({ receipts: false, categories: false, import_mapping: false, questions: false });
    expect(a.settings.capMinor).toBe(1000);
    expect(a.keys).toEqual([]);
  });

  it("stores the key encrypted, shows only its last four, and checks it first", async () => {
    const { ledger, me } = await setup();
    const adapter = fakeAdapter();
    await expect(checkAndSaveAiKey({ ledger, keys }, me, adapter, "a-bad-key-000000")).rejects.toThrow(AssistanceError);
    await checkAndSaveAiKey({ ledger, keys }, me, adapter, FAKE_KEY);
    const a = await ledger.tx(me, (db) => loadAssistance(db, me.businessId));
    expect(a.keys).toMatchObject([{ adapterKey: "fakechoice", hint: "ABCD" }]);
    const raw = (await owner().query("SELECT ciphertext FROM ai_keys WHERE business_id = $1", [me.businessId])).rows[0].ciphertext as Buffer;
    expect(raw.toString("latin1")).not.toContain(FAKE_KEY);
    const events = (await owner().query("SELECT action, hint FROM ai_key_events WHERE business_id = $1", [me.businessId])).rows;
    expect(events).toEqual([{ action: "added", hint: "ABCD" }]);
  });

  it("lets only the owner add or remove keys; bookkeepers can use them; staff and accountants can't see them", async () => {
    const { ledger, me, memberAs } = await setup();
    const adapter = fakeAdapter();
    await checkAndSaveAiKey({ ledger, keys }, me, adapter, FAKE_KEY);
    const bk = await memberAs("bookkeeper");
    await expect(checkAndSaveAiKey({ ledger, keys }, bk, adapter, "another-fake-key-9999")).rejects.toThrow(/Only the owner/);
    await expect(ledger.tx(bk, (db) => removeAiKey(db, me.businessId, "fakechoice"))).rejects.toThrow(/Only the owner/);
    expect((await ledger.tx(bk, (db) => loadAssistance(db, me.businessId))).keys).toHaveLength(1);
    for (const role of ["staff", "accountant"] as const) {
      const who = await memberAs(role);
      expect((await ledger.tx(who, (db) => loadAssistance(db, me.businessId))).keys).toEqual([]);
    }
    await ledger.tx(me, (db) => removeAiKey(db, me.businessId, "fakechoice"));
    expect((await ledger.tx(me, (db) => loadAssistance(db, me.businessId))).keys).toEqual([]);
  });

  it("never lets one business read another's key", async () => {
    const one = await setup();
    const two = await setup();
    await checkAndSaveAiKey({ ledger: one.ledger, keys }, one.me, fakeAdapter(), FAKE_KEY);
    const seen = await two.ledger.tx(two.me, async (db) => (await db.query("SELECT count(*)::int AS n FROM ai_keys")).rows[0].n);
    expect(seen).toBe(0);
  });

  it("runs a call only when the feature is on and a key exists, and logs its cost", async () => {
    const { ledger, me, turnOn } = await setup();
    const adapter = fakeAdapter();
    const deps = { ledger, keys, adapters: [adapter] };
    await expect(withAi(deps, me, "categories", "choose", (a, k) => a.choose!(k, question))).rejects.toThrow(/turned off/);
    await turnOn();
    await expect(withAi(deps, me, "categories", "choose", (a, k) => a.choose!(k, question))).rejects.toThrow(/Add a key/);
    await checkAndSaveAiKey({ ledger, keys }, me, adapter, FAKE_KEY);
    const res = await withAi(deps, me, "categories", "choose", (a, k) => a.choose!(k, question));
    expect(res.answers.category!.choice).toBe("laundry");
    expect(adapter.seenKeys).toEqual([FAKE_KEY]);
    expect(await ledger.tx(me, (db) => spentThisMonth(db, me.businessId))).toBe(50);
  });

  it("logs failed calls and stops at the monthly cap", async () => {
    const { ledger, me, turnOn } = await setup();
    await turnOn();
    const failing = fakeAdapter({ fail: new AiError("unavailable", "Down.") });
    await checkAndSaveAiKey({ ledger, keys }, me, failing, FAKE_KEY);
    await expect(withAi({ ledger, keys, adapters: [failing] }, me, "categories", "choose", (a, k) => a.choose!(k, question))).rejects.toThrow("Down.");
    const logged = (await owner().query("SELECT ok FROM ai_usage WHERE business_id = $1", [me.businessId])).rows;
    expect(logged).toEqual([{ ok: false }]);

    // A $0.01 cap is 10,000 micros; one 10,000-micro call uses it up.
    await ledger.tx(me, async (db) => {
      const a = await loadAssistance(db, me.businessId);
      await saveAssistanceSettings(db, me.businessId, { ...a.settings, capMinor: 1 });
    });
    const pricey = fakeAdapter({ costMicros: 10_000 });
    const deps = { ledger, keys, adapters: [pricey] };
    await withAi(deps, me, "categories", "choose", (a, k) => a.choose!(k, question));
    const why = await ledger.tx(me, (db) => whyUnavailable(db, [pricey], me.businessId, "categories"));
    expect(why?.reason).toBe("over_cap");
    await expect(withAi(deps, me, "categories", "choose", (a, k) => a.choose!(k, question))).rejects.toThrow(/budget is used up/);
  });

  it("only the owner changes assistance settings", async () => {
    const { ledger, me, memberAs } = await setup();
    const bk = await memberAs("bookkeeper");
    const a = await ledger.tx(me, (db) => loadAssistance(db, me.businessId));
    await expect(ledger.tx(bk, (db) => saveAssistanceSettings(db, me.businessId, { ...a.settings, capMinor: 5000 }))).rejects.toThrow(/Only the owner/);
  });

  it("records which assistant made a change in the audit log", async () => {
    const { ledger, me } = await setup();
    await ledger.tx(me, async (db) => {
      await db.query("SELECT set_config('app.via', 'assistant:test-grant', true)");
      const a = await loadAssistance(db, me.businessId);
      await saveAssistanceSettings(db, me.businessId, { ...a.settings, sendPhotos: true });
    });
    const { rows } = await owner().query(
      "SELECT via FROM audit_log WHERE business_id = $1 AND table_name = 'business_profiles' ORDER BY id DESC LIMIT 1", [me.businessId],
    );
    expect(rows[0].via).toBe("assistant:test-grant");
  });
});
