import { describe, expect, it } from "vitest";
import { briefSection, countForPreparer, ONBOARDING_STEPS, summarizeStep, TAX_LATER, taxQuestionApplies, visibleSections, visibleSteps, type Answers } from "./onboarding-steps";
import { ASK, TAX_QUESTIONS } from "./onboarding";

const names = { cardProcessors: [{ key: "acme_pay", label: "Acme Pay" }], bookingPlatforms: [] };
const fresh: Answers = {
  name: "Quiet Pine Wellness", timeZone: "America/Chicago",
  "profile.sells_retail": "unsure", "profile.collects_sales_tax": "unsure", "profile.sells_gift_cards": "unsure",
  "profile.sells_packages": "unsure", "profile.accepts_hsa_fsa": "unsure", "profile.practitioner_arrangement": "unsure",
  ...Object.fromEntries(TAX_QUESTIONS.map((q) => [`answer.${q.key}`, ASK])),
  salesTaxFiling: ASK, estimatePeriods: ASK, giftCardTracking: "total", taxableDefault: "none",
  "sources.bankFeedMode": "unsure",
};

describe("onboarding steps", () => {
  it("starts with a welcome, ends with review then finish, and has unique ids", () => {
    expect(ONBOARDING_STEPS[0]?.id).toBe("welcome");
    expect(ONBOARDING_STEPS.slice(-2).map((s) => s.id)).toEqual(["review", "finish"]);
    expect(new Set(ONBOARDING_STEPS.map((s) => s.id)).size).toBe(ONBOARDING_STEPS.length);
    // Card processor and booking software only show for those ways of being paid.
    // Store, commission and reseller screens are for app businesses that sell that way.
    // The three marketplace screens are for businesses that sell on marketplaces.
    expect(visibleSteps(fresh).length).toBe(ONBOARDING_STEPS.length - 8);
    expect(visibleSections(fresh).map((s) => s.id)).toEqual(
      ["business", "offers", "sales_tax", "team", "money", "tax_setup", "tax_income", "records", "assistance"]);
  });

  it("asks one thing per screen: at most one line under each question", () => {
    for (const s of ONBOARDING_STEPS) expect(s.hint?.length ?? 0).toBeLessThan(170);
  });

  it("skips follow-up screens that don't apply", () => {
    const ids = (a: Answers) => visibleSteps(a).map((s) => s.id);
    expect(ids({ ...fresh, "profile.sells_gift_cards": "no" })).not.toContain("gift_card_tracking");
    expect(ids({ ...fresh, "profile.collects_sales_tax": "no" })).not.toContain("sales_tax_rate");
    expect(ids({ ...fresh, "profile.collects_sales_tax": "no" })).not.toContain("tax.sales_tax_in_gross_receipts");
    expect(ids({ ...fresh, "sources.paymentChannels": ["card_processor"] })).toContain("card_processor");
    expect(ids(fresh)).not.toContain("booking_platform");
  });

  it("leaves every tax question with the preparer in one step when asked", () => {
    const later = { ...fresh, taxGate: TAX_LATER };
    const ids = visibleSteps(later).map((s) => s.id);
    expect(ids).toContain("tax_gate");
    expect(ids.filter((id) => id.startsWith("tax.") || ["receipt_threshold", "set_aside", "estimate_periods"].includes(id))).toEqual([]);
    expect(visibleSections(later).map((s) => s.id)).not.toContain("records");
    expect(summarizeStep("tax_setup", later, names)).toEqual([{ label: "Tax questions", value: "All left for your preparer", open: true }]);
    // The fields aren't sent, so every question still counts as waiting on the preparer.
    const { taxGate: _, ...sent } = later;
    expect(countForPreparer(sent)).toBe(10);
  });

  it("sums up each section in one short line for review", () => {
    const a = { ...fresh, businessType: "hair", "profile.sells_retail": "yes", "profile.sells_gift_cards": "yes", "profile.sells_packages": "no",
      "profile.collects_sales_tax": "yes", salesTaxRatePercent: "8.25", salesTaxFiling: "quarterly", "sources.paymentChannels": ["card_processor", "cash"],
      "answer.entity_type": "s_corp" };
    expect(briefSection("business", a, names)).toBe("Quiet Pine Wellness · Hair salon or barber");
    expect(briefSection("offers", a, names)).toBe("Retail products, gift cards · 2 not sure yet");
    expect(briefSection("sales_tax", a, names)).toBe("Collects it · 8.25% · files quarterly");
    expect(briefSection("money", a, names)).toBe("Cards, cash");
    expect(briefSection("tax_setup", a, names)).toBe("2 of 3 for your preparer");
    expect(briefSection("records", a, names)).toBe("All left for your preparer");
    expect(briefSection("tax_setup", { ...a, taxGate: TAX_LATER }, names)).toBe("All left for your preparer");
  });

  it("lists the helpers turned on", () => {
    expect(summarizeStep("assistance", fresh, names)).toEqual([{ label: "Helpers", value: "None for now" }]);
    expect(summarizeStep("assistance", { ...fresh, "ai.categories": "on", "ai.receipts": "on" }, names)[0]!.value).toBe("Read receipts; Suggest categories");
  });

  it("asks whether sales tax is in gross receipts only when sales tax may apply", () => {
    expect(taxQuestionApplies(fresh, "sales_tax_in_gross_receipts")).toBe(true);
    const noTax = { ...fresh, "profile.collects_sales_tax": "no" };
    expect(taxQuestionApplies(noTax, "sales_tax_in_gross_receipts")).toBe(false);
    expect(summarizeStep("tax_income", noTax, names).map((l) => l.label)).not.toContain(
      TAX_QUESTIONS.find((q) => q.key === "sales_tax_in_gross_receipts")!.question,
    );
  });

  it("counts every answer left for the preparer, skipping ones that don't apply", () => {
    // 6 tax questions, filing frequency, receipt threshold, set-aside, estimate periods
    expect(countForPreparer(fresh)).toBe(10);
    // No sales tax: drops filing frequency and the sales-tax-in-receipts question
    expect(countForPreparer({ ...fresh, "profile.collects_sales_tax": "no" })).toBe(8);
    expect(countForPreparer({ ...fresh, receiptThreshold: "75", setAsidePercent: "25", estimatePeriods: "quarters", "answer.entity_type": "s_corp" })).toBe(6);
  });

  it("summarizes answers in plain words", () => {
    const a = { ...fresh, "profile.sells_gift_cards": "yes", giftCardTracking: "per_card", "sources.paymentChannels": ["card_processor", "cash"], "sources.cardProcessor": "acme_pay" };
    expect(summarizeStep("offers", a, names)).toContainEqual({ label: "Gift card balances", value: "Each card by its code" });
    const money = summarizeStep("money", a, names);
    expect(money[0]!.value).toContain("Cash");
    expect(money).toContainEqual({ label: "Card processor", value: "Acme Pay", open: false });
    expect(summarizeStep("offers", { ...fresh, "profile.sells_gift_cards": "no" }, names).map((l) => l.label)).not.toContain("Gift card balances");
  });

  it("words the team step for the business type", () => {
    const salon = { ...fresh, businessType: "hair", "profile.practitioner_arrangement": "room_renters" };
    const team = visibleSteps(salon).find((s) => s.id === "team")!;
    expect(team.title).toBe("Who does your clients' hair?");
    expect(visibleSections(salon).find((s) => s.id === "team")!.title).toBe("Who does your clients' hair");
    expect(visibleSteps(salon).find((s) => s.id === "retail")!.hint).toContain("shampoo");
    expect(summarizeStep("team", salon, names)).toEqual([{ label: "Hair done by", value: "Stylists who rent a chair", open: false }]);
    expect(summarizeStep("business", salon, names)).toContainEqual({ label: "Kind of business", value: "Hair salon or barber", open: false });
    expect(visibleSteps(fresh).find((s) => s.id === "team")!.title).toBe("Who does the treatments?");
    expect(summarizeStep("team", { ...fresh, businessType: "fitness", "profile.practitioner_arrangement": "room_renters" }, names)[0]!.value)
      .toBe("Instructors who rent studio time");
  });
});

describe("onboarding for an app business", () => {
  const apps: Answers = { ...fresh, businessType: "software" };
  const ids = (a: Answers) => visibleSteps(a).map((s) => s.id);

  it("asks where customers buy before sales tax, and skips the front-desk questions", () => {
    expect(visibleSections(apps).map((s) => s.id)).toEqual(
      ["business", "money", "offers", "sales_tax", "team", "tax_setup", "tax_income", "records", "assistance"]);
    for (const id of ["gift_cards", "gift_card_tracking", "packages", "hsa_fsa", "tax.tips_in_gross_receipts"]) expect(ids(apps)).not.toContain(id);
    expect(ids(apps)).toContain("retail");
    const titles = Object.fromEntries(visibleSteps(apps).map((s) => [s.id, s.title]));
    expect(titles.channels).toBe("Where do customers buy?");
    expect(titles.team).toBe("Who builds it with you?");
    expect(titles["tax.revenue_presentation"]).toBe("How should store commissions and processing fees appear?");
  });

  it("asks which stores, the commission and the reseller only for those channels", () => {
    expect(ids(apps)).not.toContain("app_stores");
    const both = { ...apps, "sources.paymentChannels": ["app_store", "reseller"] };
    expect(ids(both)).toEqual(expect.arrayContaining(["app_stores", "store_commission", "reseller"]));
  });

  it("skips sales tax when only stores and resellers sell, and asks it for direct sales", () => {
    const storesOnly = { ...apps, "sources.paymentChannels": ["app_store", "reseller"] };
    expect(visibleSections(storesOnly).map((s) => s.id)).not.toContain("sales_tax");
    expect(ids(storesOnly)).not.toContain("tax.sales_tax_in_gross_receipts");
    expect(taxQuestionApplies(storesOnly, "sales_tax_in_gross_receipts")).toBe(false);
    const direct = { ...apps, "sources.paymentChannels": ["app_store", "card_processor"] };
    expect(ids(direct)).toContain("collects_sales_tax");
  });

  it("doesn't count sales tax or tips as waiting for the preparer when they don't apply", () => {
    const storesOnly = { ...apps, "sources.paymentChannels": ["app_store"] };
    expect(countForPreparer(storesOnly)).toBe(countForPreparer({ ...fresh, "profile.collects_sales_tax": "no" }) - 1);
  });

  it("summarizes stores, commission and reseller on the review screen", () => {
    const a = {
      ...apps, "sources.paymentChannels": ["app_store", "reseller", "card_processor"], "sources.appStores": ["test_store", "other"],
      "sources.storeCommission": "1500", "sources.reseller": "other", "sources.resellerName": "Sample Reseller",
    };
    const lines = summarizeStep("money", a, { ...names, appStores: [{ key: "test_store", label: "Test Store" }], resellers: [] });
    expect(lines.find((l) => l.label === "Customers buy")!.value).toContain("Through an app store");
    expect(lines.find((l) => l.label === "App stores")!.value).toBe("Test Store; Another store (import its reports)");
    expect(lines.find((l) => l.label === "Store commission")!.value).toBe("15%");
    expect(lines.find((l) => l.label === "Reseller")!.value).toBe("Sample Reseller (import its files)");
    expect(briefSection("money", a, names)).toBe("App stores, reseller, own site");
  });
});

describe("onboarding for a business that does several kinds of work", () => {
  const ids = (a: Answers) => visibleSteps(a).map((s) => s.id);

  it("asks the front-desk questions when an app business also does client sessions", () => {
    const mixed: Answers = { ...fresh, businessType: "software", alsoDoes: ["creative"] };
    for (const id of ["gift_cards", "packages", "hsa_fsa", "tax.tips_in_gross_receipts"]) expect(ids(mixed)).toContain(id);
    expect(summarizeStep("business", mixed, names).find((l) => l.label === "Also does")?.value).toBe("Photography, design or creative work");
  });

  it("ignores the main type ticked again as another kind of work", () => {
    const same: Answers = { ...fresh, businessType: "software", alsoDoes: ["software"] };
    expect(ids(same)).not.toContain("gift_cards");
  });
});

describe("onboarding for a marketplace seller", () => {
  const shop: Answers = { ...fresh, businessType: "marketplace" };
  const ids = (a: Answers) => visibleSteps(a).map((s) => s.id);

  it("asks where customers buy first, what they sell, and skips the front desk and retail", () => {
    expect(visibleSections(shop).map((s) => s.id).slice(0, 3)).toEqual(["business", "money", "offers"]);
    for (const id of ["gift_cards", "packages", "hsa_fsa", "retail", "tax.tips_in_gross_receipts"]) expect(ids(shop)).not.toContain(id);
    expect(ids(shop)).toEqual(expect.arrayContaining(["marketplace_sells", "personal_items", "invoices"]));
    const titles = Object.fromEntries(visibleSteps(shop).map((s) => [s.id, s.title]));
    expect(titles.channels).toBe("Where do customers buy?");
    expect(titles.work_locations).toBe("Where do you work?");
    expect(titles["tax.revenue_presentation"]).toBe("How should marketplace fees and processing fees appear?");
  });

  it("asks which marketplaces only when they sell through them, and skips sales tax when only marketplaces sell", () => {
    expect(ids(shop)).not.toContain("marketplaces");
    const only = { ...shop, "sources.paymentChannels": ["marketplace"] };
    expect(ids(only)).toContain("marketplaces");
    expect(ids(only)).not.toContain("collects_sales_tax");
    expect(ids({ ...shop, "sources.paymentChannels": ["marketplace", "cash"] })).toContain("collects_sales_tax");
  });

  it("asks the marketplace questions when another kind of business also sells there", () => {
    const salon: Answers = { ...fresh, businessType: "hair", alsoDoes: ["marketplace"] };
    expect(ids(salon)).toEqual(expect.arrayContaining(["marketplace_sells", "personal_items", "retail", "gift_cards"]));
  });

  it("summarizes what they sell and which marketplaces", () => {
    const a: Answers = {
      ...shop, marketplaceSells: ["resale", "royalties"], "profile.sells_personal_items": "yes",
      "sources.paymentChannels": ["marketplace"], "sources.marketplaces": ["shop_a", "other"],
    };
    const offers = summarizeStep("offers", a, names);
    expect(offers.find((l) => l.label === "Sells on marketplaces")!.value).toBe("Things bought to resell, work paid as royalties");
    expect(offers.find((l) => l.label === "Personal things too")!.value).toBe("Yes");
    expect(offers.some((l) => l.label === "Physical products" || l.label === "Retail products")).toBe(false);
    const money = summarizeStep("money", a, { ...names, marketplaces: [{ key: "shop_a", label: "Shop A" }] });
    expect(money.find((l) => l.label === "Marketplaces")!.value).toBe("Shop A; Another marketplace (import its reports)");
    expect(briefSection("money", a, names)).toBe("Marketplaces");
    expect(briefSection("offers", a, names)).toContain("Things bought to resell");
  });
});
