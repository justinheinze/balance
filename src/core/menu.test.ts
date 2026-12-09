import { describe, expect, it } from "vitest";
import { businessShape } from "./menu";

describe("menu shape from onboarding answers", () => {
  it("keeps the team pages for an appointment business that hasn't said", () => {
    const s = businessShape({ business_type: "wellness" });
    expect(s).toMatchObject({ team: true, tips: true, packages: true, giftCards: true, solo: false, homeOrRoad: false });
  });

  it("drops the team pages and tips for a one-person business", () => {
    const s = businessShape({ business_type: "hair", practitioner_arrangement: "owner_only", work_locations: ["home"] });
    expect(s).toMatchObject({ solo: true, team: false, tips: false, homeOrRoad: true });
  });

  it("waits for a real answer before showing contractors to an app business", () => {
    expect(businessShape({ business_type: "software" }).team).toBe(false);
    expect(businessShape({ business_type: "software", practitioner_arrangement: "unsure" }).team).toBe(false);
    const hired = businessShape({ business_type: "software", practitioner_arrangement: "contractors" });
    expect(hired.team).toBe(true);
    // Contractors who build apps don't get tips.
    expect(hired.tips).toBe(false);
  });

  it("covers every kind of work one business does", () => {
    const both = businessShape({ business_type: "creative", also_does: ["software"] });
    expect(both).toMatchObject({ apps: true, services: true, team: true, tips: true, kinds: ["creative", "software"] });
    const appsFirst = businessShape({ business_type: "software", also_does: ["creative", "software"] });
    expect(appsFirst).toMatchObject({ apps: true, services: true, team: true, kinds: ["software", "creative"] });
    expect(businessShape({ business_type: "software", also_does: ["nonsense"] }).services).toBe(false);
  });

  it("treats marketplace selling like apps: no front desk, team only when asked", () => {
    const s = businessShape({ business_type: "marketplace" });
    expect(s).toMatchObject({ marketplace: true, items: true, services: false, team: false, apps: false });
    expect(businessShape({ business_type: "marketplace", marketplace_sells: ["royalties"] }).items).toBe(false);
    expect(businessShape({ business_type: "marketplace", marketplace_sells: ["royalties", "resale"] }).items).toBe(true);
    const books = businessShape({ business_type: "software", also_does: ["marketplace"], marketplace_sells: ["royalties"] });
    expect(books).toMatchObject({ apps: true, marketplace: true, items: false, services: false });
    expect(businessShape({ business_type: "hair", also_does: ["marketplace"] })).toMatchObject({ services: true, marketplace: true, items: true });
  });

  it("follows the packages and gift card answers", () => {
    const s = businessShape({ business_type: "software", sells_packages: false, sells_gift_cards: false });
    expect(s).toMatchObject({ packages: false, giftCards: false });
    expect(businessShape({ business_type: "fitness", sells_packages: true, sells_gift_cards: false })).toMatchObject({ packages: true, giftCards: false });
  });

  it("treats a missing profile as a wellness business made before types existed", () => {
    expect(businessShape(null)).toMatchObject({ type: "wellness", team: true, apps: false });
  });
});
