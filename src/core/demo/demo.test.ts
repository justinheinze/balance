import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { CanonicalRecord } from "../canonical";
import { loadInbox } from "../inbox";
import { Ledger } from "../ledger";
import { liabilityBalances } from "../liabilities";
import { practitionerSummary } from "../practitioners";
import { estimateWorksheet } from "../reports/estimates";
import { payoutReconciliation } from "../reports/payouts";
import { pnlReport, pnlSeries } from "../reports/pnl";
import { missingReceipts } from "../reports/receipts";
import { salesTaxReport } from "../reports/sales-tax";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { generateDemoBooks, type DemoInput } from "./generate";
import { BUSINESS_TYPES } from "../business-types";
import { loadHomeAndMileage } from "../home-mileage";
import { loadPreparerQuestions } from "../preparer";
import { DemoError, seedDemoBusiness } from "./index";
import { listInvoices, moneyOwed } from "../invoices";
import { itemProfit, marketplacesPnl, NOT_TIED } from "../reports/marketplaces";

const NOW = new Date("2026-11-27T21:30:00Z"); // a Friday afternoon in Chicago

function fakeInput(over: Partial<DemoInput["profile"]> = {}, tax: Partial<DemoInput["tax"]> = {}): DemoInput {
  const keys = ["inc_massage", "inc_wellness", "inc_retail", "exp_rent", "exp_software", "exp_insurance", "exp_advertising", "exp_utilities",
    "exp_phone", "exp_bank_fees", "eq_draws", "cogs_retail", "exp_linens", "exp_cleaning", "exp_supplies", "exp_professional",
    "exp_licenses", "asset_equipment", "exp_education", "exp_meals", "liab_tips", "exp_contractors", "exp_wages", "exp_payroll_tax",
    "eq_estimated_tax", "inc_hair", "inc_hair_color", "exp_tools", "inc_beauty", "inc_beauty_addons", "inc_classes", "inc_training",
    "exp_music", "inc_services", "inc_services_other", "inc_shoots", "inc_projects", "exp_booth_rent", "home_rent", "home_utilities", "home_insurance", "home_repairs", "home_taxes"];
  return {
    businessId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002",
    timeZone: "America/Chicago", currency: "USD", now: NOW,
    profile: { sellsRetail: true, collectsSalesTax: true, sellsGiftCards: true, sellsPackages: true, practitionerArrangement: "mixed",
      paymentChannels: ["card_processor", "cash", "transfer"], bankFeedMode: "automatic", ...over },
    tax: { salesTaxFiling: "quarterly", taxableDefault: "products", giftCardTracking: "per_card", setAsideBps: 2500,
      estimatePeriods: "quarters", receiptThresholdMinor: 7500, ...tax },
    rates: over.collectsSalesTax === false ? [] : [{ id: "00000000-0000-4000-8000-0000000000aa", rateMilliPct: 8250 }],
    categories: Object.fromEntries(keys.map((k, i) => [k, `00000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`])),
    defaults: { "fee:processor": "00000000-0000-4000-8000-000000000900", "payment_line:sales_tax": "00000000-0000-4000-8000-000000000901" },
  };
}

describe("sample books", () => {
  it("takes every card refund out of a deposit, even one on a day with no card sales", () => {
    // These ids give a refund on a day with no card sales.
    for (const id of ["0d21363d-8f95-4ad0-8c43-b8f1c6a22b86", "71b1d5be-a092-4678-8560-ea4d8dbb74f1"]) {
      const rows = generateDemoBooks({ ...fakeInput(), businessId: id }).rows;
      const inDeposit = new Set(rows.payout_items.map((x) => x.refund_id).filter(Boolean));
      const left = rows.refunds.filter((x) => x.tender === "card" && !inDeposit.has(x.id));
      expect(left.map((x) => x.amount_minor)).toEqual([]);
    }
  }, 30_000);

  it("every raw event is a valid canonical record", () => {
    const data = generateDemoBooks(fakeInput());
    for (const raw of data.rows.raw_events) expect(() => CanonicalRecord.parse(raw.payload)).not.toThrow();
    expect(data.summary.payments).toBeGreaterThan(1000);
  });

  it("follows the onboarding answers", () => {
    const lean = generateDemoBooks(fakeInput(
      { sellsRetail: false, collectsSalesTax: false, sellsGiftCards: false, sellsPackages: false, practitionerArrangement: "owner_only",
        paymentChannels: ["cash", "check"], bankFeedMode: "none" },
      { setAsideBps: null },
    ));
    const kinds = new Set(lean.rows.payment_lines.map((l) => l.kind));
    expect(kinds.has("product") || kinds.has("sales_tax") || kinds.has("gift_card_sale") || kinds.has("package_sale") || kinds.has("tip")).toBe(false);
    expect(lean.rows.payouts).toHaveLength(0);
    expect(lean.rows.bank_transactions).toHaveLength(0);
    expect(lean.rows.parties.some((x) => x.type === "practitioner")).toBe(false);
    expect(new Set(lean.rows.payment_tenders.map((t) => t.tender))).toEqual(new Set(["cash", "check"]));

    const full = generateDemoBooks(fakeInput());
    const fullKinds = new Set(full.rows.payment_lines.map((l) => l.kind));
    for (const k of ["service", "product", "tip", "sales_tax", "gift_card_sale", "package_sale", "room_rent", "discount"]) expect(fullKinds.has(k)).toBe(true);
    expect(full.rows.gift_cards.length).toBeGreaterThan(0);
    expect(full.rows.package_redemptions.length).toBeGreaterThan(0);
  });

  it("sells and spends on what each kind of business does", () => {
    const input = fakeInput();
    const keyOf = new Map(Object.entries(input.categories).map(([k, v]) => [v, k]));
    const serviceKeys = (type: string) => {
      const data = generateDemoBooks({ ...input, profile: { ...input.profile, businessType: type } });
      return new Set(data.rows.payment_lines.filter((l) => l.kind === "service").map((l) => keyOf.get(l.category_id as string)));
    };
    expect(serviceKeys("hair")).toEqual(new Set(["inc_hair", "inc_hair_color"]));
    expect(serviceKeys("wellness")).toEqual(new Set(["inc_massage", "inc_wellness"]));
    expect(serviceKeys("creative")).toEqual(new Set(["inc_shoots", "inc_projects"]));
    // App businesses have their own generator and categories (tested below).
    for (const t of BUSINESS_TYPES.filter((x) => x !== "software" && x !== "marketplace")) expect(serviceKeys(t).has("inc_massage")).toBe(t === "wellness");
    const salon = generateDemoBooks({ ...input, profile: { ...input.profile, businessType: "hair" } });
    const names = salon.rows.parties.map((x) => x.display_name as string);
    expect(names).toContain("Sample Salon Supply");
    expect(names.some((n) => /massage/i.test(n))).toBe(false);
    expect(JSON.stringify(salon.rows.client_packages)).not.toMatch(/massage/i);
  }, 60_000);

  it("pays home bills and logs miles for an in-home business, and no studio rent", () => {
    const input = fakeInput();
    const keyOf = new Map(Object.entries(input.categories).map(([k, v]) => [v, k]));
    const home = generateDemoBooks({ ...input, profile: { ...input.profile, businessType: "hair", workLocations: ["home", "clients"] } });
    const keys = new Set(home.rows.expense_lines.map((l) => keyOf.get(l.category_id as string)));
    expect(keys.has("exp_rent")).toBe(false);
    expect(keys.has("home_rent") && keys.has("home_utilities")).toBe(true);
    expect(home.rows.mileage_trips.length).toBeGreaterThan(50);
    expect(home.rows.home_office_facts.length).toBeGreaterThan(0);
    const studio = generateDemoBooks(input);
    expect(studio.rows.mileage_trips).toHaveLength(0);
    expect(new Set(studio.rows.expense_lines.map((l) => keyOf.get(l.category_id as string))).has("exp_rent")).toBe(true);
  }, 60_000);

  it("is repeatable and never runs past now", () => {
    const a = generateDemoBooks(fakeInput());
    const b = generateDemoBooks(fakeInput());
    expect(a.rows.payments.map((x) => x.gross_minor)).toEqual(b.rows.payments.map((x) => x.gross_minor));
    expect(a.rows.payments.every((x) => new Date(x.occurred_at as string) <= NOW)).toBe(true);
    expect(a.rows.payments.some((x) => DateTime.fromISO(x.occurred_at as string).setZone("America/Chicago").hasSame(DateTime.fromJSDate(NOW).setZone("America/Chicago"), "day"))).toBe(true);
   }, 30_000); // builds two full sample years, like the generation test above
});

describe("sample books for an app business", () => {
  const appInput = (): DemoInput => {
    const base = fakeInput({ businessType: "software", paymentChannels: ["app_store", "card_processor", "transfer"], workLocations: ["rented_space"],
      practitionerArrangement: "contractors", collectsSalesTax: false });
    const keys = ["inc_digital_sales", "inc_in_app", "inc_subscriptions", "inc_client_work", "exp_store_commission", "exp_hosting", "exp_ai",
      "exp_domains", "exp_dev_program", "exp_software", "exp_advertising", "exp_phone", "exp_bank_fees", "eq_draws", "exp_contractors",
      "exp_professional", "asset_equipment", "exp_insurance", "exp_education", "exp_meals", "exp_rent", "eq_estimated_tax", "liab_store_tax"];
    return { ...base, categories: Object.fromEntries(keys.map((k, i) => [k, `00000000-0000-4000-8000-${String(300 + i).padStart(12, "0")}`])) };
  };

  it("sells through the store, the site and invoices, with deposits that add up", () => {
    const data = generateDemoBooks(appInput());
    for (const raw of data.rows.raw_events) expect(() => CanonicalRecord.parse(raw.payload)).not.toThrow();
    const kinds = new Set(data.rows.payment_lines.map((l) => l.kind));
    expect([...kinds].sort()).toEqual(["digital_sale", "in_app_purchase", "service", "store_tax", "subscription"]);
    expect(data.rows.parties.some((x) => x.type === "client" && /Bakery/.test(x.display_name as string))).toBe(true);
    // Every deposit is its payments less its fees and refunds.
    for (const po of data.rows.payouts) {
      const items = data.rows.payout_items.filter((i) => i.payout_id === po.id);
      const sum = (table: "payments" | "fees" | "refunds", col: string, key: "payment_id" | "fee_id" | "refund_id") =>
        data.rows[table].filter((x) => items.some((i) => i[key] === x.id)).reduce((s, x) => s + (x[col] as number), 0);
      expect(sum("payments", "gross_minor", "payment_id") - sum("fees", "amount_minor", "fee_id") - sum("refunds", "amount_minor", "refund_id")).toBe(po.net_minor);
    }
    // A store month per finished month, paid about five weeks later.
    expect(data.rows.payouts.filter((x) => String(x.external_id).startsWith("store-"))).toHaveLength(10);
    expect(data.rows.gift_cards).toHaveLength(0);
    expect(data.rows.client_packages).toHaveLength(0);
  });
});

describe("sample books for a marketplace seller", () => {
  const marketInput = (sells: string[] = ["resale", "made", "royalties"]): DemoInput => {
    const base = fakeInput({ businessType: "marketplace", paymentChannels: ["marketplace"], marketplaceSells: sells, sellsPersonalItems: true,
      practitionerArrangement: "owner_only", collectsSalesTax: false, sellsRetail: true });
    const keys = ["inc_retail", "inc_shipping_charged", "inc_royalties", "exp_marketplace_fees", "exp_shipping", "exp_packaging", "cogs_retail",
      "asset_inventory", "liab_store_tax", "exp_software", "exp_phone", "exp_bank_fees", "eq_draws", "exp_professional", "eq_estimated_tax"];
    return { ...base, categories: Object.fromEntries(keys.map((k, i) => [k, `00000000-0000-4000-8000-${String(500 + i).padStart(12, "0")}`])) };
  };

  it("sells items on marketplaces, with payouts that add up and items that say where they went", () => {
    const data = generateDemoBooks(marketInput());
    for (const raw of data.rows.raw_events) expect(() => CanonicalRecord.parse(raw.payload)).not.toThrow();
    expect(new Set(data.rows.payment_lines.map((l) => l.kind))).toEqual(new Set(["product", "shipping", "store_tax", "royalty"]));
    expect(data.rows.payment_tenders.every((t) => t.tender_key === "marketplace")).toBe(true);
    for (const po of data.rows.payouts) {
      const items = data.rows.payout_items.filter((i) => i.payout_id === po.id);
      const sum = (table: "payments" | "fees" | "refunds", col: string, key: "payment_id" | "fee_id" | "refund_id") =>
        data.rows[table].filter((x) => items.some((i) => i[key] === x.id)).reduce((s, x) => s + (x[col] as number), 0);
      expect(sum("payments", "gross_minor", "payment_id") - sum("fees", "amount_minor", "fee_id") - sum("refunds", "amount_minor", "refund_id")).toBe(po.net_minor);
    }
    const sold = data.rows.items.filter((i) => i.status === "sold");
    expect(sold.length).toBeGreaterThan(100);
    expect(data.rows.items.some((i) => i.status === "in_stock")).toBe(true);
    // A sold item names a sale on or after it came in, and its lot's items add up to the lot.
    const payments = new Map(data.rows.payments.map((x) => [x.id, x]));
    for (const i of sold) expect(String(payments.get(i.sold_payment_id)!.occurred_at) >= String(i.acquired_on)).toBe(true);
    for (const lot of data.rows.item_lots)
      expect(data.rows.items.filter((i) => i.lot_id === lot.id).reduce((s, i) => s + (i.cost_minor as number), 0)).toBe(lot.total_minor);
    // The owner's own things sell too, at no cost and marked as personal.
    expect(data.rows.payments.filter((x) => x.personal).length).toBeGreaterThan(0);
    expect(data.rows.items.filter((i) => i.personal).every((i) => i.cost_minor === 0)).toBe(true);
  });

  it("only sells royalties when that's all the seller does", () => {
    const data = generateDemoBooks(marketInput(["royalties"]));
    expect(data.rows.items).toHaveLength(0);
    expect(new Set(data.rows.payment_lines.map((l) => l.kind))).toEqual(new Set(["royalty"]));
  });
});

describe.skipIf(!hasDb)("sample business in the database", () => {
  afterAll(closePools);

  /** A business with onboarding answers saved, as the onboarding action leaves it. */
  async function onboarded(profile: string, demo = true) {
    const biz = await newBusiness("Sample Wellness (fake)");
    await owner().query(`UPDATE business_profiles SET ${profile}, onboarding_completed_at = now() WHERE business_id = $1`, [biz.businessId]);
    await owner().query(
      `UPDATE business_tax_settings SET sales_tax_filing_frequency = 'quarterly', sales_tax_taxable_default = 'products',
         gift_card_tracking = 'per_card', estimate_set_aside_bps = 2500, missing_receipt_threshold_minor = 7500 WHERE business_id = $1`,
      [biz.businessId],
    );
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    if (demo) await ledger.tx(actor, (db) => db.query("SELECT app.mark_demo_business($1)", [biz.businessId]));
    return { biz, actor, ledger };
  }
  const FULL = `sells_retail = true, collects_sales_tax = true, sells_gift_cards = true, sells_packages = true,
    practitioner_arrangement = 'mixed', payment_channels = '{card_processor,cash,transfer}', bank_feed_mode = 'automatic'`;

  it("fills a sample business so every report has something to show", async () => {
    const { actor, ledger, biz } = await onboarded(FULL);
    const stored: string[] = [];
    const started = Date.now();
    const summary = await ledger.tx(actor, (db) => seedDemoBusiness(db, actor, {
      now: NOW, storeReceipt: async (path) => { stored.push(path); return true; },
    }));
    const ms = Date.now() - started;
    expect(ms).toBeLessThan(30_000);
    expect(summary.payments).toBeGreaterThan(1000);
    expect(stored.length).toBeGreaterThan(20);
    const year = { from: "2026-01-01", to: "2027-01-01" };
    // The first inbox load right after the fill is quick.
    const t0 = Date.now();
    await ledger.tx(actor, (db) => loadInbox(db, biz.businessId, { bank: true, deposits: true }));
    expect(Date.now() - t0).toBeLessThan(3000);

    await ledger.tx(actor, async (db) => {
      const pnl = await pnlReport(db, biz.businessId, year);
      expect(pnl.totals.incomeMinor).toBeGreaterThan(10_000_000);
      expect(pnl.totals.netMinor).toBeGreaterThan(0);
      // Month by month from one read adds up to the year, and each month matches its own report.
      const monthRanges = Array.from({ length: 12 }, (_, i) => ({ from: `2026-${String(i + 1).padStart(2, "0")}-01`, to: i === 11 ? "2027-01-01" : `2026-${String(i + 2).padStart(2, "0")}-01` }));
      const byMonth = await pnlSeries(db, biz.businessId, monthRanges);
      expect(byMonth.reduce((t, x) => t + x.totals.netMinor, 0)).toBe(pnl.totals.netMinor);
      expect(byMonth[5]!.expenses).toEqual((await pnlReport(db, biz.businessId, monthRanges[5]!)).expenses);

      const deposits = await payoutReconciliation(db, biz.businessId, year);
      expect(deposits.sources.map((x) => x.name)).toContain("Card payments (sample)");
      expect(deposits.totals.differenceMinor).toBe(-1500);

      const recon = await db.query("SELECT id FROM payouts WHERE business_id = $1", [biz.businessId]);
      let off = 0;
      for (const { id } of recon.rows) if (!(await ledger.reconcilePayout(actor, id)).matches) off++;
      expect(off).toBe(1);

      const inbox = await loadInbox(db, biz.businessId, { bank: true, deposits: true });
      const kinds = new Set(inbox.items.map((i) => i.kind));
      for (const k of ["deposit_off", "match_suggestion", "money_out", "money_in", "uncategorized_expense", "source_flag"]) expect(kinds).toContain(k);
      expect(inbox.items.length).toBeLessThan(25);

      const tax = await salesTaxReport(db, biz.businessId, year);
      expect(tax.collectedMinor).toBeGreaterThan(0);
      expect(tax.paidMinor).toBeGreaterThan(0);

      const people = await practitionerSummary(db, biz.businessId, year);
      expect(people.rows.filter((x) => x.id).length).toBe(4);
      expect(people.totals.roomRentMinor).toBeGreaterThan(0);
      expect(people.totals.tipsPaidMinor).toBeGreaterThan(0);

      const balances = await liabilityBalances(db, biz.businessId, "2026-11-27");
      expect(JSON.stringify(balances)).not.toBe("{}");

      const est = await estimateWorksheet(db, biz.businessId, 2026, DateTime.fromJSDate(NOW));
      expect(JSON.stringify(est)).toContain("2026");

      const missing = await missingReceipts(db, biz.businessId, year);
      expect(JSON.stringify(missing).length).toBeGreaterThan(10);
    });

    // A second fill is refused.
    await expect(ledger.tx(actor, (db) => seedDemoBusiness(db, actor, { now: NOW }))).rejects.toThrow(DemoError);

    // Starting over deletes the business and everything in it.
    await ledger.tx(actor, (db) => db.query("SELECT app.purge_demo_business($1)", [biz.businessId]));
    for (const t of ["businesses", "payments", "raw_events", "audit_log", "expenses", "bank_transactions", "memberships"]) {
      const col = t === "businesses" ? "id" : "business_id";
      const { rows } = await owner().query(`SELECT count(*)::int AS n FROM ${t} WHERE ${col} = $1`, [biz.businessId]);
      expect(rows[0].n, t).toBe(0);
    }
  }, 120_000);

  it("fills a sample hair salon from its own categories", async () => {
    const biz = await newBusiness("Sample Hair Studio (fake)", "hair");
    await owner().query(`UPDATE business_profiles SET ${FULL}, onboarding_completed_at = now() WHERE business_id = $1`, [biz.businessId]);
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    await ledger.tx(actor, (db) => db.query("SELECT app.mark_demo_business($1)", [biz.businessId]));
    await ledger.tx(actor, (db) => seedDemoBusiness(db, actor, { now: NOW }));
    await ledger.tx(actor, async (db) => {
      const pnl = await pnlReport(db, biz.businessId, { from: "2026-01-01", to: "2027-01-01" });
      const text = JSON.stringify(pnl);
      expect(text).toContain("Color and chemical services");
      expect(text).not.toMatch(/massage/i);
    });
  }, 120_000);

  it("fills an in-home hair salon with home facts and miles for the preparer", async () => {
    const biz = await newBusiness("Sample Home Hair Studio (fake)", "hair");
    await owner().query(`UPDATE business_profiles SET ${FULL}, work_locations = '{home,clients}', onboarding_completed_at = now() WHERE business_id = $1`, [biz.businessId]);
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    await ledger.tx(actor, async (db) => {
      await db.query("SELECT app.seed_home_categories($1)", [biz.businessId]);
      await db.query("SELECT app.mark_demo_business($1)", [biz.businessId]);
      await seedDemoBusiness(db, actor, { now: NOW });
    });
    await ledger.tx(actor, async (db) => {
      const pnl = await pnlReport(db, biz.businessId, { from: "2026-01-01", to: "2027-01-01" });
      const text = JSON.stringify(pnl);
      expect(text).toContain("Home: rent or mortgage interest (whole home)");
      const h = await loadHomeAndMileage(db, biz.businessId, 2026);
      expect(h.totalMiles).toBeGreaterThan(100);
      expect(h.facts?.workspaceSqFt).toBe(180);
      expect(h.homeCosts.find((c) => c.name.startsWith("Home: rent"))!.amountMinor).toBeGreaterThan(0);
      const q = await loadPreparerQuestions(db, biz.businessId);
      const topics = q.questions.map((x) => x.topic);
      expect(topics).toContain("home_office");
      expect(topics).toContain("vehicle");
      expect(q.questions.find((x) => x.topic === "home_office")!.currentSetting).toContain("workspace 180 sq ft");
    });
    // Starting over removes the facts and the log with everything else.
    await ledger.tx(actor, (db) => db.query("SELECT app.purge_demo_business($1)", [biz.businessId]));
    const left = await owner().query("SELECT (SELECT count(*) FROM mileage_trips WHERE business_id = $1)::int + (SELECT count(*) FROM home_office_facts WHERE business_id = $1)::int AS n", [biz.businessId]);
    expect(left.rows[0].n).toBe(0);
  }, 120_000);

  it("fills a sample app business from its own categories", async () => {
    const biz = await newBusiness("Sample Apps (fake)", "software");
    await owner().query(
      `UPDATE business_profiles SET payment_channels = '{app_store,card_processor,transfer}', practitioner_arrangement = 'contractors',
         collects_sales_tax = false, sells_gift_cards = false, sells_packages = false, sells_retail = false, bank_feed_mode = 'automatic',
         work_locations = '{home}', onboarding_completed_at = now() WHERE business_id = $1`, [biz.businessId]);
    await owner().query("UPDATE business_tax_settings SET estimate_set_aside_bps = 2500 WHERE business_id = $1", [biz.businessId]);
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    await ledger.tx(actor, async (db) => {
      await db.query("SELECT app.seed_home_categories($1)", [biz.businessId]);
      await db.query("SELECT app.mark_demo_business($1)", [biz.businessId]);
      await seedDemoBusiness(db, actor, { now: NOW });
    });
    await ledger.tx(actor, async (db) => {
      const year = { from: "2026-01-01", to: "2027-01-01" };
      const pnl = await pnlReport(db, biz.businessId, year);
      const text = JSON.stringify(pnl);
      for (const name of ["App and software sales", "In-app purchases", "Subscriptions", "Client and consulting work", "Store commission", "Hosting and cloud services"])
        expect(text).toContain(name);
      expect(text).not.toMatch(/massage|linens|gift card/i);
      expect(pnl.totals.netMinor).toBeGreaterThan(0);
      const recon = await db.query("SELECT id FROM payouts WHERE business_id = $1", [biz.businessId]);
      for (const { id } of recon.rows) expect((await ledger.reconcilePayout(actor, id)).matches).toBe(true);
      // The store's tax nets to nothing: collected in the sale, kept by the store.
      const tax = await db.query(
        `SELECT (SELECT coalesce(sum(l.amount_minor), 0) FROM payment_lines l WHERE l.business_id = $1 AND l.kind = 'store_tax')
              - (SELECT coalesce(sum(f.amount_minor), 0) FROM fees f JOIN categories c ON c.id = f.category_id
                  WHERE f.business_id = $1 AND c.template_key = 'liab_store_tax') AS left`, [biz.businessId]);
      expect(Number(tax.rows[0].left)).toBe(0);
      const people = await practitionerSummary(db, biz.businessId, year);
      expect(people.rows.filter((x) => x.id).length).toBe(1);
      // An app business bills clients too: every invoice state has one to show.
      const today = DateTime.fromJSDate(NOW).setZone("America/Chicago").toISODate()!;
      const all = await listInvoices(db, biz.businessId, "all", today);
      expect(new Set(all.map((i) => i.status))).toEqual(new Set(["paid", "partly_paid", "late", "open", "draft"]));
      const owed = await moneyOwed(db, biz.businessId, today);
      expect(owed.count).toBe(3);
      expect(owed.lateCount).toBe(1);
    });
  }, 120_000);

  it("fills a sample marketplace seller whose reports tie out", async () => {
    const biz = await newBusiness("Sample Resale (fake)", "marketplace");
    await owner().query(
      `UPDATE business_profiles SET payment_channels = '{marketplace}', practitioner_arrangement = 'owner_only', marketplace_sells = '{resale,made,royalties}',
         sells_personal_items = true, collects_sales_tax = false, sells_gift_cards = false, sells_packages = false, sells_retail = true,
         bank_feed_mode = 'automatic', onboarding_completed_at = now() WHERE business_id = $1`, [biz.businessId]);
    await owner().query("UPDATE business_tax_settings SET estimate_set_aside_bps = 2500 WHERE business_id = $1", [biz.businessId]);
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    await ledger.tx(actor, async (db) => {
      await db.query("SELECT app.mark_demo_business($1)", [biz.businessId]);
      await seedDemoBusiness(db, actor, { now: NOW });
    });
    await ledger.tx(actor, async (db) => {
      const year = { from: "2026-01-01", to: "2027-01-01" };
      const pnl = await pnlReport(db, biz.businessId, year);
      const text = JSON.stringify(pnl);
      for (const name of ["Items sold", "Royalties", "Marketplace fees", "Cost of items sold", "Packaging and mailers"]) expect(text).toContain(name);
      expect(text).not.toMatch(/massage|gift card/i);
      expect(pnl.totals.netMinor).toBeGreaterThan(0);
      // The marketplaces add up to the profit and loss.
      const byMarket = await marketplacesPnl(db, biz.businessId, year);
      expect(byMarket.marketplaces.filter((m) => m.key !== NOT_TIED).map((m) => m.name).sort())
        .toEqual(["Book royalties (sample)", "Handmade market (sample)", "Online auctions (sample)", "Resale app (sample)"]);
      expect(byMarket.totals.netMinor).toBe(pnl.totals.netMinor);
      const items = await itemProfit(db, biz.businessId, year);
      expect(items.items.length).toBeGreaterThan(100);
      expect(items.salesWithoutItems).toBe(0);
      expect(items.items.some((i) => i.bundle)).toBe(true);
      for (const { id } of (await db.query("SELECT id FROM payouts WHERE business_id = $1", [biz.businessId])).rows)
        expect((await ledger.reconcilePayout(actor, id)).matches).toBe(true);
      // Each marketplace's 1099-K line: its sales, with the tax it collected shown apart.
      const recon = await payoutReconciliation(db, biz.businessId, year);
      const markets = recon.sources.filter((x) => x.marketplace);
      expect(markets.length).toBe(4);
      expect(markets.some((x) => x.marketplaceTaxMinor > 0)).toBe(true);
    });
  }, 120_000);

  it("works for a cash-only owner with no bank feed", async () => {
    const { actor, ledger, biz } = await onboarded(`sells_retail = false, collects_sales_tax = false, sells_gift_cards = false,
      sells_packages = false, practitioner_arrangement = 'owner_only', payment_channels = '{cash,check}', bank_feed_mode = 'none'`);
    const summary = await ledger.tx(actor, (db) => seedDemoBusiness(db, actor, { now: NOW }));
    expect(summary.deposits).toBe(0);
    await ledger.tx(actor, async (db) => {
      const pnl = await pnlReport(db, biz.businessId, { from: "2026-01-01", to: "2027-01-01" });
      expect(pnl.totals.incomeMinor).toBeGreaterThan(0);
      const rates = await db.query("SELECT count(*)::int AS n FROM sales_tax_rates WHERE business_id = $1", [biz.businessId]);
      expect(rates.rows[0].n).toBe(0);
    });
  }, 120_000);

  it("never fills or deletes a real business", async () => {
    const { actor, ledger, biz } = await onboarded(FULL, false);
    await expect(ledger.tx(actor, (db) => seedDemoBusiness(db, actor, { now: NOW }))).rejects.toThrow(DemoError);
    await expect(ledger.tx(actor, (db) => db.query("SELECT app.purge_demo_business($1)", [biz.businessId]))).rejects.toThrow(/sample business/);
    // The app role can't mark it by inserting, or delete its rows by setting the purge flag itself.
    await expect(ledger.tx(actor, (db) => db.query("INSERT INTO demo_businesses (business_id) VALUES ($1)", [biz.businessId]))).rejects.toThrow();
    await expect(ledger.tx(actor, async (db) => {
      await db.query("SELECT set_config('app.purging_business', $1, true)", [biz.businessId]);
      await db.query("DELETE FROM categories WHERE business_id = $1", [biz.businessId]);
    })).rejects.toThrow();
  });

  it("only marks a brand-new, empty business as a sample", async () => {
    const { actor, ledger, biz } = await onboarded(FULL, false);
    await owner().query(
      `INSERT INTO raw_events (business_id, source, external_id, payload, received_by) VALUES ($1, 'manual', $2, '{}', $3)`,
      [biz.businessId, randomUUID(), biz.ownerUserId],
    );
    await expect(ledger.tx(actor, (db) => db.query("SELECT app.mark_demo_business($1)", [biz.businessId]))).rejects.toThrow(/brand-new/);
    const other = await newBusiness();
    await expect(ledger.tx(actor, (db) => db.query("SELECT app.mark_demo_business($1)", [other.businessId]))).rejects.toThrow(/owner/);
  });
});
