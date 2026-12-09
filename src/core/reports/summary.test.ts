import { describe, expect, it } from "vitest";
import { keptAgainst, pnlSentence, topLines } from "./summary";

const money = (v: number) => `$${(v / 100).toFixed(2)}`;
const t = (incomeMinor: number, expensesMinor: number) => ({ incomeMinor, expensesMinor, netMinor: incomeMinor - expensesMinor });

describe("pnlSentence", () => {
  it("says what came in, went out and was kept", () => {
    expect(pnlSentence(t(772925, 460369), money, "December 2026")).toBe("You took in $7729.25, spent $4603.69 and kept $3125.56.");
  });
  it("says a loss as what was spent past what came in", () => {
    expect(pnlSentence(t(10000, 15000), money, "May 2026")).toBe("You took in $100.00 and spent $150.00, which is $50.00 more than came in.");
  });
  it("handles an empty side", () => {
    expect(pnlSentence(t(0, 0), money, "May 2026")).toBe("Nothing came in or went out in May 2026.");
    expect(pnlSentence(t(0, 5000), money, "May 2026")).toBe("Nothing came in, and you spent $50.00.");
    expect(pnlSentence(t(5000, 0), money, "May 2026")).toBe("You took in $50.00 and kept all of it.");
  });
});

describe("keptAgainst", () => {
  it("compares what was kept", () => {
    expect(keptAgainst(t(1000, 0), t(600, 0), money, "November 2026")).toBe("That is $4.00 more than November 2026.");
    expect(keptAgainst(t(600, 0), t(1000, 0), money, "November 2026")).toBe("That is $4.00 less than November 2026.");
    expect(keptAgainst(t(600, 0), t(600, 0), money, "November 2026")).toBe("That is the same as November 2026.");
  });
  it("does not measure a period that is still running", () => {
    expect(keptAgainst(t(600, 0), t(1000, 0), money, "November 2026", true)).toBe("So far. November 2026 ended with $10.00 kept.");
    expect(keptAgainst(t(600, 0), t(1000, 1500), money, "November 2026", true)).toBe("So far. November 2026 ended $5.00 short.");
  });
  it("says nothing against an empty period", () => {
    expect(keptAgainst(t(600, 0), t(0, 0), money, "November 2026")).toBeNull();
  });
});

describe("topLines", () => {
  const rows = [5, 40, 10, 30, 20, 1, 2].map((a) => ({ a }));
  it("keeps the largest and totals the rest", () => {
    const r = topLines(rows, (x) => x.a);
    expect(r.top.map((x) => x.a)).toEqual([40, 30, 20, 10]);
    expect(r.rest.map((x) => x.a)).toEqual([5, 2, 1]);
    expect(r.restMinor).toBe(8);
  });
  it("does not fold a single leftover line", () => {
    const r = topLines(rows.slice(0, 5), (x) => x.a);
    expect(r.top).toHaveLength(5);
    expect(r.rest).toHaveLength(0);
  });
});
