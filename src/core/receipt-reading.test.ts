import { afterAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { manualAdapter } from "../adapters/manual";
import { receiptTextReader } from "../adapters/ocr";
import type { AiAdapter, ChooseRequest, ExtractRequest, TextReader } from "./assist";
import { checkAndSaveAiKey, loadAssistance, saveAssistanceSettings } from "./assistance";
import { Ledger, manualConnection } from "./ledger";
import { decide, readReceipt, receiptCheck, settleReceiptSuggestion } from "./receipt-reading";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

const keys = [{ id: "k1", key: randomBytes(32) }];
const TEXT = `LAVENDER SUPPLY CO.
412 Elm Street
Date: 11/03/2026
Massage oil for Maya Fakename ...... 24.99
SUBTOTAL .............. 52.74
TOTAL ................. 57.09
VISA 4111111111114421`;

function reader(text = TEXT, confidence: number | null = 0.9): TextReader {
  return { types: ["image/jpeg", "image/png", "image/webp", "application/pdf"], read: async () => ({ text, confidence }) };
}

/** Picks the first option for each question, with the given confidence per question. */
function chooser(conf: Record<string, number> = {}): AiAdapter & { seen: ChooseRequest[] } {
  const seen: ChooseRequest[] = [];
  return {
    key: "fakechoice", label: "Fake", description: "", capabilities: ["choose"], keyUrl: "https://example.test", seen,
    async checkKey() {},
    async choose(_k, req) {
      seen.push(req);
      return {
        answers: Object.fromEntries(Object.keys(req.questions).map((q) => [q, { choice: "o1", confidence: conf[q] ?? 0.95, probabilities: { o1: conf[q] ?? 0.95 } }])),
        usage: { model: "fake-choose-1", inputTokens: 300, outputTokens: 0, costMicros: 13 },
      };
    },
  };
}

function extractor(value: unknown): AiAdapter & { seen: ExtractRequest[] } {
  const seen: ExtractRequest[] = [];
  return {
    key: "fakeextract", label: "Fake", description: "", capabilities: ["extract", "extract_image"], keyUrl: "https://example.test", seen,
    async checkKey() {},
    async extract(_k, req) {
      seen.push(req);
      return { value, usage: { model: "fake-extract-1", inputTokens: 500, outputTokens: 40, costMicros: 70 } };
    },
  };
}

const photo = { data: Buffer.from("fake image bytes"), contentType: "image/jpeg" };

describe.skipIf(!hasDb)("receipt reading", () => {
  afterAll(closePools);

  async function setup(adapters: AiAdapter[], opts: { sendPhotos?: boolean; on?: boolean } = {}) {
    const biz = await newBusiness();
    const ledger = new Ledger(app());
    const me = { userId: biz.ownerUserId, businessId: biz.businessId };
    await ledger.tx(me, async (db) => {
      const a = await loadAssistance(db, biz.businessId);
      await saveAssistanceSettings(db, biz.businessId, { ...a.settings, sendPhotos: opts.sendPhotos ?? false, features: { ...a.settings.features, receipts: opts.on ?? true } });
    });
    for (const ad of adapters) await checkAndSaveAiKey({ ledger, keys }, me, ad, `fake-key-for-${ad.key}-0000`);
    // A client whose name happens to be on the receipt.
    const conn = manualConnection(biz.businessId);
    const submit = async (body: object) => {
      const res = await ledger.ingest(me, manualAdapter, conn, await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: me.userId }, conn));
      expect(res.failed).toEqual([]);
      return res;
    };
    await submit({
      entryType: "payment", entryId: crypto.randomUUID(), occurredAt: "2026-11-02T15:00:00Z", client: { name: "Maya Fakename" },
      lines: [{ kind: "service", amountMinor: 9000 }], tenders: [{ tender: "card", amountMinor: 9000 }],
    });
    const deps = (r = reader()) => ({ ledger, keys, adapters, reader: r });
    return { biz, ledger, me, deps, submit };
  }

  it("picks the total, date and vendor from what two pans found, and sends only redacted text", async () => {
    const choose = chooser();
    const extract = extractor({});
    const { ledger, me, deps } = await setup([choose, extract]);
    const r = await readReceipt(deps(), me, photo);
    expect(r).toMatchObject({ totalMinor: 5709, date: "2026-11-03", vendor: "LAVENDER SUPPLY CO.", vendorId: null, sentPhoto: false });
    expect(r.fields.total).toEqual({ confidence: 0.95, by: "choose" });
    expect(extract.seen).toHaveLength(0);
    const sent = JSON.stringify(choose.seen[0]);
    expect(sent).not.toMatch(/Maya|Fakename|4111111111/);
    expect(sent).toMatch(/Client [0-9A-F]{4}/);
    const row = (await owner().query("SELECT status, confidence, adapter_key, model, prompt_version FROM ai_suggestions WHERE id = $1", [r.suggestionId])).rows[0];
    expect(row).toMatchObject({ status: "pending", confidence: "0.9500", adapter_key: "fakechoice", model: "fake-choose-1", prompt_version: "receipt-1" });
    // Saving the expense with the same total and date accepts it; a changed one is a rejection.
    await ledger.tx(me, (db) => settleReceiptSuggestion(db, me, r.suggestionId, { totalMinor: 5709, date: "2026-11-03" }));
    const r2 = await readReceipt(deps(), me, photo);
    await ledger.tx(me, (db) => settleReceiptSuggestion(db, me, r2.suggestionId, { totalMinor: 5000, date: "2026-11-03" }));
    const statuses = (await owner().query("SELECT id, status FROM ai_suggestions WHERE id IN ($1, $2)", [r.suggestionId, r2.suggestionId])).rows;
    expect(Object.fromEntries(statuses.map((s) => [s.id, s.status]))).toEqual({ [r.suggestionId]: "accepted", [r2.suggestionId]: "rejected" });
  });

  it("asks the fallback for what the picker wasn't sure of, and sends the photo only when the owner allowed it", async () => {
    const choose = chooser({ date: 0.4 });
    const extract = extractor({ total: "99.99", date: "2026-11-02", vendor: "Someone Else" });
    const { me, deps } = await setup([choose, extract]);
    const r = await readReceipt(deps(), me, photo);
    expect(r).toMatchObject({ totalMinor: 5709, date: "2026-11-02", vendor: "LAVENDER SUPPLY CO.", sentPhoto: false });
    expect(r.fields.date).toEqual({ confidence: null, by: "extract" });
    expect(extract.seen[0]!.image).toBeUndefined();
    expect(extract.seen[0]!.text).not.toMatch(/Maya/);

    const withPhotos = await setup([chooser({ date: 0.4 }), extractor({ total: null, date: "2026-11-02", vendor: null })], { sendPhotos: true });
    const ex = withPhotos.deps().adapters[1] as ReturnType<typeof extractor>;
    const r2 = await readReceipt(withPhotos.deps(), withPhotos.me, photo);
    expect(r2.sentPhoto).toBe(true);
    expect(ex.seen[0]!.image?.mediaType).toBe("image/jpeg");
  });

  it("drops fallback answers that aren't valid, such as a date in the future", async () => {
    const { me, deps } = await setup([chooser({ date: 0.2 }), extractor({ total: "57.09", date: "2030-01-01", vendor: null })]);
    const r = await readReceipt(deps(), me, photo);
    expect(r.date).toBe("2026-11-03"); // the unsure pick stays, marked unsure
    expect(r.fields.date).toEqual({ confidence: 0.2, by: "choose" });
  });

  it("reads a real photo end to end with the on-server reader", async () => {
    const { me, deps } = await setup([chooser()]);
    const data = fs.readFileSync(path.join(__dirname, "../adapters/ocr/fixtures/receipt.png"));
    const r = await readReceipt(deps(receiptTextReader()), me, { data, contentType: "image/png" });
    expect(r).toMatchObject({ totalMinor: 5709, date: "2026-11-03", vendor: "LAVENDER SUPPLY CO." });
  }, 30_000);

  it("works with only the fallback, and says why when it can't run", async () => {
    const { me, deps } = await setup([extractor({ total: "57.09", date: "2026-11-03", vendor: "Lavender Supply Co." })]);
    expect(await readReceipt(deps(), me, photo)).toMatchObject({ totalMinor: 5709, fields: { total: { by: "extract" } } });
    await expect(readReceipt(deps(), me, { ...photo, contentType: "image/heic" })).rejects.toThrow(/HEIC/);
    await expect(readReceipt(deps(reader("blurry", 0.1)), me, photo)).rejects.toThrow(/allow sending photos/);
    const off = await setup([chooser()], { on: false });
    await expect(readReceipt(off.deps(), off.me, photo)).rejects.toThrow(/turned off/);
  });

  it("compares a stored receipt with its expense, and a person settles it", async () => {
    const { biz, ledger, me, deps, submit } = await setup([chooser()]);
    const res = await submit({ entryType: "expense", entryId: crypto.randomUUID(), incurredOn: "2026-11-03", vendor: { name: "Lavender Supply" }, lines: [{ amountMinor: 5000, businessUseBps: 10000 }] });
    const vendor = (await owner().query("SELECT id FROM parties WHERE business_id = $1 AND type = 'vendor'", [biz.businessId])).rows[0].id;
    const expenseId = res.records.find((x) => x.type === "expense")!.id;
    const receiptId = (await owner().query(
      `INSERT INTO receipts (business_id, expense_id, blob_pathname, content_type, byte_size, sha256, uploaded_by)
       VALUES ($1, $2, $4, 'image/jpeg', 10, '\\x00', $3) RETURNING id`, [biz.businessId, expenseId, me.userId, `receipts/${biz.businessId}/${expenseId}/${crypto.randomUUID()}.jpg`],
    )).rows[0].id;
    const first = await readReceipt(deps(), me, photo, { receiptId });
    expect(first.vendorId).toBe(vendor);
    const r = await readReceipt(deps(), me, photo, { receiptId }); // a second read replaces the first
    expect((await owner().query("SELECT status FROM ai_suggestions WHERE id = $1", [first.suggestionId])).rows[0].status).toBe("superseded");
    const check = await ledger.tx(me, (db) => receiptCheck(db, biz.businessId, expenseId));
    expect(check).toMatchObject({ suggestionId: r.suggestionId, totalMinor: 5709, matches: { total: false, date: true, vendor: true } });
    expect(await ledger.tx(me, (db) => decide(db, me, r.suggestionId, "rejected"))).toBe(true);
    expect(await ledger.tx(me, (db) => receiptCheck(db, biz.businessId, expenseId))).toBeNull();
  });
});
