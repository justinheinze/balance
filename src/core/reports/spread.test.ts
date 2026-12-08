import { describe, expect, it } from "vitest";
import { spreadSteps } from "./spread";

const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);

describe("a sale counted a month at a time", () => {
  it("counts a year's subscription over twelve months and holds the rest", () => {
    const steps = spreadSteps({ amountMinor: 10000, months: 12, soldOn: "2026-01-31", refunds: [] });
    expect(steps).toHaveLength(12);
    expect(steps[0]).toMatchObject({ date: "2026-01-31", kind: "sale", earnedMinor: 837, heldMinor: 9163 });
    // Short months land on their last day.
    expect(steps[1]).toMatchObject({ date: "2026-02-28", kind: "month", month: 2, earnedMinor: 833, heldMinor: -833 });
    expect(steps[11]!.date).toBe("2026-12-31");
    expect(sum(steps.map((s) => s.earnedMinor))).toBe(10000);
    expect(sum(steps.map((s) => s.heldMinor))).toBe(0);
  });

  it("a refund takes back the months counted so far and shrinks the rest", () => {
    const steps = spreadSteps({ amountMinor: 12000, months: 12, soldOn: "2026-01-10", refunds: [{ id: "r", amountMinor: 6000, on: "2026-03-20" }] });
    const refund = steps.find((s) => s.kind === "refund")!;
    // Three months counted by Mar 20: a quarter of the refund comes back out of income.
    expect(refund).toMatchObject({ date: "2026-03-20", earnedMinor: -1500, heldMinor: -4500, month: 3 });
    expect(steps.filter((s) => s.kind === "month" && s.month > 3).every((s) => s.earnedMinor === 500)).toBe(true);
    expect(sum(steps.map((s) => s.earnedMinor))).toBe(6000);
    expect(sum(steps.map((s) => s.heldMinor))).toBe(0);
  });

  it("a full refund leaves nothing counted", () => {
    const steps = spreadSteps({ amountMinor: 9999, months: 12, soldOn: "2026-05-05", refunds: [{ id: "r", amountMinor: 9999, on: "2026-05-06" }] });
    expect(sum(steps.map((s) => s.earnedMinor))).toBe(0);
    expect(sum(steps.map((s) => s.heldMinor))).toBe(0);
    expect(steps.filter((s) => s.kind === "month").every((s) => s.earnedMinor === 0)).toBe(true);
  });

  it("a refund after the term comes straight out of income", () => {
    const steps = spreadSteps({ amountMinor: 600, months: 3, soldOn: "2026-01-01", refunds: [{ id: "r", amountMinor: 200, on: "2026-09-01" }] });
    expect(steps.at(-1)).toMatchObject({ kind: "refund", earnedMinor: -200, heldMinor: 0 });
  });
});
