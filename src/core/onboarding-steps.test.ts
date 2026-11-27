import { describe, expect, it } from "vitest";
import { countForPreparer, ONBOARDING_STEPS, summarizeStep, taxQuestionApplies, visibleSteps, type Answers } from "./onboarding-steps";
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
  it("ends with the review step and has unique ids", () => {
    expect(ONBOARDING_STEPS.at(-1)?.id).toBe("review");
    expect(new Set(ONBOARDING_STEPS.map((s) => s.id)).size).toBe(ONBOARDING_STEPS.length);
    expect(visibleSteps(fresh).length).toBe(ONBOARDING_STEPS.length);
  });

  it("puts assistance just before review and lists the helpers turned on", () => {
    expect(ONBOARDING_STEPS.at(-2)?.id).toBe("assistance");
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
    expect(team.title).toBe("Who does your clients' hair");
    expect(team.intro).toContain("stylists");
    expect(summarizeStep("team", salon, names)).toEqual([{ label: "Hair done by", value: "Stylists who rent a chair", open: false }]);
    expect(summarizeStep("business", salon, names)).toContainEqual({ label: "Kind of business", value: "Hair salon or barber", open: false });
    expect(visibleSteps(fresh).find((s) => s.id === "team")!.title).toBe("Who does the treatments");
    expect(summarizeStep("team", { ...fresh, businessType: "fitness", "profile.practitioner_arrangement": "room_renters" }, names)[0]!.value)
      .toBe("Instructors who rent studio time");
  });
});
