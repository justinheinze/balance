// Stripe against a fake API: a restricted key, charges, a refund, a Stripe fee
// and a payout that lists them. Fake data only.

import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Ledger } from "@/core/ledger";
import { placeName, salesTaxEntries, salesTaxReport } from "@/core/reports/sales-tax";
import { monthlyPnl, PAID_AHEAD, paidAheadAt } from "@/core/reports/pnl";
import { liabilityBalances } from "@/core/liabilities";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import { API_BASE, createStripeAdapter } from "./index";
import { normalizeMovement } from "./normalize";

const NOW = new Date("2026-11-20T12:00:00Z");
const T = (d: string) => Math.floor(new Date(d).getTime() / 1000);
const KEY = "rk_test_FAKEFAKEFAKEFAKE0000";

/* eslint-disable @typescript-eslint/no-explicit-any */
const charge = (id: string, amount: number, fee: number, created: string, invoice: string | null = null): any => ({
  id: `txn_${id}`, object: "balance_transaction", type: "charge", amount, fee, net: amount - fee, currency: "usd", created: T(created),
  source: { id: `ch_${id}`, object: "charge", invoice, payment_intent: `pi_${id}`, created: T(created), billing_details: { email: "someone@example.test", name: "Fake Person" },
    payment_method_details: { card: { brand: "visa", last4: "4242" } } },
});
const BTS: any[] = [
  charge("A1", 4900, 172, "2026-11-02T15:00:00Z"),
  charge("A2", 1200, 65, "2026-11-03T15:00:00Z", "in_FAKE1"),
  { id: "txn_R1", type: "refund", amount: -1200, fee: 0, net: -1200, currency: "usd", created: T("2026-11-04T15:00:00Z"),
    source: { id: "re_R1", object: "refund", charge: "ch_A2" } },
  { id: "txn_F1", type: "stripe_fee", amount: -200, fee: 0, net: -200, currency: "usd", created: T("2026-11-05T15:00:00Z"), source: null },
  { id: "txn_P1", type: "payout", amount: -4463, fee: 0, net: -4463, currency: "usd", created: T("2026-11-06T15:00:00Z"), source: "po_P1" },
  charge("A3", 3000, 117, "2026-11-07T15:00:00Z"),
  { id: "txn_R2", type: "refund", amount: -1500, fee: 0, net: -1500, currency: "usd", created: T("2026-11-09T15:00:00Z"),
    source: { id: "re_R2", object: "refund", charge: "ch_A3", payment_intent: "pi_A3" } },
];
// What the charges were for. A1 and A3 went through checkout with tax added; A2 is a subscription invoice.
const session = (id: string, total: number, tax: number, product: string, name: string): any => ({
  id: `cs_${id}`, payment_intent: `pi_${id}`, amount_total: total, total_details: { amount_tax: tax }, customer_details: { email: "someone@example.test", address: { country: "US", state: "TX", postal_code: "00000" } },
  line_items: { data: [{ description: name, amount_total: total, price: { product } }] },
});
const SESSIONS: any[] = [session("A1", 4900, 400, "prod_NOTES", "Sample Notes (fake)"), session("A3", 3000, 250, "prod_NOTES", "Sample Notes (fake)")];
const INVOICES: any[] = [{
  id: "in_FAKE1", total: 1200, total_taxes: [], customer_email: "someone@example.test", customer_address: { country: "DE", state: null },
  payments: { data: [{ payment: { type: "payment_intent", payment_intent: "pi_A2" } }] },
  lines: { data: [{ description: "1 × Plus (at $12.00 / year)", amount: 1200, period: { start: T("2026-11-03T15:00:00Z"), end: T("2027-11-03T15:00:00Z") }, pricing: { price_details: { product: "prod_PLUS" } } }] },
}];
const PRODUCTS: any[] = [{ id: "prod_NOTES", name: "Sample Notes (fake)" }, { id: "prod_PLUS", name: "Sample Notes Plus (fake)" }];
const PAYOUTS: any[] = [
  { id: "po_P1", amount: 4463, currency: "usd", status: "paid", automatic: true, arrival_date: T("2026-11-08T00:00:00Z") },
];
const IN_P1 = ["txn_A1", "txn_A2", "txn_R1", "txn_F1", "txn_P1"];

export function fakeStripe(opts: { status?: number; narrowKey?: boolean } = {}) {
  const calls: string[] = [];
  const f: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    expect(url.origin).toBe(API_BASE);
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    if (opts.status) return new Response("{}", { status: opts.status });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (url.pathname === "/v1/balance") return json({ object: "balance", available: [] });
    if (url.pathname === "/v1/payouts") return json({ data: PAYOUTS, has_more: false });
    if (["/v1/checkout/sessions", "/v1/invoices", "/v1/products"].includes(url.pathname)) {
      if (opts.narrowKey) return new Response("{}", { status: 403 });
      return json({ data: url.pathname === "/v1/products" ? PRODUCTS : url.pathname === "/v1/invoices" ? INVOICES : SESSIONS, has_more: false });
    }
    if (url.pathname === "/v1/balance_transactions") {
      const payout = url.searchParams.get("payout");
      let rows = payout ? BTS.filter((b) => IN_P1.includes(b.id)).map((b) => ({ ...b, source: typeof b.source === "object" && b.source ? b.source.id : b.source })) : BTS;
      // Two pages of two, to exercise starting_after.
      const after = url.searchParams.get("starting_after");
      const from = after ? rows.findIndex((b) => b.id === after) + 1 : 0;
      rows = rows.slice(from, from + (payout ? 100 : 2));
      return json({ data: rows, has_more: !payout && from + 2 < BTS.length });
    }
    return new Response("{}", { status: 404 });
  };
  return { fetch: f, calls };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const adapter = createStripeAdapter({ fetch: fakeStripe().fetch, now: () => NOW });

async function batches(env: FixtureEnv) {
  const connection = await env.makeConnection("Stripe", { currency: "USD", businessType: "software" });
  const { events } = await adapter.sync({ ...connection, credentials: { apiKey: KEY } }, null);
  return [{ connection, inputs: events }];
}

runAdapterContract({
  adapter,
  businessType: "software",
  fixture: batches,
  snapshotFile: path.join(__dirname, "fixtures", "expected.json"),
  refund: { fixture: batches, refundExternalId: "re_R1", expected: [{ paymentLineKey: "sale", amountMinor: 1200 }] },
  payout: { fixture: batches, payoutExternalId: "po_P1" },
});

describe("Stripe feed", () => {
  it("connects only with a key Stripe accepts", async () => {
    const done = await adapter.connectWithKeys!({ apiKey: ` ${KEY} ` }, { businessId: "b", currency: "USD", timeZone: "UTC" });
    expect(done).toMatchObject({ credentials: { apiKey: KEY }, externalAccountRef: expect.stringMatching(/^key:[0-9a-f]{24}$/), settings: { currency: "USD" } });
    expect(JSON.stringify(done.externalAccountRef)).not.toContain("FAKE");
    await expect(adapter.connectWithKeys!({ apiKey: "pk_live_nope" }, { businessId: "b", currency: "USD", timeZone: "UTC" })).rejects.toThrow(/rk_live_/);
    const refused = createStripeAdapter({ fetch: fakeStripe({ status: 401 }).fetch, now: () => NOW });
    await expect(refused.connectWithKeys!({ apiKey: KEY }, { businessId: "b", currency: "USD", timeZone: "UTC" })).rejects.toThrow(/didn't accept/);
    const narrow = createStripeAdapter({ fetch: fakeStripe({ status: 403 }).fetch, now: () => NOW });
    await expect(narrow.connectWithKeys!({ apiKey: KEY }, { businessId: "b", currency: "USD", timeZone: "UTC" })).rejects.toThrow(/Read access/);
  });

  it("reads pages, keeps no customer details, and moves the cursor", async () => {
    const api = fakeStripe();
    const s = createStripeAdapter({ fetch: api.fetch, now: () => NOW });
    const r = await s.sync({ id: null, businessId: "b", adapterKey: "stripe", settings: { currency: "USD" }, syncCursor: null, credentials: { apiKey: KEY } }, null);
    expect(r.events.map((e) => e.externalId)).toEqual(["charge:ch_A1", "charge:ch_A2", "refund:re_R1", "bt:txn_F1", "charge:ch_A3", "refund:re_R2", "payout:po_P1"]);
    expect(JSON.stringify(r.events)).not.toMatch(/someone@|Fake Person/);
    expect(r.nextCursor).toEqual({ since: T("2026-11-20T12:00:00Z"), taxFrom: T("2026-01-01T00:00:00Z") });
    expect(api.calls.filter((c) => c.includes("starting_after"))).toHaveLength(3);
    // Next time: a week of overlap.
    api.calls.length = 0;
    await s.sync({ id: null, businessId: "b", adapterKey: "stripe", settings: { currency: "USD" }, syncCursor: r.nextCursor, credentials: { apiKey: KEY } }, r.nextCursor);
    const bts = api.calls.find((c) => c.startsWith("/v1/balance_transactions"))!;
    expect(new URLSearchParams(bts.split("?")[1]).get("created[gte]")).toBe(String(T("2026-11-13T12:00:00Z")));
  });

  it("names the product and splits out sales tax when the key may read them", async () => {
    const s = createStripeAdapter({ fetch: fakeStripe().fetch, now: () => NOW });
    const conn = { id: null, businessId: "b", adapterKey: "stripe", settings: { currency: "USD", businessType: "software" }, syncCursor: null, credentials: { apiKey: KEY } };
    const { events } = await s.sync(conn, null);
    const records = (id: string) => normalizeMovement(events.find((e) => e.externalId === id)!.payload as never, "USD", "software");
    expect(records("charge:ch_A1")[0]).toMatchObject({
      grossMinor: 4900, product: { key: "prod_NOTES", title: "Sample Notes (fake)" },
      lines: [{ key: "sale", kind: "digital_sale", amountMinor: 4500, taxable: true, taxRegion: "US-TX" }, { key: "sales_tax", kind: "sales_tax", amountMinor: 400, taxRegion: "US-TX" }],
    });
    // A subscription invoice with no tax: the product's own name, not the invoice line's wording.
    expect(records("charge:ch_A2")[0]).toMatchObject({
      product: { key: "prod_PLUS", title: "Sample Notes Plus (fake)" }, lines: [{ key: "sale", kind: "subscription", amountMinor: 1200, taxable: false, taxRegion: "DE", termMonths: 12 }],
    });
    // Half of A3 refunded: half its tax goes back too.
    expect(records("refund:re_R2")[0]).toMatchObject({
      amountMinor: 1500, lines: [{ paymentLineKey: "sale", amountMinor: 1375 }, { paymentLineKey: "sales_tax", amountMinor: 125 }],
    });
  });

  it("still works with a key that can't read sessions, invoices or products", async () => {
    const s = createStripeAdapter({ fetch: fakeStripe({ narrowKey: true }).fetch, now: () => NOW });
    const r = await s.sync({ id: null, businessId: "b", adapterKey: "stripe", settings: { currency: "USD" }, syncCursor: null, credentials: { apiKey: KEY } }, null);
    expect(r.nextCursor).toEqual({ since: T("2026-11-20T12:00:00Z") });
    const a1 = normalizeMovement(r.events.find((e) => e.externalId === "charge:ch_A1")!.payload as never, "USD", "software")[0];
    expect(a1).toMatchObject({ lines: [{ key: "sale", amountMinor: 4900 }] });
    expect(a1).not.toHaveProperty("product");
  });

  it("records charges as services outside app businesses, and refuses another currency", () => {
    const m = { id: "txn_X", type: "charge", amount: 1000, fee: 59, net: 941, currency: "USD", created: T("2026-11-02T00:00:00Z"), sourceId: "ch_X" };
    expect(normalizeMovement(m, "USD")[0]).toMatchObject({ lines: [{ kind: "service", amountMinor: 1000 }], tenders: [{ tender: "card" }] });
    expect(() => normalizeMovement({ ...m, currency: "EUR" }, "USD")).toThrow(/in EUR/);
  });
});

describe.skipIf(!hasDb)("sales tax by place", () => {
  afterAll(closePools);

  it("adds up sales, taxable sales and tax by where the customer was", async () => {
    const biz = await newBusiness("Sample Apps (fake)", "software");
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const s = createStripeAdapter({ fetch: fakeStripe().fetch, now: () => NOW });
    const settings = { currency: "USD", businessType: "software" };
    const conn = await ledger.createConnection(actor, s.key, "Card processor", settings);
    const { events } = await s.sync({ ...conn, settings, syncCursor: null, credentials: { apiKey: KEY } }, null);
    expect((await ledger.ingest(actor, s, { ...conn, settings }, events)).failed).toEqual([]);
    const r = await ledger.tx(actor, (db) => salesTaxReport(db, biz.businessId, { from: "2026-11-01", to: "2026-12-01" }));
    // Texas: 45.00 and 27.50 sold with tax, half of the second refunded.
    expect(r.places).toMatchObject([
      // Germany: a 12.00 subscription, sold without tax and refunded in full.
      { place: "DE", salesMinor: 0, taxableMinor: 0, collectedMinor: 0 },
      { place: "US-TX", salesMinor: 5875, taxableMinor: 5875, collectedMinor: 525 },
    ]);
    expect(placeName("US-TX")).toBe("Texas");
    expect(placeName("DE")).toBe("Germany");
    expect(placeName("CA-ON")).toBe("ON, Canada");
    const behind = await ledger.tx(actor, (db) => salesTaxEntries(db, biz.businessId, { from: "2026-11-01", to: "2026-12-01" }, r.places[1]!.collectedKey));
    expect(behind.title).toBe("Tax collected, Texas");
    expect(behind.entries.reduce((t, e) => t + e.amountMinor, 0)).toBe(525);
  });
});

describe.skipIf(!hasDb)("a year's subscription paid at once", () => {
  afterAll(closePools);

  async function seeded(basis: "cash" | "accrual") {
    const biz = await newBusiness("Sample Apps (fake)", "software");
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const s = createStripeAdapter({ fetch: fakeStripe().fetch, now: () => NOW });
    const settings = { currency: "USD", businessType: "software" };
    const conn = await ledger.createConnection(actor, s.key, "Card processor", settings);
    const yearly = {
      id: "txn_Y1", type: "charge", amount: 12000, fee: 378, net: 11622, currency: "USD", created: T("2026-11-10T15:00:00Z"),
      sourceId: "ch_Y1", invoice: true, termMonths: 12,
    };
    const refund = { id: "txn_YR", type: "refund", amount: -6000, fee: 0, net: -6000, currency: "USD", created: T("2027-01-20T15:00:00Z"), sourceId: "re_Y1", chargeId: "ch_Y1" };
    const res = await ledger.ingest(actor, s, { ...conn, settings }, [
      { source: s.key, externalId: "charge:ch_Y1", payload: yearly }, { source: s.key, externalId: "refund:re_Y1", payload: refund },
    ]);
    expect(res.failed).toEqual([]);
    await owner().query("UPDATE business_tax_settings SET accounting_basis = $2 WHERE business_id = $1", [biz.businessId, basis]);
    const month = (m: string) => ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, m));
    return { biz, actor, ledger, month };
  }

  it("counts a month at a time on accrual, and holds the rest as paid ahead", async () => {
    const { biz, actor, ledger, month } = await seeded("accrual");
    const nov = await month("2026-11");
    expect(nov.totals.incomeMinor).toBe(1000);
    expect(nov.notOnPnl.find((r) => r.name === PAID_AHEAD)!.amountMinor).toBe(11000);
    expect(nov.notes.join(" ")).toMatch(/a month at a time/);
    const dec = await month("2026-12");
    expect(dec.totals.incomeMinor).toBe(1000);
    expect(dec.notOnPnl.find((r) => r.name === PAID_AHEAD)!.amountMinor).toBe(-1000);
    expect(await ledger.tx(actor, (db) => paidAheadAt(db, biz.businessId, "2027-01-01"))).toBe(10000);
    expect((await ledger.tx(actor, (db) => liabilityBalances(db, biz.businessId, "2027-01-01"))).paidAheadMinor).toBe(10000);
    // Half refunded on Jan 20, with three months counted: a quarter of it comes out of income, the rest out of what's held.
    const jan = await month("2027-01");
    expect(jan.totals.incomeMinor).toBe(1000 - 1500);
    expect(jan.notOnPnl.find((r) => r.name === PAID_AHEAD)!.amountMinor).toBe(-1000 - 4500);
    expect((await month("2027-02")).totals.incomeMinor).toBe(500);
    // Over its life the sale counts what was paid less what was refunded.
    let total = 0;
    for (const m of ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06", "2027-07", "2027-08", "2027-09", "2027-10"]) total += (await month(m)).totals.incomeMinor;
    expect(total).toBe(6000);
    expect(await ledger.tx(actor, (db) => paidAheadAt(db, biz.businessId, "2027-11-01"))).toBe(0);
  });

  it("counts in full when paid on a cash basis", async () => {
    const { biz, actor, ledger, month } = await seeded("cash");
    expect((await month("2026-11")).totals.incomeMinor).toBe(12000);
    expect((await month("2026-12")).totals.incomeMinor).toBe(0);
    expect(await ledger.tx(actor, (db) => paidAheadAt(db, biz.businessId, "2027-01-01"))).toBe(0);
  });
});
