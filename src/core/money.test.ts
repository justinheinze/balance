import { describe, expect, it } from "vitest";
import { MoneyParseError, formatMoney, parseAmount } from "./money";

describe("parseAmount", () => {
  it.each([
    ["110.00", 11000], ["$1,234.56", 123456], ["1234.5", 123450], ["-12.00", -1200], ["-$12", -1200],
    ["(10.00)", -1000], ["12.00-", -1200], ["USD 5", 500], [".99", 99], ["0", 0], ["$0.00", 0],
  ])("%s -> %i cents", (input, expected) => expect(parseAmount(input, "USD")).toBe(expected));

  it("reads comma decimals only when told to", () => {
    expect(parseAmount("1.234,56", "EUR", { decimalSeparator: "," })).toBe(123456);
    expect(() => parseAmount("12,5", "USD")).toThrow(MoneyParseError);
  });

  it("never rounds", () => {
    expect(() => parseAmount("1.005", "USD")).toThrow(/decimal places/);
    expect(parseAmount("1.050", "USD")).toBe(105);
  });

  it("respects currencies without cents", () => expect(parseAmount("1,500", "JPY")).toBe(1500));

  it.each(["", "abc", "1,23.00", "12.3.4", "--5"])("refuses %j", (input) =>
    expect(() => parseAmount(input, "USD")).toThrow(MoneyParseError));
});

describe("formatMoney", () => {
  it("formats minor units", () => expect(formatMoney(-123456, "USD")).toBe("-$1,234.56"));
});
