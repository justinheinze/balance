import { describe, expect, it } from "vitest";
import { BUSINESS_TYPE_INFO, BUSINESS_TYPES, OFFERED_BUSINESS_TYPES, businessTypeInfo, headingTerms } from "./business-types";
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

  it("isn't offered in onboarding until onboarding asks app questions", () => {
    expect(BUSINESS_TYPES).toContain("software");
    expect(OFFERED_BUSINESS_TYPES).not.toContain("software");
    expect(OFFERED_BUSINESS_TYPES).toEqual(["wellness", "hair", "beauty", "fitness", "other"]);
  });
});
