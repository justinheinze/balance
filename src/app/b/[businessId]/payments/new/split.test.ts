import { describe, expect, it } from "vitest";
import { splitAmounts } from "./split";

describe("splitAmounts", () => {
  it("recalculates the last method when a tip changes", () => {
    expect(splitAmounts(12000, [10000, 0], true).values).toEqual([10000, 2000]);
    expect(splitAmounts(12550, [10000, 0], true)).toEqual({ values: [10000, 2550], difference: 0 });
  });

  it("keeps explicit amounts and reports underpayment and overpayment", () => {
    expect(splitAmounts(12000, [10000, 1500], false).difference).toBe(500);
    expect(splitAmounts(12000, [10000, 2500], false).difference).toBe(-500);
    expect(splitAmounts(12000, [12500, 0], true)).toEqual({ values: [12500, 0], difference: -500 });
  });

  it("handles more than two methods and returns to one method", () => {
    expect(splitAmounts(1000, [333, 333, 0], true).values).toEqual([333, 333, 334]);
    expect(splitAmounts(1000, [333], true)).toEqual({ values: [1000], difference: 0 });
  });

  it("does not calculate a remainder for an invalid amount", () => {
    expect(splitAmounts(1000, [null, 0], true)).toEqual({ values: [null, null], difference: null });
    expect(splitAmounts(null, [200, 0], true).difference).toBeNull();
  });
});
