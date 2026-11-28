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
    expect(visibleSteps(fresh).length).toBe(ONBOARDING_STEPS.length - 2);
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
    expect(briefSection("offers", a, names)).toBe("Retail products, gift cards · 1 not sure yet");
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
