// Card processor adapter tests, written before the adapter. They run the
// shared adapter contract (no duplicates on replay, refunds reverse the
// right lines, payout net = payments - fees - refunds, snapshot) against
// sandbox-shaped API responses served by a fake API. Fake data only.

import { createHmac } from "node:crypto";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NeedsReauthError, type Connection } from "@/core/adapter";
import { CanonicalRecord } from "@/core/canonical";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import { FAKE_CREDENTIALS, FAKE_ENV, FAKE_SETTINGS, fakeSquareApi } from "./fixtures/fake-api";
import { createSquareAdapter } from "./index";

const NOW = new Date("2026-11-07T12:00:00Z");
const make = (api = fakeSquareApi()) => createSquareAdapter({ fetch: api.fetch, env: FAKE_ENV, now: () => NOW });
const adapter = make();

async function synced(env: FixtureEnv, a = adapter) {
  const connection = await env.makeConnection("Card payments", FAKE_SETTINGS);
  const { events } = await a.sync({ ...connection, credentials: FAKE_CREDENTIALS }, null);
  return [{ connection, inputs: events }];
}

runAdapterContract({
  adapter,
  fixture: (env) => synced(env),
  snapshotFile: path.join(__dirname, "fixtures", "expected.json"),
  refund: {
    fixture: (env) => synced(env),
    refundExternalId: "ref_C1",
    // Half of a $90 payment (massage $90, loyalty discount -$10, tip $10).
    expected: [
      { paymentLineKey: "disc:disc-loyal", amountMinor: -500 },
      { paymentLineKey: "li:li-massage-c", amountMinor: 4500 },
      { paymentLineKey: "tip", amountMinor: 500 },
    ],
  },
  payout: { fixture: (env) => synced(env), payoutExternalId: "po_2" },
});

const biz = { businessId: "00000000-0000-4000-8000-00000000b12e", currency: "USD", timeZone: "America/Chicago" };
const conn: Connection = { id: "00000000-0000-4000-8000-cccc00000001", businessId: biz.businessId, adapterKey: "square", settings: FAKE_SETTINGS, syncCursor: null };

async function allRecords(a = adapter) {
  const { events } = await a.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
  return events.flatMap((e, i) =>
    a.normalize({ ...e, id: `00000000-0000-4000-8000-eeee${String(i).padStart(8, "0")}`, businessId: biz.businessId, connectionId: conn.id, receivedAt: NOW.toISOString() },
      { ...biz, connection: conn }),
  );
}

describe("card processor details", () => {
  it("every record passes the canonical schema", async () => {
    for (const r of await allRecords()) expect(() => CanonicalRecord.parse(r)).not.toThrow();
  });

  it("splits a sale into service, product, sales tax and tip lines", async () => {
    const p = (await allRecords()).find((r) => r.type === "payment" && r.externalId === "pay_A1");
    expect(p).toMatchObject({
      grossMinor: 12749,
      lines: [
        { key: "li:li-massage", kind: "service", amountMinor: 9000 },
        { key: "li:li-oil", kind: "product", amountMinor: 1800 },
        { key: "tax", kind: "sales_tax", amountMinor: 149 },
        { key: "tip", kind: "tip", amountMinor: 1800 },
      ],
      tenders: [{ tender: "card", amountMinor: 12749, cardBrand: "visa", cardLastFour: "1111" }],
    });
  });

  it("keeps a cash and card split as two payments, so the deposit only counts the card part", async () => {
    const recs = await allRecords();
    const cash = recs.find((r) => r.type === "payment" && r.externalId === "pay_B1");
    const cardPart = recs.find((r) => r.type === "payment" && r.externalId === "pay_B2");
    expect(cash).toMatchObject({ grossMinor: 2000, tenders: [{ tender: "cash" }], lines: [{ kind: "service", amountMinor: 2000 }] });
    expect(cardPart).toMatchObject({ grossMinor: 10000, tenders: [{ tender: "card" }], lines: [{ kind: "service", amountMinor: 10000 }] });
  });

  it("records a gift card sale as a gift card line, not revenue", async () => {
    const p = (await allRecords()).find((r) => r.type === "payment" && r.externalId === "pay_E1");
    expect(p).toMatchObject({ lines: [{ kind: "gift_card_sale", amountMinor: 10000 }] });
  });

  it("links a gift card sale to the card it loaded, by the last four digits only", async () => {
    const recs = await allRecords();
    expect(recs.find((r) => r.type === "gift_card")).toEqual({ type: "gift_card", externalId: "giftcard:gftc:FAKECARD1", reference: "Square card ending 0042" });
    const sale = recs.find((r) => r.type === "payment" && r.externalId === "pay_E1");
    expect(sale).toMatchObject({ lines: [{ kind: "gift_card_sale", giftCardRef: "giftcard:gftc:FAKECARD1" }] });
    expect(recs.findIndex((r) => r.type === "gift_card")).toBeLessThan(recs.indexOf(sale!));
  });

  it("links a payment made with a gift card to the card that paid", async () => {
    const p = (await allRecords()).find((r) => r.type === "payment" && r.externalId === "pay_G1");
    expect(p).toMatchObject({
      grossMinor: 6000,
      lines: [{ kind: "service", amountMinor: 6000 }],
      tenders: [{ tender: "gift_card", amountMinor: 6000, giftCardRef: "giftcard:gftc:FAKECARD1" }],
    });
    expect((await allRecords()).find((r) => r.type === "fee" && r.externalId === "fee:pay_G1")).toBeUndefined();
  });

  it("never stores a full gift card number or balance", async () => {
    const { events } = await adapter.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
    const all = JSON.stringify(events);
    expect(all).not.toMatch(/7783320000000042|gift_card_balance/);
  });

  it("keeps syncing without card links when the connection predates gift card access", async () => {
    const a = make(fakeSquareApi({ noGiftCardScope: true }));
    const recs = await allRecords(a);
    expect(recs.some((r) => r.type === "gift_card")).toBe(false);
    expect(recs.find((r) => r.type === "payment" && r.externalId === "pay_G1")).toMatchObject({ tenders: [{ tender: "gift_card" }] });
    const { events } = await a.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
    expect(JSON.stringify(events)).not.toMatch(/giftCards/);
  });

  it("records fees, and the part of a fee given back on a refund as a negative fee", async () => {
    const fees = (await allRecords()).filter((r) => r.type === "fee");
    expect(fees.find((f) => f.externalId === "fee:pay_A1")).toMatchObject({ amountMinor: 341, paymentRef: "pay_A1" });
    expect(fees.find((f) => f.externalId === "fee:ref_C1")).toMatchObject({ amountMinor: -117, paymentRef: "pay_C1" });
    expect(fees.find((f) => f.externalId === "fee:pay_B1")).toBeUndefined(); // cash has no fee
  });

  it("flags a partial refund for a person to check", async () => {
    const r = (await allRecords()).find((x) => x.type === "refund");
    expect(r).toMatchObject({ amountMinor: 4500, review: expect.stringMatching(/partial/i) });
  });

  it("marks a failed payment failed", async () => {
    const p = (await allRecords()).find((r) => r.type === "payment" && r.externalId === "pay_F1");
    expect(p).toMatchObject({ status: "failed" });
  });

  it("lists what each payout contains", async () => {
    const po = (await allRecords()).find((r) => r.type === "payout" && r.externalId === "po_2");
    expect(po).toMatchObject({
      arrivalOn: "2026-11-06", grossMinor: 10000, feesMinor: 153, refundsMinor: 4500, netMinor: 5347,
      itemRefs: { payments: ["pay_E1"], refunds: ["ref_C1"], fees: ["fee:pay_E1", "fee:ref_C1"] },
    });
  });

  it("never stores card fingerprints, card number prefixes or buyer contact details", async () => {
    const { events } = await adapter.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
    const all = JSON.stringify(events);
    expect(all).not.toMatch(/fingerprint|"bin"|411111|buyer_email|billing_address/);
  });

  it("is safe to run twice and pages through results", async () => {
    const api = fakeSquareApi();
    const a = make(api);
    const first = await a.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null);
    const second = await a.sync({ ...conn, credentials: FAKE_CREDENTIALS }, first.nextCursor);
    expect(second.events).toEqual(first.events);
    expect(api.calls.filter((c) => c.path === "/v2/payments").some((c) => c.query.get("cursor") === "page-2")).toBe(true);
    // Every API call carries the token, a pinned API version, and nothing in the URL.
    for (const c of api.calls.filter((x) => x.path.startsWith("/v2/"))) {
      expect(c.headers.authorization).toBe(`Bearer ${FAKE_CREDENTIALS.accessToken}`);
      expect(c.headers["square-version"]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("asks for reconnecting when the source rejects the token", async () => {
    const a = make(fakeSquareApi({ unauthorized: true }));
    await expect(a.sync({ ...conn, credentials: FAKE_CREDENTIALS }, null)).rejects.toBeInstanceOf(NeedsReauthError);
  });

  it("refreshes a token that is about to expire and hands back the new one", async () => {
    const a = make();
    const soon = { ...FAKE_CREDENTIALS, expiresAt: "2026-11-08T00:00:00Z" };
    const res = await a.sync({ ...conn, credentials: soon }, null);
    expect(res.credentials).toMatchObject({ accessToken: "EAAAFAKEACCESSTOKEN", expiresAt: "2026-12-27T00:00:00Z" });
  });

  it("builds a sign-in link with the state, and finishes connecting from the callback", async () => {
    const api = fakeSquareApi();
    const a = make(api);
    const { redirectUrl } = await a.connect(biz, { redirectUri: "https://app.example.test/api/connect/square/callback", state: "c1.nonce" });
    const u = new URL(redirectUrl!);
    expect(u.origin).toBe("https://connect.squareupsandbox.com");
    expect(u.searchParams.get("state")).toBe("c1.nonce");
    expect(u.searchParams.get("scope")).toContain("PAYOUTS_READ");
    const done = await a.finishConnect!({ code: "sandbox-fake-code", state: "c1.nonce" }, undefined, biz);
    expect(done).toMatchObject({ externalAccountRef: "MFAKEMERCHANT1", displayName: expect.stringContaining("Willow Wellness (fake)") });
    expect(api.calls.find((c) => c.path === "/oauth2/token")?.body).toMatchObject({ grant_type: "authorization_code", code: "sandbox-fake-code" });
  });

  it("refuses to finish connecting when the source reports an error", async () => {
    await expect(adapter.finishConnect!({ error: "access_denied", state: "c1.nonce" }, undefined, biz)).rejects.toThrow(/declined|denied/i);
  });

  it("accepts only webhooks signed with the signature key, and asks for a sync", async () => {
    const url = "https://app.example.test/api/webhooks/square";
    const rawBody = JSON.stringify({ merchant_id: "MFAKEMERCHANT1", type: "payment.updated", event_id: "evt-1", data: { type: "payment", id: "pay_A1" } });
    const sig = createHmac("sha256", FAKE_ENV.SQUARE_WEBHOOK_SIGNATURE_KEY).update(url + rawBody).digest("base64");
    const ok = await adapter.handleSourceWebhook!({ headers: { "x-square-hmacsha256-signature": sig }, body: JSON.parse(rawBody), rawBody, url });
    expect(ok).toEqual({ externalAccountRef: "MFAKEMERCHANT1", events: [], syncNow: true });
    await expect(
      adapter.handleSourceWebhook!({ headers: { "x-square-hmacsha256-signature": "bad" }, body: {}, rawBody, url }),
    ).rejects.toThrow(/signature/i);
  });
});
