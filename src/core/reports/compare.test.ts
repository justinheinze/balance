import { describe, expect, it } from "vitest";
import { alignRows, change, monthsFor, otherPeriod, trailingMonths, trendGeometry, yearBefore } from "./compare";
import { customPeriod, monthPeriod, quarterPeriod, yearPeriod } from "./period";

const ctx = { timeZone: "America/Chicago", fiscalYearStartMonth: 1 };
const july = { timeZone: "America/Chicago", fiscalYearStartMonth: 7 };

describe("periods to compare with", () => {
  it("finds the period before", () => {
    expect(otherPeriod(monthPeriod(2026, 1), ctx, "prev").label).toBe("December 2025");
    expect(otherPeriod(quarterPeriod(2026, 1), ctx, "prev").short).toBe("Q4 2025");
  });
  it("finds the same period a year earlier", () => {
    expect(yearBefore(monthPeriod(2026, 11), ctx).label).toBe("November 2025");
    expect(yearBefore(quarterPeriod(2026, 3), ctx).short).toBe("Q3 2025");
    expect(yearBefore(yearPeriod(2026, july), july)).toMatchObject({ from: "2025-07-01", to: "2026-07-01" });
    expect(yearBefore(customPeriod("2026-03-03", "2026-03-20")!, ctx)).toMatchObject({ from: "2025-03-03", to: "2025-03-21" });
  });
  it("handles a range that ends on Feb 29", () => {
    expect(yearBefore(customPeriod("2024-02-01", "2024-02-29")!, ctx)).toMatchObject({ from: "2023-02-01", to: "2023-03-01" });
  });
});

describe("month by month", () => {
  it("shows six months ending with a single month", () => {
    const m = monthsFor(monthPeriod(2026, 2));
    expect(m.map((p) => p.from)).toEqual(["2025-09-01", "2025-10-01", "2025-11-01", "2025-12-01", "2026-01-01", "2026-02-01"]);
  });
  it("shows the months inside a quarter or a year", () => {
    expect(monthsFor(quarterPeriod(2026, 2)).map((p) => p.short)).toEqual(["April", "May", "June"]);
    expect(monthsFor(yearPeriod(2026, july)).length).toBe(12);
    expect(monthsFor(yearPeriod(2026, july))[0]!.from).toBe("2026-07-01");
  });
  it("keeps the last twelve of a longer range", () => {
    const m = monthsFor(customPeriod("2025-01-15", "2026-06-10")!);
    expect(m.length).toBe(12);
    expect(m[0]!.from).toBe("2025-07-01");
    expect(m[11]!.from).toBe("2026-06-01");
  });
  it("gives twelve months for the trend", () => {
    const m = trailingMonths(quarterPeriod(2026, 1));
    expect(m[0]!.from).toBe("2025-04-01");
    expect(m[11]!.from).toBe("2026-03-01");
  });
});

describe("lining rows up", () => {
  it("fills zero where a period has no such row and keeps the first order", () => {
    const rows = alignRows([
      [{ categoryId: "a", name: "Services", amountMinor: 500 }, { categoryId: "b", name: "Retail", amountMinor: 200 }],
      [{ categoryId: "c", name: "Rent", amountMinor: 90 }, { categoryId: "a", name: "Services", amountMinor: 400 }],
    ]);
    expect(rows.map((r) => [r.name, r.amounts])).toEqual([["Services", [500, 400]], ["Retail", [200, 0]], ["Rent", [0, 90]]]);
  });
});

describe("change", () => {
  it("gives the difference and a whole percent", () => {
    expect(change(1500, 1000)).toEqual({ minor: 500, pct: 50 });
    expect(change(500, 1000)).toEqual({ minor: -500, pct: -50 });
    expect(change(-1500, -1000)).toEqual({ minor: -500, pct: -50 });
  });
  it("gives no percent from zero or across a sign flip", () => {
    expect(change(700, 0)).toEqual({ minor: 700, pct: null });
    expect(change(300, -200)).toEqual({ minor: 500, pct: null });
  });
});

describe("trend bars", () => {
  const point = (netMinor: number) => ({ period: monthPeriod(2026, 1), totals: { incomeMinor: 0, expensesMinor: 0, netMinor } });
  it("puts profits above the zero line and losses below, on one scale", () => {
    const g = trendGeometry([point(300), point(-100), point(0)], 300, 100, 0);
    expect(g.zeroY).toBe(75);
    expect(g.bars[0]).toMatchObject({ x: 0, y: 0, height: 75, width: 100 });
    expect(g.bars[1]).toMatchObject({ x: 100, y: 75, height: 25 });
    expect(g.bars[2]!.height).toBe(0);
  });
  it("copes with nothing to show", () => {
    const g = trendGeometry([point(0), point(0)], 200, 80);
    expect(g.zeroY).toBe(80);
    expect(g.bars.every((b) => b.height === 0)).toBe(true);
  });
});
