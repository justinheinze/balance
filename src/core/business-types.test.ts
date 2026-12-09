import { describe, expect, it } from "vitest";
import { BUSINESS_TYPE_INFO, BUSINESS_TYPES, OFFERED_BUSINESS_TYPES, businessTypeInfo, headingTerms, isSellingType, parseMarketplaceSells } from "./business-types";
import { preparerQuestions } from "./onboarding";
import { payArrangements } from "./practitioners";

describe("business types", () => {
  it("falls back to wellness for businesses made before types existed", () => {
    expect(businessTypeInfo(undefined).terms.people).toBe("practitioners");
    expect(businessTypeInfo("nonsense").terms.rentLabel).toBe("Room rent");
    expect(headingTerms(BUSINESS_TYPE_INFO.hair.terms)).toEqual({ Person: "Stylist", People: "Stylists" });
  });

  it("words the renter arrangement and preparer questions for the type", () => {
    const rents = (t: (typeof BUSINESS_TYPES)[number]) => payArrangements(BUSINESS_TYPE_INFO[t].terms).find((a) => a.value === "room_renter")!.label;
    expect(rents("wellness")).toBe("Rents a room");
    expect(rents("hair")).toBe("Rents a chair");
    expect(rents("fitness")).toBe("Rents studio time");
    const qs = preparerQuestions({
      askPreparer: [], values: {}, confirmed: {}, terms: BUSINESS_TYPE_INFO.hair.terms,
      profile: { sells_retail: null, collects_sales_tax: null, sells_gift_cards: null, sells_packages: null, practitioner_arrangement: null, accepts_hsa_fsa: null },
    });
    expect(qs.find((q) => q.topic === "room_rent")!.question).toContain("chair rent from stylists");
    expect(qs.find((q) => q.topic === "practitioners")!.question).toContain("Are stylists correctly classified");
  });
});

describe("app businesses", () => {
  it("words the team and retail questions for an app business", () => {
    const t = BUSINESS_TYPE_INFO.software.terms;
    expect(t.teamQuestion).toBe("Who builds it with you?");
    expect(headingTerms(t)).toEqual({ Person: "Contractor", People: "Contractors" });
  });

  it("is offered in onboarding", () => {
    expect(OFFERED_BUSINESS_TYPES).toContain("software");
  });
});

describe("marketplace sellers", () => {
  const profile = { sells_retail: true, collects_sales_tax: false, sells_gift_cards: false, sells_packages: false, practitioner_arrangement: "owner_only", accepts_hsa_fsa: false };
  const topics = (business: Parameters<typeof preparerQuestions>[0]["business"]) =>
    preparerQuestions({ askPreparer: [], values: {}, confirmed: {}, profile, business }).map((q) => q.topic);

  it("is offered in onboarding, with no front desk", () => {
    expect(OFFERED_BUSINESS_TYPES).toContain("marketplace");
    expect(isSellingType("marketplace")).toBe(true);
    expect(isSellingType("hair")).toBe(false);
  });

  it("asks the preparer about inventory, the 1099-K and personal sales, never deciding them", () => {
    const t = topics({ type: "marketplace", paymentChannels: ["marketplace"], marketplaceSells: ["resale"], sellsPersonalItems: true });
    expect(t).toEqual(expect.arrayContaining(["marketplace_sales_gross", "inventory_method", "marketplace_1099k", "personal_sales"]));
    expect(t).not.toContain("royalty_income");
    expect(t).not.toContain("tips_in_gross_receipts");
    expect(t).not.toContain("hsa_fsa");
  });

  it("asks only about royalties for an author with no goods", () => {
    const t = topics({ type: "software", paymentChannels: ["app_store", "marketplace"], alsoDoes: ["marketplace"], marketplaceSells: ["royalties"], sellsPersonalItems: false });
    expect(t).toContain("royalty_income");
    expect(t).toContain("store_sales_gross");
    expect(t).not.toContain("inventory_method");
    expect(t).not.toContain("personal_sales");
  });

  it("keeps the answers it understands", () => {
    expect(parseMarketplaceSells(["royalties", "nonsense", "resale"])).toEqual(["resale", "royalties"]);
    expect(parseMarketplaceSells([])).toBeNull();
  });
});
