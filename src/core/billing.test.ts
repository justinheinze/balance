import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Ledger } from "@/core/ledger";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import {
  ReadOnlyBusinessError, billingConfig, billingHalfSet, checkoutTrialEnd, eventSubject, formEncode, priceLabel, readOnlyRole,
  signWebhook, standing, subscriptionFacts, verifyWebhook, type BillingState,
} from "./billing";
import { BooksLockedError } from "./books-lock";
import { BILLED_LIMITS, NO_LIMITS, limitsFrom } from "./limits";
import { postJournalEntry } from "./journal";

const NOW = new Date("2026-12-24T15:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const KEYS = { BILLING_STRIPE_SECRET_KEY: "sk_test_fake", BILLING_STRIPE_PRICE_ID: "price_fake", BILLING_STRIPE_WEBHOOK_SECRET: "whsec_fake" };

describe("billing settings", () => {
  it("is off unless all three values are set", () => {
    expect(billingConfig({})).toBeNull();
    expect(billingConfig({ ...KEYS, BILLING_STRIPE_WEBHOOK_SECRET: "" })).toBeNull();
    expect(billingHalfSet({ ...KEYS, BILLING_STRIPE_WEBHOOK_SECRET: "" })).toEqual(["BILLING_STRIPE_WEBHOOK_SECRET"]);
    expect(billingHalfSet({})).toEqual([]);
    expect(billingHalfSet(KEYS)).toEqual([]);
  });
  it("gives thirty free days unless told otherwise", () => {
    expect(billingConfig(KEYS)).toMatchObject({ trialDays: 30, tax: false, promoCodes: false, priceLabel: null });
    expect(billingConfig({ ...KEYS, BILLING_TRIAL_DAYS: "14", BILLING_STRIPE_TAX: "on", BILLING_PRICE_LABEL: "$12.95 a month" }))
      .toMatchObject({ trialDays: 14, tax: true, priceLabel: "$12.95 a month" });
    expect(billingConfig({ ...KEYS, BILLING_TRIAL_DAYS: "soon" })!.trialDays).toBe(30);
    expect(billingConfig({ ...KEYS, BILLING_TRIAL_DAYS: "0" })!.trialDays).toBe(0);
  });
});

describe("where a business stands", () => {
  const base: BillingState = { trialEndsAt: days(12), complimentary: false, status: null, periodEnd: null, cancelAtPeriodEnd: false, subscribed: false, locked: false };
  it("counts down the trial", () => {
    expect(standing(base, NOW)).toEqual({ kind: "trial", daysLeft: 12, endsOn: days(12), subscribed: false });
    expect(standing({ ...base, trialEndsAt: new Date(NOW.getTime() + 3_600_000) }, NOW)).toMatchObject({ kind: "trial", daysLeft: 1 });
  });
  it("ends when the trial does, with nothing paid", () => {
    expect(standing({ ...base, trialEndsAt: days(-1) }, NOW)).toEqual({ kind: "ended", why: "trial" });
    expect(standing({ ...base, trialEndsAt: days(-1), status: "canceled" }, NOW)).toEqual({ kind: "ended", why: "canceled" });
    expect(standing({ ...base, trialEndsAt: days(-1), status: "unpaid" }, NOW)).toEqual({ kind: "ended", why: "unpaid" });
    expect(standing({ ...base, trialEndsAt: days(-1), status: "incomplete" }, NOW)).toEqual({ kind: "ended", why: "incomplete" });
  });
  it("keeps a cancelled subscription's own trial days", () => {
    expect(standing({ ...base, status: "canceled" }, NOW)).toMatchObject({ kind: "trial", subscribed: false });
  });
  it("is open while paid, while a payment is retried, and until a cancellation takes effect", () => {
    expect(standing({ ...base, trialEndsAt: days(-40), status: "active", periodEnd: days(20), subscribed: true }, NOW)).toEqual({ kind: "paid", renewsOn: days(20) });
    expect(standing({ ...base, trialEndsAt: days(-40), status: "past_due", subscribed: true }, NOW)).toEqual({ kind: "past_due" });
    expect(standing({ ...base, trialEndsAt: days(-40), status: "active", periodEnd: days(5), cancelAtPeriodEnd: true, subscribed: true }, NOW)).toEqual({ kind: "ending", endsOn: days(5) });
    expect(standing({ ...base, status: "trialing", periodEnd: days(12), subscribed: true }, NOW)).toEqual({ kind: "trial", daysLeft: 12, endsOn: days(12), subscribed: true });
  });
  it("never charges a free business", () => {
    expect(standing({ ...base, trialEndsAt: days(-400), complimentary: true }, NOW)).toEqual({ kind: "free" });
  });
  it("lets whoever reads the books keep reading them", () => {
    expect(readOnlyRole("owner")).toBe("accountant");
    expect(readOnlyRole("bookkeeper")).toBe("accountant");
    expect(readOnlyRole("accountant")).toBe("accountant");
    expect(readOnlyRole("staff")).toBe("staff");
  });
});

describe("the first payment", () => {
  it("waits for the rest of the free days", () => {
    expect(checkoutTrialEnd(days(12), NOW)).toBe(Math.floor(days(12).getTime() / 1000));
  });
  it("is taken at once when the trial is over", () => {
    expect(checkoutTrialEnd(days(-1), NOW)).toBeNull();
    expect(checkoutTrialEnd(NOW, NOW)).toBeNull();
  });
  it("is never set inside the two days the payment service refuses", () => {
    const at = checkoutTrialEnd(days(1), NOW)!;
    expect(at * 1000 - NOW.getTime()).toBeGreaterThan(48 * 3_600_000);
    expect(at * 1000 - NOW.getTime()).toBeLessThan(49 * 3_600_000);
  });
});

describe("messages from the payment service", () => {
  const body = JSON.stringify({ id: "evt_1", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } });
  it("accepts one signed with the shared secret", () => {
    expect(verifyWebhook(body, signWebhook(body, "whsec_fake", NOW.getTime()), "whsec_fake", NOW.getTime())).toBe(true);
  });
  it("accepts any of several signatures, as during a change of secret", () => {
    const good = signWebhook(body, "whsec_fake", NOW.getTime());
    const [t, v1] = good.split(",");
    expect(verifyWebhook(body, `${t},v1=${"0".repeat(64)},${v1},v0=ignored`, "whsec_fake", NOW.getTime())).toBe(true);
  });
  it("refuses a changed body, another secret, an old message and junk", () => {
    const sig = signWebhook(body, "whsec_fake", NOW.getTime());
    expect(verifyWebhook(body + " ", sig, "whsec_fake", NOW.getTime())).toBe(false);
    expect(verifyWebhook(body, sig, "whsec_other", NOW.getTime())).toBe(false);
    expect(verifyWebhook(body, sig, "whsec_fake", NOW.getTime() + 301_000)).toBe(false);
    expect(verifyWebhook(body, null, "whsec_fake", NOW.getTime())).toBe(false);
    expect(verifyWebhook(body, "t=abc,v1=zz", "whsec_fake", NOW.getTime())).toBe(false);
    expect(verifyWebhook(body, `t=${Math.floor(NOW.getTime() / 1000)},v1=abcd`, "whsec_fake", NOW.getTime())).toBe(false);
    expect(verifyWebhook(body, sig, "", NOW.getTime())).toBe(false);
  });
  it("finds the subscription a message is about", () => {
    const b = randomUUID();
    expect(eventSubject(JSON.parse(body))).toEqual({ subscriptionId: "sub_1", businessId: null });
    expect(eventSubject({ type: "customer.subscription.deleted", data: { object: { id: "sub_2", metadata: { business_id: b } } } })).toEqual({ subscriptionId: "sub_2", businessId: b });
    expect(eventSubject({ type: "checkout.session.completed", data: { object: { mode: "subscription", subscription: "sub_3", client_reference_id: b } } })).toEqual({ subscriptionId: "sub_3", businessId: b });
    expect(eventSubject({ type: "checkout.session.completed", data: { object: { mode: "payment", client_reference_id: b } } })).toEqual({ subscriptionId: null, businessId: null });
    expect(eventSubject({ type: "invoice.payment_failed", data: { object: { subscription: "sub_4" } } })).toEqual({ subscriptionId: "sub_4", businessId: null });
    expect(eventSubject({ type: "invoice.paid", data: { object: { parent: { subscription_details: { subscription: "sub_5" } } } } })).toEqual({ subscriptionId: "sub_5", businessId: null });
    expect(eventSubject({ type: "charge.succeeded", data: { object: { id: "ch_1" } } })).toEqual({ subscriptionId: null, businessId: null });
    expect(eventSubject("nonsense")).toEqual({ subscriptionId: null, businessId: null });
  });
  it("reads a subscription however the account reports its period", () => {
    const b = randomUUID();
    const older = subscriptionFacts({ id: "sub_1", customer: "cus_1", status: "active", current_period_end: 1_800_000_000, cancel_at_period_end: false, metadata: { business_id: b } });
    expect(older).toEqual({ id: "sub_1", customerId: "cus_1", status: "active", periodEnd: new Date(1_800_000_000_000), cancelAtPeriodEnd: false, businessId: b });
    const newer = subscriptionFacts({ id: "sub_1", customer: { id: "cus_1" }, status: "active", items: { data: [{ current_period_end: 1_800_000_000 }] }, cancel_at_period_end: true });
    expect(newer).toMatchObject({ customerId: "cus_1", periodEnd: new Date(1_800_000_000_000), cancelAtPeriodEnd: true, businessId: null });
    expect(subscriptionFacts({ id: "sub_1", status: "trialing", trial_end: 1_790_000_000, current_period_end: 1_790_000_000 })).toMatchObject({ status: "trialing", periodEnd: new Date(1_790_000_000_000) });
    expect(subscriptionFacts({ id: "sub_1", status: "active", cancel_at: 1_795_000_000, current_period_end: 1_800_000_000 })).toMatchObject({ cancelAtPeriodEnd: true, periodEnd: new Date(1_795_000_000_000) });
    expect(subscriptionFacts({ id: "sub_1", status: "something_new" })).toMatchObject({ status: null });
    expect(subscriptionFacts({ id: "sub_1", metadata: { business_id: "not-an-id" } })).toMatchObject({ businessId: null });
    expect(subscriptionFacts({})).toBeNull();
    expect(subscriptionFacts(null)).toBeNull();
  });
  it("encodes nested values the way the payment service's API reads them", () => {
    expect(formEncode({ mode: "subscription", line_items: [{ price: "price_1", quantity: 1 }], subscription_data: { metadata: { business_id: "b 1" } }, skip: undefined, none: null, yes: true }))
      .toBe("mode=subscription&line_items%5B0%5D%5Bprice%5D=price_1&line_items%5B0%5D%5Bquantity%5D=1&subscription_data%5Bmetadata%5D%5Bbusiness_id%5D=b%201&yes=true");
  });
  it("says a price in words", () => {
    expect(priceLabel({ unit_amount: 1295, currency: "usd", recurring: { interval: "month", interval_count: 1 } })).toBe("$12.95 a month");
    expect(priceLabel({ unit_amount: 12900, currency: "usd", recurring: { interval: "year" } })).toBe("$129.00 a year");
    expect(priceLabel({ unit_amount: 1500, currency: "jpy", recurring: { interval: "month", interval_count: 3 } })).toBe("¥1,500 every 3 months");
    expect(priceLabel({ unit_amount: 1295, currency: "usd", recurring: null })).toBeNull();
    expect(priceLabel(null)).toBeNull();
  });
});

describe("fair-use limits", () => {
  it("has none on a copy that doesn't charge, unless the host sets some", () => {
    expect(limitsFrom({}, false)).toEqual(NO_LIMITS);
    expect(limitsFrom({ LIMIT_RECEIPT_READS: "50" }, false)).toEqual({ ...NO_LIMITS, receiptReads: 50 });
  });
  it("has defaults on a copy that charges, each of which can be changed or lifted", () => {
    expect(limitsFrom({}, true)).toEqual(BILLED_LIMITS);
    expect(limitsFrom({ LIMIT_STORAGE_MB: "none", LIMIT_CONNECTIONS: "2", LIMIT_RECEIPT_READS: "lots" }, true))
      .toEqual({ ...BILLED_LIMITS, storageMb: null, connections: 2 });
  });
  it("never gives a trial more invoice emails than a paying business", () => {
    expect(limitsFrom({ LIMIT_INVOICE_EMAILS: "10" }, true)).toMatchObject({ invoiceEmails: 10, trialInvoiceEmails: 10 });
    expect(limitsFrom({ LIMIT_TRIAL_INVOICE_EMAILS: "none" }, true)).toMatchObject({ invoiceEmails: 200, trialInvoiceEmails: 200 });
    expect(limitsFrom({ LIMIT_INVOICE_EMAILS: "none", LIMIT_TRIAL_INVOICE_EMAILS: "5" }, true)).toMatchObject({ invoiceEmails: null, trialInvoiceEmails: 5 });
  });
});

describe.skipIf(!hasDb)("billing in the database", () => {
  afterAll(closePools);
  /** The app's ledger on a copy that charges, with a thirty-day trial. */
  const billed = () => new Ledger(app(), { billingTrialDays: 30 });
  const plain = () => new Ledger(app());
  const state = async (b: string) => (await app().query("SELECT * FROM app.billing_state($1, 30)", [b])).rows[0];
  const endTrial = (b: string) => owner().query("UPDATE business_billing SET trial_ends_at = now() - interval '1 minute' WHERE business_id = $1", [b]);
  const record = (b: string, sub: string | null, status: string | null, customer: string | null = null) =>
    app().query("SELECT app.billing_record($1, $2, $3, $4, now() + interval '30 days', false, 30) AS ok", [b, customer, sub, status]).then((r) => r.rows[0].ok as boolean);
  /** Something saved to the books: a small journal entry. */
  const post = (ledger: Ledger, biz: { ownerUserId: string; businessId: string }, memo = "Cash put in") =>
    ledger.tx({ userId: biz.ownerUserId, businessId: biz.businessId }, (db) => postJournalEntry(db, biz.businessId, {
      entryOn: "2026-11-02", memo,
      lines: [{ account: "s:cash", debitMinor: 500, creditMinor: 0 }, { account: "s:owner", debitMinor: 0, creditMinor: 500 }],
    }));

  it("does nothing on a copy that doesn't charge", async () => {
    const biz = await newBusiness();
    await post(plain(), biz);
    expect((await owner().query("SELECT count(*)::int AS n FROM business_billing WHERE business_id = $1", [biz.businessId])).rows[0].n).toBe(0);
    expect((await app().query("SELECT app.billing_locked($1) AS l", [biz.businessId])).rows[0].l).toBe(false);
  });

  it("starts the trial the first time the business is used, and only once", async () => {
    const biz = await newBusiness();
    await post(billed(), biz);
    const first = await state(biz.businessId);
    expect(first).toMatchObject({ complimentary: false, status: null, subscribed: false, locked: false });
    const left = (first.trial_ends_at.getTime() - Date.now()) / 86_400_000;
    expect(left).toBeGreaterThan(29.9);
    expect(left).toBeLessThanOrEqual(30);
    await post(billed(), biz, "Another");
    expect((await state(biz.businessId)).trial_ends_at).toEqual(first.trial_ends_at);
  });

  it("makes the business read-only when the trial ends, and still lets it be read", async () => {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    await post(billed(), biz);
    await endTrial(biz.businessId);
    expect(await state(biz.businessId)).toMatchObject({ locked: true });

    const refused = await post(billed(), biz, "After the trial").catch((e) => e);
    expect(refused).toBeInstanceOf(ReadOnlyBusinessError);
    expect(refused).toBeInstanceOf(BooksLockedError);
    expect((refused as ReadOnlyBusinessError).digest).toBe("BILLING_READ_ONLY");
    // Every kind of change is refused, not only the ones a screen offers.
    await expect(billed().tx(actor, (db) => db.query("UPDATE businesses SET name = 'Changed' WHERE id = $1", [biz.businessId]))).rejects.toBeInstanceOf(ReadOnlyBusinessError);

    const read = await billed().txInfo(actor, async (db) => (await db.query("SELECT count(*)::int AS n FROM journal_entries WHERE business_id = $1", [biz.businessId])).rows[0].n);
    expect(read).toEqual({ out: 1, wrote: false });
    // The lock lasts one transaction: the same connection serves an open business next.
    const other = await newBusiness("Open Books (fake)");
    await post(billed(), other);
  });

  it("opens again when a subscription is recorded, and closes when it ends", async () => {
    const biz = await newBusiness();
    await post(billed(), biz);
    await endTrial(biz.businessId);
    expect(await record(biz.businessId, "sub_test_" + biz.businessId, "active", "cus_test_" + biz.businessId)).toBe(true);
    expect(await state(biz.businessId)).toMatchObject({ status: "active", subscribed: true, locked: false });
    await post(billed(), biz, "Paid up");

    expect(await record(biz.businessId, "sub_test_" + biz.businessId, "past_due")).toBe(true);
    await post(billed(), biz, "While the payment is retried");

    expect(await record(biz.businessId, "sub_test_" + biz.businessId, "canceled")).toBe(true);
    expect(await state(biz.businessId)).toMatchObject({ status: "canceled", subscribed: false, locked: true });
    await expect(post(billed(), biz, "After cancelling")).rejects.toBeInstanceOf(ReadOnlyBusinessError);
  });

  it("ignores late news of an old subscription once a new one is live", async () => {
    const biz = await newBusiness();
    const b = biz.businessId;
    await record(b, "sub_old_" + b, "canceled", "cus_" + b);
    await record(b, "sub_new_" + b, "active");
    expect(await record(b, "sub_old_" + b, "canceled")).toBe(false);
    expect(await state(b)).toMatchObject({ status: "active", subscribed: true });
    // A newer live one does replace it.
    expect(await record(b, "sub_newer_" + b, "trialing")).toBe(true);
    expect(await state(b)).toMatchObject({ status: "trialing" });
    expect((await app().query("SELECT app.billing_find($1, NULL) AS b", ["cus_" + b])).rows[0].b).toBe(b);
    expect((await app().query("SELECT app.billing_find(NULL, $1) AS b", ["sub_newer_" + b])).rows[0].b).toBe(b);
    expect((await app().query("SELECT app.billing_find(NULL, 'sub_nobody') AS b")).rows[0].b).toBeNull();
  });

  it("keeps a customer number without touching the subscription", async () => {
    const biz = await newBusiness();
    await record(biz.businessId, "sub_keep_" + biz.businessId, "active");
    await app().query("SELECT app.billing_record($1, $2, NULL, NULL, NULL, NULL, 30)", [biz.businessId, "cus_keep_" + biz.businessId]);
    expect(await state(biz.businessId)).toMatchObject({ status: "active", subscribed: true });
  });

  it("never locks a free business", async () => {
    const biz = await newBusiness();
    await post(billed(), biz);
    await owner().query("UPDATE business_billing SET complimentary = true, trial_ends_at = now() - interval '1 year' WHERE business_id = $1", [biz.businessId]);
    expect(await state(biz.businessId)).toMatchObject({ complimentary: true, locked: false });
    await post(billed(), biz, "Still free");
  });

  it("shows customer and subscription numbers to an owner only, and keeps the table closed", async () => {
    const biz = await newBusiness();
    const other = await newBusiness("Someone Else (fake)");
    await record(biz.businessId, "sub_own_" + biz.businessId, "active", "cus_own_" + biz.businessId);
    const asOwner = await plain().ask({ userId: biz.ownerUserId, businessId: biz.businessId }, [{ text: "SELECT * FROM app.billing_account($1)", values: [biz.businessId] }]);
    expect(asOwner[0]!.rows[0]).toMatchObject({ customer_id: "cus_own_" + biz.businessId, subscription_id: "sub_own_" + biz.businessId });
    // Another business's owner, asking about this one.
    await expect(plain().ask({ userId: other.ownerUserId, businessId: other.businessId }, [{ text: "SELECT * FROM app.billing_account($1)", values: [biz.businessId] }])).rejects.toThrow(/owner/);
    await expect(plain().ask({ userId: other.ownerUserId, businessId: biz.businessId }, [{ text: "SELECT * FROM app.billing_account($1)", values: [biz.businessId] }])).rejects.toThrow(/owner/);
    await expect(app().query("SELECT * FROM business_billing")).rejects.toThrow(/permission denied/);
    await expect(app().query("UPDATE business_billing SET complimentary = true")).rejects.toThrow(/permission denied/);
    await expect(app().query("SELECT * FROM usage_counts")).rejects.toThrow(/permission denied/);
  });

  it("lists subscriptions the payment service should have spoken about by now", async () => {
    const biz = await newBusiness();
    await record(biz.businessId, "sub_due_" + biz.businessId, "active");
    await owner().query("UPDATE business_billing SET current_period_end = now() - interval '1 day' WHERE business_id = $1", [biz.businessId]);
    const due = (await app().query("SELECT * FROM app.billing_overdue()")).rows;
    expect(due).toContainEqual({ business_id: biz.businessId, subscription_id: "sub_due_" + biz.businessId });
  });

  it("counts uses up to a limit and no further, even at the same moment", async () => {
    const biz = await newBusiness();
    const take = (cap: number | null) => app().query("SELECT app.usage_take($1, 'receipt_reads', $2) AS ok", [biz.businessId, cap]).then((r) => r.rows[0].ok as boolean);
    const results = await Promise.all(Array.from({ length: 8 }, () => take(5)));
    expect(results.filter(Boolean)).toHaveLength(5);
    expect(await take(5)).toBe(false);
    expect(await take(0)).toBe(false);
    expect(await take(null)).toBe(true);
    const now = await plain().ask({ userId: biz.ownerUserId, businessId: biz.businessId }, [{ text: "SELECT kind, used FROM app.usage_now($1)", values: [biz.businessId] }]);
    expect(now[0]!.rows).toEqual(expect.arrayContaining([{ kind: "receipt_reads", used: "6" }, { kind: "storage_bytes", used: "0" }, { kind: "connections", used: "0" }]));
    // Someone who isn't a member is told nothing.
    const stranger = await newBusiness("Stranger (fake)");
    const none = await plain().ask({ userId: stranger.ownerUserId, businessId: stranger.businessId }, [{ text: "SELECT kind, used FROM app.usage_now($1)", values: [biz.businessId] }]);
    expect(none[0]!.rows).toEqual([]);
  });
});
