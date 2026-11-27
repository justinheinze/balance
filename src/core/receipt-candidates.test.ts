import { describe, expect, it } from "vitest";
import { receiptCandidates, sameVendor } from "./receipt-candidates";

const TEXT = `LAVENDER SUPPLY CO.
412 Elm Street
Austin TX 78701
[phone]
Date: 11/03/2026 14:22
Order #48213
Massage oil 32oz ...... 24.99
Towels (6) ........... 18.50
SUBTOTAL .............. 52.74
TAX 8.25% ............. 4.35
TOTAL ................. 57.09
VISA ************4421
THANK YOU`;

describe("receipt candidates", () => {
  const c = receiptCandidates(TEXT, { today: "2026-11-27", monthFirst: true });

  it("offers the amounts with their lines, the total-looking line first, and skips percentages", () => {
    expect(c.totals[0]).toEqual({ value: "57.09", label: '57.09, on the line "TOTAL ................. 57.09"' });
    expect(c.totals.map((t) => t.value)).toEqual(expect.arrayContaining(["52.74", "4.35", "24.99", "18.50"]));
    expect(c.totals.map((t) => t.value)).not.toContain("8.25");
  });

  it("offers both readings of an ambiguous date, the business's usual order first", () => {
    expect(c.dates.map((d) => d.value)).toEqual(["2026-11-03", "2026-03-11"]);
    expect(receiptCandidates(TEXT, { today: "2026-11-27", monthFirst: false }).dates[0]!.value).toBe("2026-03-11");
  });

  it("drops dates in the future and reads written-out months", () => {
    const d = receiptCandidates("Nov 3, 2026\n4 March 2026\n12/30/2026", { today: "2026-11-27", monthFirst: true }).dates;
    expect(d.map((x) => x.value)).toEqual(["2026-11-03", "2026-03-04"]);
  });

  it("offers names from the top of the receipt, not addresses, phones or totals", () => {
    expect(c.vendors.map((v) => v.value)).toEqual(["LAVENDER SUPPLY CO."]);
  });

  it("matches vendor names loosely", () => {
    expect(sameVendor("Lavender Supply Co.", "LAVENDER SUPPLY")).toBe(true);
    expect(sameVendor("Linen & Towel LLC", "linen and towel")).toBe(true);
    expect(sameVendor("Lavender Supply", "Lavender Spa")).toBe(false);
  });
});
