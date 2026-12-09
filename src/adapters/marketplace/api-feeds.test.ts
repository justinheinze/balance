// The eBay and Etsy feeds, against fake APIs: signing in with the seller's
// own app, reading sales, refunds, fees and payouts as the reports would give
// them, refreshing the sign-in, and starting after what the reports already
// brought in. The data is made up.
import { createHash, randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { NeedsReauthError, SyncFailedError, type Adapter, type Connection } from "@/core/adapter";
import { CanonicalRecord } from "@/core/canonical";
import { checkState, finishConnect, startConnect, syncConnection, type SecretKey } from "@/core/connections";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { monthlyPnl } from "@/core/reports/pnl";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { manualAdapter } from "../manual";
import { readEbay } from "../ebay";
import { ebayFeed, eventOfTransaction } from "../ebay/api";
import { readEtsy } from "../etsy";
import { entryKind, etsyFeed, etsyFeeName, eventsOfLedger } from "../etsy/api";
import { feedStart, marketplaceAdapter, MarketEvent, normalizeMarketEvent } from "./shared";

const NOW = new Date("2026-11-20T12:00:00Z");
const ctx = { businessId: "00000000-0000-4000-8000-000000000001", currency: "USD", timeZone: "America/Chicago" };
const usd = (value: string) => ({ value, currency: "USD" });
const credited = (events: MarketEvent[]) => events.flatMap((e) => normalizeMarketEvent(MarketEvent.parse(e))).map((r) => CanonicalRecord.parse(r))
  .reduce((t, r) => t + (r.type === "payment" ? r.grossMinor : r.type === "refund" ? -r.amountMinor : r.type === "fee" ? -r.amountMinor : 0), 0);

interface Call { url: URL; init?: RequestInit }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// ---------------------------------------------------------------------------
// eBay
// ---------------------------------------------------------------------------

const SALE = {
  transactionId: "T-1", orderId: "11-00001-00001", transactionType: "SALE", bookingEntry: "CREDIT", transactionDate: "2026-11-03T15:00:00.000Z",
  amount: usd("38.55"), totalFeeBasisAmount: usd("48.30"), totalFeeAmount: usd("6.45"), eBayCollectedTaxAmount: usd("3.30"),
  orderLineItems: [{ lineItemId: "L1", feeBasisAmount: usd("48.30"), marketplaceFees: [
    { feeType: "FINAL_VALUE_FEE", amount: usd("6.15") }, { feeType: "FINAL_VALUE_FEE_FIXED_PER_ORDER", amount: usd("0.30") },
  ] }],
  payoutId: "P-9", buyer: { username: "fake_buyer_1" },
};
const REFUND = {
  transactionId: "R-1", orderId: "11-00001-00001", transactionType: "REFUND", bookingEntry: "DEBIT", transactionDate: "2026-11-10T15:00:00.000Z",
  amount: usd("9.40"), totalFeeAmount: usd("0.60"), eBayCollectedTaxAmount: usd("0.66"),
  orderLineItems: [{ lineItemId: "L1", marketplaceFees: [{ feeType: "FINAL_VALUE_FEE", amount: usd("0.60") }] }],
  buyer: { username: "fake_buyer_1" },
};
const LABEL = { transactionId: "S-1", transactionType: "SHIPPING_LABEL", bookingEntry: "DEBIT", transactionDate: "2026-11-04T10:00:00.000Z", amount: usd("5.10"), transactionMemo: "USPS label" };
const AD_FEE = { transactionId: "N-1", transactionType: "NON_SALE_CHARGE", bookingEntry: "DEBIT", transactionDate: "2026-11-05T10:00:00.000Z", amount: usd("2.00"), feeType: "AD_FEE" };
const TOP_UP = { transactionId: "X-1", transactionType: "TRANSFER", bookingEntry: "CREDIT", transactionDate: "2026-11-06T10:00:00.000Z", amount: usd("50.00") };
const PAYOUT = { payoutId: "P-9", payoutStatus: "SUCCEEDED", payoutDate: "2026-11-12T09:00:00.000Z", amount: usd("21.05"), totalFee: usd("0.40"), payoutInstrument: { nickname: "Checking", accountLastFourDigits: "4321" } };

function fakeEbay(o: { refreshFails?: boolean; financesStatus?: number } = {}) {
  const calls: Call[] = [];
  let issued = 0;
  const refresh = `v^1.1#fake-refresh-${randomBytes(6).toString("hex")}`;
  const fetch: typeof globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.pathname === "/identity/v1/oauth2/token") {
      const body = new URLSearchParams(String(init?.body));
      if (init?.headers && (init.headers as Record<string, string>).authorization !== `Basic ${Buffer.from("FakeApp-PRD:FakeCert-PRD").toString("base64")}`)
        return json({ error: "invalid_client" }, 401);
      if (body.get("grant_type") === "refresh_token" && o.refreshFails) return json({ error: "invalid_grant" }, 400);
      issued++;
      return json({ access_token: `v^1.1#fake-access-${issued}`, expires_in: 7200, ...(body.get("grant_type") === "authorization_code" ? { refresh_token: refresh } : {}) });
    }
    if (o.financesStatus) return json({ errors: [{ message: "nope" }] }, o.financesStatus);
    if (url.pathname === "/sell/finances/v1/transaction") return json({ transactions: [SALE, REFUND, LABEL, AD_FEE, TOP_UP], total: 5 });
    if (url.pathname === "/sell/finances/v1/payout") return json({ payouts: [PAYOUT], total: 1 });
    return json({}, 404);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const ebayKeys = { appId: "FakeApp-PRD", certId: "FakeCert-PRD", ruName: "Fake_Seller-FakeApp-PRD-abcdef" };

describe("eBay finances feed", () => {
  it("reads a sale as the net plus its fees, with the tax eBay collected kept apart", () => {
    const sale = eventOfTransaction(SALE, "USD")!;
    expect(sale).toMatchObject({ kind: "order", id: "11-00001-00001", on: "2026-11-03", itemMinor: 4500, shippingMinor: 0, taxMinor: 330, payout: "P-9" });
    expect((sale as Extract<MarketEvent, { kind: "order" }>).fees).toEqual([
      { kind: "marketplace", label: "eBay final value fee", amount: 615 },
      { kind: "marketplace", label: "eBay per-order fee", amount: 30 },
    ]);
    // What eBay credited is exactly the transaction's amount.
    expect(credited([sale])).toBe(3855);
    expect(JSON.stringify(sale)).not.toContain("fake_buyer");
  });

  it("reads a refund as what the seller paid back, plus fees and tax eBay gave back", () => {
    const refund = eventOfTransaction(REFUND, "USD")!;
    expect(refund).toMatchObject({ kind: "refund", order: "11-00001-00001", on: "2026-11-10", amountMinor: 940 + 60 + 66, taxMinor: 66 });
    expect(credited([eventOfTransaction(SALE, "USD")!, refund])).toBe(3855 - 940);
  });

  it("keeps labels and other charges, and leaves out money the seller moved in", () => {
    expect(eventOfTransaction(LABEL, "USD")).toMatchObject({ kind: "charge", fee: { kind: "shipping_label", label: "eBay shipping label", amount: 510 } });
    expect(eventOfTransaction(AD_FEE, "USD")).toMatchObject({ kind: "charge", fee: { label: "eBay promoted listings fee", amount: 200 } });
    expect(eventOfTransaction(TOP_UP, "USD")).toBeNull();
    expect(() => eventOfTransaction({ ...LABEL, amount: { value: "5.10", currency: "GBP" } }, "USD")).toThrow(/GBP/);
  });

  it("signs in with the seller's own app and RuName", async () => {
    const api = fakeEbay();
    const feed = ebayFeed({ fetch: api.fetch, now: () => NOW });
    const started = await feed.connect(ctx, { redirectUri: "https://app.example.test/api/connect/ebay/callback", state: "abc.def", keys: ebayKeys });
    const url = new URL(started.redirectUrl!);
    expect(url.origin + url.pathname).toBe("https://auth.ebay.com/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "FakeApp-PRD", redirect_uri: ebayKeys.ruName, state: "abc.def", response_type: "code" });
    expect(url.searchParams.get("scope")).toContain("sell.finances");
    // The Cert ID never goes in the link.
    expect(started.redirectUrl).not.toContain("FakeCert");

    const done = await feed.finishConnect({ code: "fake-code", state: "abc.def" }, started.pending, ctx);
    expect(done).toMatchObject({ displayName: "eBay", settings: { currency: "USD" }, externalAccountRef: expect.stringMatching(/^ebay:[0-9a-f]{24}$/) });
    expect(done.credentials).toMatchObject({ refreshToken: expect.stringMatching(/^v\^1\.1#fake-refresh-/), keys: ebayKeys });
    await expect(feed.finishConnect({ error: "access_denied" }, started.pending, ctx)).rejects.toThrow(/cancelled/);
  });

  it("syncs with a fresh access token, from the day after the last report brought in", async () => {
    const api = fakeEbay();
    const adapter = marketplaceAdapter({ key: "ebay", label: "eBay", description: "", howToDownload: "", read: readEbay, feed: ebayFeed({ fetch: api.fetch, now: () => NOW }) });
    const connection: Connection = {
      id: "c1", businessId: ctx.businessId, adapterKey: "ebay", syncCursor: null,
      settings: { currency: "USD", uploadedThrough: "2026-10-31" },
      credentials: { keys: ebayKeys, refreshToken: "v^1.1#fake-refresh", accessToken: "old", expiresAt: NOW.getTime() - 1 },
    };
    const r = await adapter.sync(connection, null);
    const tx = api.calls.find((c) => c.url.pathname.endsWith("/transaction"))!;
    expect(tx.url.searchParams.get("filter")).toBe("transactionDate:[2026-11-01T00:00:00.000Z..2026-11-20T12:00:00.000Z]");
    expect((tx.init?.headers as Record<string, string>).authorization).toBe("Bearer v^1.1#fake-access-1");
    expect(r.events.map((e) => e.externalId)).toEqual([
      "order:11-00001-00001", "refund:11-00001-00001:R-1", "charge:shipping_label:S-1", "charge:non_sale_charge:N-1", "charge:payout-fee:P-9", "payout:P-9",
    ]);
    expect(r.credentials).toMatchObject({ accessToken: "v^1.1#fake-access-1", refreshToken: "v^1.1#fake-refresh" });
    expect(r.nextCursor).toEqual({ since: NOW.toISOString() });

    // The next sync looks back two weeks, and reuses the token while it lasts.
    const again = await adapter.sync({ ...connection, credentials: r.credentials }, r.nextCursor);
    expect(again.credentials).toBeUndefined();
  });

  it("asks to sign in again when eBay withdraws the sign-in, and keeps a renewed token when the sync fails after it", async () => {
    const feed = (o: Parameters<typeof fakeEbay>[0]) => ebayFeed({ fetch: fakeEbay(o).fetch, now: () => NOW });
    const conn: Connection = { id: "c1", businessId: ctx.businessId, adapterKey: "ebay", syncCursor: null, settings: { currency: "USD" },
      credentials: { keys: ebayKeys, refreshToken: "v^1.1#fake-refresh" } };
    await expect(feed({ refreshFails: true }).sync(conn, null)).rejects.toBeInstanceOf(NeedsReauthError);
    const failed = await feed({ financesStatus: 500 }).sync(conn, null).catch((e) => e);
    expect(failed).toBeInstanceOf(SyncFailedError);
    expect((failed as SyncFailedError).credentials).toMatchObject({ accessToken: "v^1.1#fake-access-1" });
  });

  it("explains that EU and UK sellers need the report", async () => {
    const f = (async (input: string | URL) => String(input).includes("oauth2/token")
      ? json({ access_token: "a", expires_in: 7200 })
      : new Response("Signature validation failed: x-ebay-signature-key missing", { status: 403 })) as typeof fetch;
    const conn: Connection = { id: "c1", businessId: ctx.businessId, adapterKey: "ebay", syncCursor: null, settings: { currency: "USD" },
      credentials: { keys: ebayKeys, refreshToken: "r" } };
    const e = await ebayFeed({ fetch: f, now: () => NOW }).sync(conn, null).catch((x) => x);
    expect((e as SyncFailedError).message).toMatch(/EU and the UK/);
  });
});

describe("where a feed starts", () => {
  it("starts at the books year, after the last report, or a little before the last sync", () => {
    expect(feedStart({}, undefined, NOW, 14).toISOString()).toBe("2026-01-01T00:00:00.000Z");
    // In January, the year before is still open.
    expect(feedStart({}, undefined, new Date("2027-01-15T00:00:00Z"), 14).toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(feedStart({ uploadedThrough: "2026-10-31" }, undefined, NOW, 14).toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(feedStart({}, "2026-11-18T00:00:00.000Z", NOW, 14).toISOString()).toBe("2026-11-04T00:00:00.000Z");
    expect(feedStart({ uploadedThrough: "2026-11-10" }, "2026-11-18T00:00:00.000Z", NOW, 14).toISOString()).toBe("2026-11-11T00:00:00.000Z");
  });
});

// ---------------------------------------------------------------------------
// Etsy
// ---------------------------------------------------------------------------

const t = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const money = (amount: number) => ({ amount, divisor: 100, currency_code: "USD" });
const ENTRIES = [
  { entry_id: 101, ledger_type: "transaction", reference_type: "receipt", reference_id: "3300001", amount: -150, currency: "USD", description: "fee", created_timestamp: t("2026-11-02T10:00:00Z") },
  { entry_id: 102, ledger_type: "listing", reference_type: "listing", reference_id: "555", amount: -20, currency: "USD", description: "fee", created_timestamp: t("2026-11-02T10:00:00Z") },
  { entry_id: 103, ledger_type: "PAYMENT_GROSS", reference_type: "payment", reference_id: "9001", amount: 2860, currency: "USD", description: "payment", created_timestamp: t("2026-11-04T10:00:00Z") },
  { entry_id: 104, ledger_type: "PAYMENT_PROCESSING_FEE", reference_type: "processing_fee", reference_id: "9001", amount: -111, currency: "USD", description: "fee", created_timestamp: t("2026-11-04T10:00:00Z") },
  { entry_id: 105, ledger_type: "sales_tax", reference_type: "receipt", reference_id: "3300001", amount: -160, currency: "USD", description: "tax", created_timestamp: t("2026-11-04T10:00:00Z") },
  { entry_id: 106, ledger_type: "offsite_ads_fee", reference_type: "receipt", reference_id: "3300001", amount: -300, currency: "USD", description: "fee", created_timestamp: t("2026-11-05T10:00:00Z") },
  { entry_id: 107, ledger_type: "REFUND", reference_type: "payment_adjustment", reference_id: "77", amount: -480, currency: "USD", description: "refund", created_timestamp: t("2026-11-08T10:00:00Z"),
    payment_adjustments: [{ payment_adjustment_id: 77, payment_id: 9001, is_success: true, total_adjustment_amount: 520, shop_total_adjustment_amount: 520, total_fee_adjustment_amount: 20,
      payment_adjustment_items: [{ adjustment_type: "SALES_TAX", amount: 20, shop_amount: 20 }, { adjustment_type: "ITEM", amount: 500, shop_amount: 500 }] }] },
  { entry_id: 108, ledger_type: "transaction_refund", reference_type: "receipt", reference_id: "3300001", amount: 30, currency: "USD", description: "credit", created_timestamp: t("2026-11-08T10:00:00Z") },
  { entry_id: 109, ledger_type: "DISBURSE2", reference_type: "disbursement", reference_id: "88", amount: -1499, currency: "USD", description: "disbursement", created_timestamp: t("2026-11-10T10:00:00Z") },
  { entry_id: 110, ledger_type: "RECOUP", reference_type: "recoupment", reference_id: "89", amount: 400, currency: "USD", description: "recoupment", created_timestamp: t("2026-11-11T10:00:00Z") },
];
const PAYMENT = {
  payment_id: 9001, receipt_id: 3300001, buyer_user_id: 424242, amount_gross: money(2860), amount_fees: money(111), posted_gross: money(2860), posted_fees: money(111),
  currency: "USD", status: "settled", shipped_timestamp: t("2026-11-04T09:00:00Z"), create_timestamp: t("2026-11-01T18:00:00Z"),
};
const RECEIPT = {
  receipt_id: 3300001, buyer_email: "fake@example.test", name: "Fake Buyer", first_line: "1 Fake St", zip: "00000", status: "completed",
  subtotal: money(2200), total_shipping_cost: money(500), total_tax_cost: money(160), total_vat_cost: money(0), grandtotal: money(2860),
  transactions: [{ transaction_id: 1, title: "Hand-thrown mug", sku: "MUG-01", quantity: 1, price: money(2200) }],
};

function fakeEtsy(o: { userStatus?: number } = {}) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (headers["x-api-key"] !== "fakekeystring:fakesecret") return json({ error: "invalid_client" }, 403);
    if (url.pathname === "/v3/public/oauth/token") {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("grant_type") === "authorization_code") {
        const verifier = body.get("code_verifier") ?? "";
        if (!verifier || body.get("redirect_uri") !== "https://app.example.test/api/connect/etsy/callback") return json({ error: "invalid_request" }, 400);
      }
      return json({ access_token: "12345678.fake-access", token_type: "Bearer", expires_in: 3600, refresh_token: `12345678.fake-refresh-${calls.length}` });
    }
    if (url.pathname === "/v3/application/users/me") return o.userStatus ? json({}, o.userStatus) : json({ user_id: 12345678, shop_id: 555000 });
    if (url.pathname === "/v3/application/shops/555000") return json({ shop_id: 555000, shop_name: "FakeMugShop" });
    if (url.pathname === "/v3/application/shops/555000/payment-account/ledger-entries") {
      const from = Number(url.searchParams.get("min_created")), to = Number(url.searchParams.get("max_created"));
      const offset = Number(url.searchParams.get("offset"));
      const rows = ENTRIES.filter((e) => e.created_timestamp >= from && e.created_timestamp < to).slice(offset, offset + 100);
      return json({ count: rows.length, results: rows });
    }
    if (url.pathname === "/v3/application/shops/555000/payment-account/ledger-entries/payments")
      return json({ count: 1, results: url.searchParams.get("ledger_entry_ids")!.split(",").includes("103") ? [PAYMENT] : [] });
    if (url.pathname === "/v3/application/shops/555000/payments") return json({ count: 1, results: [PAYMENT] });
    if (url.pathname === "/v3/application/shops/555000/receipts/3300001") return json(RECEIPT);
    return json({}, 404);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const etsyKeys = { keystring: "fakekeystring", secret: "fakesecret" };

describe("Etsy shop ledger feed", () => {
  it("names each kind of ledger entry", () => {
    expect(ENTRIES.map(entryKind)).toEqual(["fee", "fee", "sale", "processing", "tax", "fee", "refund", "fee", "deposit", "transfer"]);
    expect(etsyFeeName("transaction")).toBe("Etsy transaction fee");
    expect(etsyFeeName("transaction_refund")).toBe("Etsy transaction fee, given back");
    expect(etsyFeeName("offsite_ads_fee")).toBe("Etsy Offsite Ads fee");
    expect(etsyFeeName("some_new_thing")).toBe("Etsy some new thing");
  });

  it("makes the sale from its payment and receipt, and every fee from the ledger", () => {
    const events = eventsOfLedger({ entries: ENTRIES, sold: [PAYMENT], refunded: new Map(), receipts: new Map([["3300001", RECEIPT]]) }, "USD");
    const order = events.find((e) => e.kind === "order")!;
    expect(order).toMatchObject({ id: "3300001", on: "2026-11-04", title: "Hand-thrown mug", sku: "MUG-01", itemMinor: 2200, shippingMinor: 500, taxMinor: 160,
      fees: [{ label: "Etsy payment processing fee", amount: 111 }] });
    expect(events.find((e) => e.kind === "refund")).toMatchObject({ id: "3300001:77", order: "3300001", amountMinor: 520, taxMinor: 20, fees: [{ amount: -20 }] });
    expect(events.find((e) => e.kind === "payout")).toMatchObject({ id: "ledger:109", amountMinor: 1499 });
    expect(events.filter((e) => e.kind === "charge").map((e) => (e as Extract<MarketEvent, { kind: "charge" }>).fee))
      .toEqual([
        { kind: "marketplace", label: "Etsy transaction fee", amount: 150 },
        { kind: "marketplace", label: "Etsy listing fee", amount: 20 },
        { kind: "marketplace", label: "Etsy Offsite Ads fee", amount: 300 },
        { kind: "marketplace", label: "Etsy transaction fee, given back", amount: -30 },
      ]);
    // The ledger's own entries, less the top-up (a transfer) and the deposit: what the records say the balance gained.
    const moved = ENTRIES.filter((e) => !["RECOUP", "DISBURSE2"].includes(e.ledger_type)).reduce((s, e) => s + e.amount, 0);
    expect(credited(events.filter((e) => e.kind !== "payout"))).toBe(moved);
    expect(JSON.stringify(events)).not.toMatch(/fake@example|Fake Buyer|Fake St|424242/);
  });

  it("signs in with PKCE, finds the shop, and syncs a window of the ledger", async () => {
    const api = fakeEtsy();
    const feed = etsyFeed({ fetch: api.fetch, now: () => NOW });
    const started = await feed.connect(ctx, { redirectUri: "https://app.example.test/api/connect/etsy/callback", state: "abc.def", keys: etsyKeys });
    const url = new URL(started.redirectUrl!);
    expect(url.origin + url.pathname).toBe("https://www.etsy.com/oauth/connect");
    expect(url.searchParams.get("scope")).toBe("transactions_r shops_r");
    expect(started.redirectUrl).not.toContain("fakesecret");
    const verifier = (started.pending as { verifier: string }).verifier;
    expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));

    const done = await feed.finishConnect({ code: "fake-code", state: "abc.def" }, started.pending, ctx);
    expect(done).toMatchObject({ externalAccountRef: "etsy-shop:555000", displayName: "Etsy: FakeMugShop", credentials: { shopId: 555000 } });

    const adapter = marketplaceAdapter({ key: "etsy", label: "Etsy", description: "", howToDownload: "", read: readEtsy, feed });
    const conn: Connection = { id: "c1", businessId: ctx.businessId, adapterKey: "etsy", syncCursor: null, settings: { currency: "USD", uploadedThrough: "2026-10-31" },
      credentials: { ...(done.credentials as object), expiresAt: NOW.getTime() - 1 } };
    const r = await adapter.sync(conn, null);
    expect(r.events.map((e) => e.externalId)).toEqual([
      "order:3300001", "refund:3300001:77", "charge:ledger:101", "charge:ledger:102", "charge:ledger:106", "charge:ledger:108", "payout:ledger:109",
    ]);
    // Etsy hands out a new refresh token each time: it's kept.
    expect(r.credentials).toMatchObject({ refreshToken: expect.stringMatching(/^12345678\.fake-refresh-/) });
    const first = api.calls.find((c) => c.url.pathname.endsWith("/ledger-entries"))!;
    expect(first.url.searchParams.get("min_created")).toBe(String(t("2026-11-01T00:00:00Z")));
  });

  it("refuses an account with no shop", async () => {
    const feed = etsyFeed({ fetch: fakeEtsy({ userStatus: 404 }).fetch, now: () => NOW });
    const started = await feed.connect(ctx, { redirectUri: "https://app.example.test/api/connect/etsy/callback", state: "s", keys: etsyKeys });
    await expect(feed.finishConnect({ code: "c" }, started.pending, ctx)).rejects.toThrow(/no shop/);
  });
});

// ---------------------------------------------------------------------------
// End to end, against Postgres with row-level security
// ---------------------------------------------------------------------------

describe.skipIf(!hasDb)("marketplace feeds, end to end", () => {
  afterAll(closePools);

  it("connects eBay with the seller's own keys, syncs into the books, and signs in again on the same connection", async () => {
    const biz = await newBusiness("Fake Resale Shop", "marketplace");
    const ledger = new Ledger(app());
    const actor: Actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const keys: SecretKey[] = [{ id: "test", key: randomBytes(32) }];
    const bctx = { businessId: biz.businessId, currency: "USD", timeZone: "America/Chicago" };
    let api = fakeEbay();
    const adapter: Adapter = marketplaceAdapter({
      key: "ebay", label: "eBay", description: "", howToDownload: "", read: readEbay,
      feed: ebayFeed({ fetch: (...a) => api.fetch(...a), now: () => NOW }),
    });
    const deps = { ledger, keys, adapterFor: () => adapter, entry: { adapter: manualAdapter, connection: manualConnection(biz.businessId) } };
    const signIn = async () => {
      const started = await ledger.tx(actor, (db) => startConnect(db, keys, adapter, bctx, { callbackUrl: "https://app.example.test/api/connect/ebay/callback" }, { keys: ebayKeys }));
      const state = new URL(started.redirectUrl).searchParams.get("state")!;
      await ledger.tx(actor, async (db) => finishConnect(db, keys, adapter, bctx, await checkState(db, biz.businessId, state), { code: "fake-code", state }));
      return started.connectionId;
    };

    await expect(ledger.tx(actor, (db) => startConnect(db, keys, adapter, bctx, { callbackUrl: "https://x.test/cb" }))).rejects.toThrow(/keys/);
    const id = await signIn();
    const secret = await owner().query("SELECT ciphertext FROM connection_secrets WHERE connection_id = $1", [id]);
    expect(secret.rows[0].ciphertext.toString("latin1")).not.toMatch(/FakeCert|fake-refresh/);

    expect(await syncConnection(deps, actor, id)).toMatchObject({ ok: true, ingest: { inserted: 6, failed: 0 } });
    const nov = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    // The item, less what was refunded of it. Tax eBay collected is never income.
    expect(nov.totals.incomeMinor).toBe(4500 - 1000);

    // Hours later eBay has withdrawn the sign-in: the connection asks for it again, and signing in reuses it.
    api = fakeEbay({ refreshFails: true });
    const later = marketplaceAdapter({ key: "ebay", label: "eBay", description: "", howToDownload: "", read: readEbay,
      feed: ebayFeed({ fetch: (...a) => api.fetch(...a), now: () => new Date(NOW.getTime() + 3 * 3600_000) }) });
    expect(await syncConnection({ ...deps, adapterFor: () => later }, actor, id)).toMatchObject({ ok: false, needsReauth: true });
    expect((await owner().query("SELECT status FROM connections WHERE id = $1", [id])).rows[0].status).toBe("needs_reauth");
    api = fakeEbay();
    expect(await signIn()).toBe(id);
    expect((await owner().query("SELECT status FROM connections WHERE id = $1", [id])).rows[0].status).toBe("active");
  });
});
