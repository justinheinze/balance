import { describe, expect, it } from "vitest";
import { cadenceLabel, detectRecurring, expectedBetween, monthlyTotal, priceBands, type Charge } from "./recurring";

let n = 0;
const charge = (vendor: string, date: string, amountMinor: number): Charge => ({ expenseId: `e${++n}`, vendorId: vendor, vendor, date, amountMinor, categoryId: null });
const monthly = (vendor: string, months: string[], dayOfMonth: string, amount: number | number[]) =>
  months.map((m, i) => charge(vendor, `${m}-${dayOfMonth}`, Array.isArray(amount) ? amount[i]! : amount));
const M = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];

describe("finding recurring costs", () => {
  it("finds a steady monthly cost and says when the next is expected", () => {
    const [rent] = detectRecurring(monthly("Rent", M, "01", 285000), "2026-11-20");
    expect(rent).toMatchObject({ vendor: "Rent", cadence: "monthly", typicalMinor: 285000, varies: false, monthlyMinor: 285000, count: 6, nextOn: "2026-12-01", stopped: false, flags: [] });
    expect(cadenceLabel(rent!.cadence)).toBe("Every month");
  });
  it("finds weekly, two-weekly, quarterly and yearly costs", () => {
    const weekly = ["2026-10-07", "2026-10-14", "2026-10-21", "2026-10-28", "2026-11-04"].map((d) => charge("Linen", d, 9000));
    const fortnight = ["2026-09-04", "2026-09-18", "2026-10-02", "2026-10-16", "2026-10-30"].map((d) => charge("Payroll", d, 177600));
    const quarterly = ["2026-01-15", "2026-04-15", "2026-07-15", "2026-10-15"].map((d) => charge("Water", d, 21000));
    const yearly = ["2025-03-02", "2026-03-01"].map((d) => charge("License", d, 15000));
    const found = detectRecurring([...weekly, ...fortnight, ...quarterly, ...yearly], "2026-11-06");
    expect(Object.fromEntries(found.map((c) => [c.vendor, c.cadence]))).toEqual({ Linen: "weekly", Payroll: "every_two_weeks", Water: "quarterly", License: "yearly" });
    expect(found.find((c) => c.vendor === "Linen")!.monthlyMinor).toBe(39000);
    expect(found.find((c) => c.vendor === "License")!.monthlyMinor).toBe(1250);
    expect(found.find((c) => c.vendor === "License")!.nextOn).toBe("2027-03-01");
    expect(found.find((c) => c.vendor === "Water")!.nextOn).toBe("2027-01-15");
    // Biggest monthly cost first.
    expect(found.map((c) => c.vendor)).toEqual(["Payroll", "Linen", "Water", "License"]);
  });
  it("ignores one-offs and costs with no rhythm", () => {
    const odd = ["2026-02-20", "2026-03-03", "2026-07-19", "2026-11-04"].map((d) => charge("Cafe", d, 5200));
    expect(detectRecurring([...odd, charge("Table", "2026-03-03", 148000), ...monthly("Two", M.slice(0, 2), "05", 900)], "2026-11-20")).toEqual([]);
  });
  it("uses the middle of recent amounts for a bill that moves around", () => {
    const [power] = detectRecurring(monthly("Power", M, "12", [16700, 25100, 24000, 21000, 18000, 19900]), "2026-11-20");
    expect(power).toMatchObject({ varies: true, typicalMinor: 19900, flags: [] });
  });
  it("copes with a skipped month", () => {
    const [ads] = detectRecurring(monthly("Ads", ["2026-04", "2026-05", "2026-06", "2026-07", "2026-09", "2026-10", "2026-11"], "08", 15000), "2026-11-20");
    expect(ads).toMatchObject({ cadence: "monthly", count: 7 });
  });
});

describe("what to look at", () => {
  it("flags a price rise or drop on a steady cost", () => {
    const [up] = detectRecurring(monthly("Software", M, "03", [5900, 5900, 5900, 5900, 5900, 6900]), "2026-11-20");
    expect(up!.flags).toEqual([{ kind: "price_up", fromMinor: 5900, toMinor: 6900 }]);
    expect(up!.typicalMinor).toBe(6900);
    const [down] = detectRecurring(monthly("Phone", M, "18", [9450, 9450, 9450, 9450, 9450, 7000]), "2026-11-20");
    expect(down!.flags[0]).toMatchObject({ kind: "price_down" });
    // A few cents isn't news.
    expect(detectRecurring(monthly("Host", M, "03", [2000, 2000, 2000, 2000, 2000, 2020]), "2026-11-20")[0]!.flags).toEqual([]);
  });
  it("flags one that hasn't shown up, after a few days' grace", () => {
    const rent = monthly("Rent", M.slice(0, 5), "01", 285000);
    expect(detectRecurring(rent, "2026-11-05")[0]!.flags).toEqual([]);
    expect(detectRecurring(rent, "2026-11-09")[0]!.flags).toEqual([{ kind: "missed", expectedOn: "2026-11-01" }]);
  });
  it("calls it stopped after two missed cycles, and leaves it out of the monthly total", () => {
    const old = monthly("Gym", ["2026-03", "2026-04", "2026-05", "2026-06"], "10", 4000);
    const costs = detectRecurring([...old, ...monthly("Rent", M, "01", 285000)], "2026-11-20");
    expect(costs.map((c) => [c.vendor, c.stopped, c.nextOn])).toEqual([["Rent", false, "2026-12-01"], ["Gym", true, null]]);
    expect(costs[1]!.flags).toEqual([]);
    expect(monthlyTotal(costs)).toBe(285000);
  });
  it("flags a recent double charge and counts it once", () => {
    const list = [...monthly("Software", M, "03", 5900), charge("Software", "2026-11-04", 5900)];
    const [c] = detectRecurring(list, "2026-11-20");
    expect(c!.count).toBe(6);
    expect(c!.flags).toEqual([{ kind: "possible_duplicate", expenseIds: [list[5]!.expenseId, list[6]!.expenseId], on: "2026-11-04" }]);
    expect(c!.nextOn).toBe("2026-12-03");
  });
});

describe("one vendor, several costs", () => {
  it("splits by price band", () => {
    const fee = monthly("Bank", M, "25", 1500);
    const loan = monthly("Bank", M, "28", 200000);
    expect(priceBands([...fee, ...loan]).map((b) => b.length)).toEqual([6, 6]);
    const costs = detectRecurring([...fee, ...loan], "2026-11-29");
    expect(costs.map((c) => [c.typicalMinor, c.cadence, c.key])).toEqual([[200000, "monthly", "Bank:1"], [1500, "monthly", "Bank:0"]]);
  });
});

describe("looking ahead", () => {
  it("lists each expected charge in a window", () => {
    const costs = detectRecurring([...monthly("Rent", M, "01", 285000), ...["2026-10-28", "2026-11-04", "2026-11-11", "2026-11-18"].map((d) => charge("Linen", d, 9000))], "2026-11-20");
    const ahead = expectedBetween(costs, "2026-11-20", "2026-12-20");
    expect(ahead.map((x) => `${x.on} ${x.vendor}`)).toEqual(["2026-11-25 Linen", "2026-12-01 Rent", "2026-12-02 Linen", "2026-12-09 Linen", "2026-12-16 Linen"]);
  });
  it("expects an overdue one now, once, and skips a stopped one", () => {
    const costs = detectRecurring([...monthly("Rent", M.slice(0, 5), "01", 285000), ...monthly("Gym", ["2026-03", "2026-04", "2026-05"], "10", 4000)], "2026-11-12");
    expect(expectedBetween(costs, "2026-11-12", "2026-12-12")).toMatchObject([
      { key: "Rent", vendor: "Rent", on: "2026-11-12", amountMinor: 285000 },
      { key: "Rent", vendor: "Rent", on: "2026-12-01", amountMinor: 285000 },
    ]);
  });
});
