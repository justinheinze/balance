import { describe, expect, it } from "vitest";
import { canRepeat, repeatLine, type RepeatPayment } from "./payments";

const line = (over: Partial<RepeatPayment["lines"][number]> = {}): RepeatPayment["lines"][number] => ({
  kind: "service", amountMinor: 9500, practitionerId: null, practitioner: null, categoryId: null, category: null, taxable: null, salesTaxRateId: null, ...over,
});
const kind = (k: string) => ({ service: "Service", product: "Product" })[k] ?? k;
const tender = (t: string) => ({ card: "Card", cash: "Cash" })[t] ?? t;

describe("repeatLine", () => {
  it("says the category, how it was paid and who it was with", () => {
    const p = { lines: [line({ category: "Massage services", practitioner: "Avery Sample" })], tenders: [{ tender: "card", amountMinor: 9500 }] };
    expect(repeatLine(p, kind, tender)).toBe("Massage services, card, with Avery");
  });
  it("falls back to the kind, and mentions a tip and a split", () => {
    const p = {
      lines: [line({ kind: "tip", amountMinor: 1500 }), line({ kind: "product" })],
      tenders: [{ tender: "card", amountMinor: 6000 }, { tender: "cash", amountMinor: 5000 }],
    };
    expect(repeatLine(p, kind, tender)).toBe("Product, tip, split");
  });
});

describe("canRepeat", () => {
  const paid = [{ tender: "card", amountMinor: 9500 }];
  it("allows plain services and products", () => {
    expect(canRepeat({ lines: [line()], tenders: paid })).toBe(true);
  });
  it("leaves out gift cards and packages, which point at one card or package", () => {
    expect(canRepeat({ lines: [line({ kind: "gift_card_sale" })], tenders: paid })).toBe(false);
    expect(canRepeat({ lines: [line({ kind: "package_sale" })], tenders: paid })).toBe(false);
    expect(canRepeat({ lines: [line()], tenders: [{ tender: "gift_card", amountMinor: 9500 }] })).toBe(false);
    expect(canRepeat({ lines: [], tenders: paid })).toBe(false);
  });
});
