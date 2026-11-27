import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { Ledger, manualConnection } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import { preparerQuestions } from "@/core/onboarding";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { currentEstimateYear, estimatePeriods, estimateWorksheet, setAside } from "./estimates";

const ctx = { timeZone: "America/Chicago", fiscalYearStartMonth: 1 };

describe("estimate periods", () => {
  it("splits a calendar year into quarters", () => {
    expect(estimatePeriods(2026, "quarters", ctx).map((p) => [p.from, p.to, p.label])).toEqual([
      ["2026-01-01", "2026-04-01", "Jan–Mar 2026"],
      ["2026-04-01", "2026-07-01", "Apr–Jun 2026"],
      ["2026-07-01", "2026-10-01", "Jul–Sep 2026"],
      ["2026-10-01", "2027-01-01", "Oct–Dec 2026"],
    ]);
  });
  it("follows a July fiscal year", () => {
    const p = estimatePeriods(2026, "quarters", { ...ctx, fiscalYearStartMonth: 7 });
    expect(p[0]).toMatchObject({ from: "2026-07-01", label: "Jul–Sep 2026" });
    expect(p[2]).toMatchObject({ from: "2027-01-01", to: "2027-04-01" });
  });
  it("offers the uneven split", () => {
    expect(estimatePeriods(2026, "uneven", ctx).map((p) => p.label)).toEqual(["Jan–Mar 2026", "Apr–May 2026", "Jun–Aug 2026", "Sep–Dec 2026"]);
  });
  it("sets nothing aside on a loss, and rounds to the cent", () => {
    expect(setAside(-5000, 2500)).toBe(0);
    expect(setAside(10001, 2250)).toBe(2250);
  });
  it("opens on the year today is in", () => {
    const jan = DateTime.fromISO("2027-01-10T12:00:00", { zone: "America/Chicago" });
    expect(currentEstimateYear("quarters", ctx, jan)).toBe(2027);
    expect(currentEstimateYear("quarters", { ...ctx, fiscalYearStartMonth: 7 }, jan)).toBe(2026);
  });
});

describe("preparer questions for estimates", () => {
  const profile = { sells_retail: false, collects_sales_tax: false, sells_gift_cards: false, sells_packages: false, practitioner_arrangement: "owner_only", accepts_hsa_fsa: false };
  it("asks about the rate until one is set", () => {
    const q = preparerQuestions({ askPreparer: [], values: {}, confirmed: {}, profile, estimates: { bps: null, periods: "quarters" } });
    expect(q.find((x) => x.topic === "estimate_set_aside")?.currentSetting).toContain("Not set");
    const set = preparerQuestions({ askPreparer: [], values: {}, confirmed: {}, profile, estimates: { bps: 2250, periods: "quarters" } });
    expect(set.find((x) => x.topic === "estimate_set_aside")).toBeUndefined();
    const asked = preparerQuestions({ askPreparer: ["estimate_set_aside", "estimate_periods"], values: {}, confirmed: {}, profile, estimates: { bps: 2250, periods: "uneven" } });
    expect(asked.find((x) => x.topic === "estimate_set_aside")?.currentSetting).toBe("22.5% of profit");
    expect(asked.find((x) => x.topic === "estimate_periods")?.currentSetting).toContain("Apr–May");
  });
});

describe.skipIf(!hasDb)("estimate worksheet", () => {
  afterAll(closePools);

  // 2026: Q1 earns 1,000.00 of services with 200.00 of supplies; Q2 has a
  // 300.00 expense and nothing else (a loss); Q3 earns 500.00. Estimated
  // payments of 150.00 (Apr 15) and 50.00 (Sep 15) are recorded, off the P&L.
  async function seeded() {
    const biz = await newBusiness();
    const b = biz.businessId;
    const actor = { userId: biz.ownerUserId, businessId: b };
    const ledger = new Ledger(app());
    const conn = manualConnection(b);
    const cat = async (key: string) => (await owner().query("SELECT id FROM categories WHERE business_id = $1 AND template_key = $2", [b, key])).rows[0].id as string;
    const est = await cat("eq_estimated_tax"), supplies = await cat("exp_supplies");
    const inputs = [];
    for (const body of [
      { entryType: "payment", entryId: randomUUID(), occurredAt: "2026-02-10T10:00:00-06:00", lines: [{ kind: "service", amountMinor: 100000 }], tenders: [{ tender: "card", amountMinor: 100000 }] },
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2026-03-01", lines: [{ categoryId: supplies, amountMinor: 20000 }] },
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2026-05-01", lines: [{ categoryId: supplies, amountMinor: 30000 }] },
      { entryType: "payment", entryId: randomUUID(), occurredAt: "2026-08-10T10:00:00-06:00", lines: [{ kind: "service", amountMinor: 50000 }], tenders: [{ tender: "cash", amountMinor: 50000 }] },
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2026-04-15", memo: "Q1 estimate", lines: [{ categoryId: est, amountMinor: 15000 }] },
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2026-09-15", memo: "Q3 estimate", lines: [{ categoryId: est, amountMinor: 5000 }] },
    ]) inputs.push(...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn)));
    const res = await ledger.ingest(actor, manualAdapter, conn, inputs);
    expect(res.failed).toEqual([]);
    return { b, actor, ledger };
  }
  const nov = DateTime.fromISO("2026-11-27T12:00:00", { zone: "America/Chicago" });

  it("shows profit and payments only until a rate is set", async () => {
    const { b, actor, ledger } = await seeded();
    const w = await ledger.tx(actor, (db) => estimateWorksheet(db, b, 2026, nov));
    expect(w.rateBps).toBeNull();
    expect(w.askPreparer.rate).toBe(true);
    expect(w.rows.map((r) => [r.netMinor, r.ytdNetMinor, r.paidMinor, r.setAsideToDateMinor, r.when])).toEqual([
      [80000, 80000, 0, null, "past"],
      [-30000, 50000, 15000, null, "past"],
      [50000, 100000, 5000, null, "past"],
      [0, 100000, 0, null, "current"],
    ]);
    expect(w.paymentsCategory?.name).toBe("Estimated tax payments");
  });

  it("sets aside the owner's rate of year-to-date profit", async () => {
    const { b, actor, ledger } = await seeded();
    await owner().query("UPDATE business_tax_settings SET estimate_set_aside_bps = 2500 WHERE business_id = $1", [b]);
    const w = await ledger.tx(actor, (db) => estimateWorksheet(db, b, 2026, nov));
    expect(w.rows.map((r) => [r.setAsideMinor, r.setAsideToDateMinor, r.paidToDateMinor])).toEqual([
      [20000, 20000, 0],
      [-7500, 12500, 15000],
      [12500, 25000, 20000],
      [0, 25000, 20000],
    ]);
  });

  it("splits by the uneven periods when chosen", async () => {
    const { b, actor, ledger } = await seeded();
    await owner().query("UPDATE business_tax_settings SET estimate_periods = 'uneven' WHERE business_id = $1", [b]);
    const w = await ledger.tx(actor, (db) => estimateWorksheet(db, b, 2026, nov));
    expect(w.rows.map((r) => [r.label, r.netMinor, r.paidMinor])).toEqual([
      ["Jan–Mar 2026", 80000, 0],
      ["Apr–May 2026", -30000, 15000],
      ["Jun–Aug 2026", 50000, 0],
      ["Sep–Dec 2026", 0, 5000],
    ]);
  });

  it("refuses a rate over 100%", async () => {
    const { b } = await seeded();
    await expect(owner().query("UPDATE business_tax_settings SET estimate_set_aside_bps = 10001 WHERE business_id = $1", [b])).rejects.toThrow();
  });
});
