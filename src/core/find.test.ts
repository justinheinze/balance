import { describe, expect, it } from "vitest";
import { likePattern, parseFind } from "./find";

describe("parseFind", () => {
  it("reads an amount, with or without a dollar sign, commas or cents", () => {
    expect(parseFind("95", "USD")).toEqual({ text: "95", amountMinor: 9500 });
    expect(parseFind(" $72.99 ", "USD")).toEqual({ text: "$72.99", amountMinor: 7299 });
    expect(parseFind("1,200", "USD").amountMinor).toBe(120000);
  });
  it("treats words as words", () => {
    expect(parseFind("Jamie", "USD")).toEqual({ text: "jamie", amountMinor: null });
    expect(parseFind("room 12", "USD").amountMinor).toBeNull();
  });
  it("does not search for a single letter, or for zero", () => {
    expect(parseFind("j", "USD")).toEqual({ text: null, amountMinor: null });
    expect(parseFind("0", "USD")).toEqual({ text: null, amountMinor: null });
    expect(parseFind("5", "USD")).toEqual({ text: null, amountMinor: 500 });
  });
});

describe("likePattern", () => {
  it("makes wildcards match themselves", () => {
    expect(likePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });
});
