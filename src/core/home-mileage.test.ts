import { afterAll, describe, expect, it } from "vitest";
import { Ledger } from "./ledger";
import { app, closePools, hasDb, newBusiness } from "../../tests/helpers/db";
import { addTrip, HomeFactsInput, loadHomeAndMileage, parseWorkLocations, saveHomeFacts, TripInput, voidTrip } from "./home-mileage";

describe("home and mileage input", () => {
  it("reads facts and trips as typed, leaving blanks for the preparer", () => {
    expect(parseWorkLocations(["home", "nonsense", "clients"])).toEqual(["home", "clients"]);
    expect(parseWorkLocations([])).toBeNull();
    const f = HomeFactsInput.parse({ taxYear: "2026", workspaceSqFt: "180", homeSqFt: "", monthsUsed: "", usedOnlyForBusiness: "unsure", note: "" });
    expect(f).toMatchObject({ workspaceSqFt: 180, homeSqFt: null, monthsUsed: null, usedOnlyForBusiness: null, note: null });
    expect(HomeFactsInput.safeParse({ taxYear: 2026, workspaceSqFt: "900", homeSqFt: "800", monthsUsed: "", usedOnlyForBusiness: "yes", note: "" }).success).toBe(false);
    expect(TripInput.parse({ date: "2026-11-20", miles: "12.5", purpose: "Client visit" }).miles).toBe(12.5);
    expect(TripInput.safeParse({ date: "2026-11-20", miles: "0", purpose: "x" }).success).toBe(false);
  });
});

describe.skipIf(!hasDb)("home and mileage in the database", () => {
  afterAll(closePools);

  it("keeps each business's facts and trips to itself, and voids rather than deletes", async () => {
    const a = await newBusiness("Home Salon A (fake)", "hair");
    const b = await newBusiness("Home Salon B (fake)", "hair");
    const ledger = new Ledger(app());
    const actorA = { userId: a.ownerUserId, businessId: a.businessId };
    const actorB = { userId: b.ownerUserId, businessId: b.businessId };
    const tripId = await ledger.tx(actorA, async (db) => {
      await saveHomeFacts(db, a.businessId, a.ownerUserId, HomeFactsInput.parse({ taxYear: 2026, workspaceSqFt: "150", homeSqFt: "1200", monthsUsed: "12", usedOnlyForBusiness: "yes", note: "" }));
      await db.query("SELECT app.seed_home_categories($1)", [a.businessId]);
      return addTrip(db, a.businessId, a.ownerUserId, TripInput.parse({ date: "2026-03-04", miles: "8.4", purpose: "Supply run" }));
    });
    await ledger.tx(actorA, async (db) => {
      const h = await loadHomeAndMileage(db, a.businessId, 2026);
      expect(h.totalMiles).toBe(8.4);
      expect(h.homeCosts).toHaveLength(5);
      await expect(db.query("DELETE FROM mileage_trips WHERE id = $1", [tripId])).rejects.toThrow();
    });
    await ledger.tx(actorB, async (db) => {
      const h = await loadHomeAndMileage(db, a.businessId, 2026);
      expect(h.trips).toHaveLength(0);
      expect(h.facts).toBeNull();
      expect(await voidTrip(db, a.businessId, tripId)).toBe(false);
    });
    await ledger.tx(actorA, async (db) => {
      expect(await voidTrip(db, a.businessId, tripId)).toBe(true);
      expect((await loadHomeAndMileage(db, a.businessId, 2026)).totalMiles).toBe(0);
    });
  });
});
