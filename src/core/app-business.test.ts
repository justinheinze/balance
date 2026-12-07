import { afterAll, describe, expect, it } from "vitest";
import type { Adapter } from "./adapter";
import type { CanonicalRecord } from "./canonical";
import { Ledger } from "./ledger";
import { app, closePools, hasDb, newBusiness } from "../../tests/helpers/db";

// A stand-in for a store adapter: each raw event's payload is already the
// canonical records it stands for.
const passthrough = {
  key: "test_store", displayName: "Test store (fake)", capabilities: ["payments", "fees", "payouts"],
  connect: async () => ({}), sync: async () => ({ events: [], nextCursor: null }), disconnect: async () => {},
  normalize: (raw) => raw.payload as CanonicalRecord[],
} satisfies Adapter;

describe.skipIf(!hasDb)("an app business's books", () => {
  afterAll(closePools);

  it("files store sales, the store's tax and its commission under their own categories", async () => {
    const biz = await newBusiness("Sample Apps LLC (fake)", "software");
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const conn = await ledger.createConnection(actor, passthrough.key, "Test store (fake)", {});
    const at = "2026-11-29T00:00:00Z";
    const records: CanonicalRecord[] = [
      {
        type: "payment", externalId: "2026-11:app", occurredAt: at, status: "completed", grossMinor: 10_900,
        lines: [
          { key: "app", kind: "digital_sale", amountMinor: 5_000, quantity: 1 },
          { key: "iap", kind: "in_app_purchase", amountMinor: 2_000, quantity: 1 },
          { key: "subs", kind: "subscription", amountMinor: 3_000, quantity: 1 },
          { key: "tax", kind: "store_tax", amountMinor: 900, quantity: 1 },
        ],
        tenders: [{ key: "t", tender: "transfer", amountMinor: 10_900 }],
      },
      { type: "fee", externalId: "2026-11:commission", occurredAt: at, paymentRef: "2026-11:app", kind: "store_commission", amountMinor: 1_500 },
      { type: "fee", externalId: "2026-11:tax", occurredAt: at, paymentRef: "2026-11:app", kind: "store_tax", amountMinor: 900 },
      { type: "fee", externalId: "2026-11:processor", occurredAt: at, paymentRef: "2026-11:app", amountMinor: 30 },
    ];
    const res = await ledger.ingest(actor, passthrough, conn, [{ source: passthrough.key, externalId: "2026-11", payload: records }]);
    expect(res.failed).toEqual([]);

    const lines = await ledger.tx(actor, async (db) => (await db.query(
      `SELECT l.kind::text AS kind, c.template_key FROM payment_lines l JOIN categories c ON c.id = l.category_id
        WHERE l.business_id = $1 ORDER BY l.line_key`, [biz.businessId])).rows);
    expect(Object.fromEntries(lines.map((l) => [l.kind, l.template_key]))).toEqual({
      digital_sale: "inc_digital_sales", in_app_purchase: "inc_in_app", subscription: "inc_subscriptions", store_tax: "liab_store_tax",
    });
    const fees = await ledger.tx(actor, async (db) => (await db.query(
      `SELECT f.amount_minor::int AS amount, c.template_key FROM fees f JOIN categories c ON c.id = f.category_id
        WHERE f.business_id = $1 ORDER BY f.amount_minor`, [biz.businessId])).rows);
    expect(fees).toEqual([
      { amount: 30, template_key: "exp_processor_fees" },
      { amount: 900, template_key: "liab_store_tax" },
      { amount: 1_500, template_key: "exp_store_commission" },
    ]);
  });
});
