// KDP, Amazon settlement and Mercari readers against fake reports, and the
// spreadsheet reader KDP's download needs. Fake data only.
import fs from "node:fs";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { UploadedFile } from "@/core/adapter";
import { CanonicalRecord } from "@/core/canonical";
import { readXlsx } from "@/lib/xlsx";
import { readAmazonSettlement } from "../amazon-seller";
import { readKdp } from "../kdp";
import { readMercari } from "../mercari";
import { normalizeMarketEvent, type MarketEvent } from "./shared";

const file = (dir: string, name: string): UploadedFile => ({ name, text: fs.readFileSync(path.join(__dirname, "..", dir, "fixtures", name), "utf8") });
const records = (events: MarketEvent[]) => events.flatMap((e) => normalizeMarketEvent(e)).map((r) => CanonicalRecord.parse(r));
const credited = (rs: CanonicalRecord[]) => rs.reduce((t, r) =>
  t + (r.type === "payment" ? r.grossMinor : r.type === "refund" ? -r.amountMinor : r.type === "fee" ? -r.amountMinor : 0), 0);

describe("KDP payment report", () => {
  const events = readKdp(file("kdp", "payments.csv"), "USD");
  it("records royalties as paid, one payout per payment, and leaves pending rows out", () => {
    expect(events.filter((e) => e.kind === "royalty").map((e) => e.kind === "royalty" && [e.title, e.amountMinor, e.withheldMinor])).toEqual([
      ["eBook Royalty, Sep 2026, Amazon.com", 4120, 0], ["KENP Royalty, Sep 2026, Amazon.com", 1205, 0], ["eBook Royalty, Sep 2026, Amazon.de", 1000, 53],
    ]);
    expect(events.filter((e) => e.kind === "payout").map((e) => e.kind === "payout" && [e.id, e.on, e.amountMinor])).toEqual([
      ["P-0001", "2026-11-29", 5325], ["P-0002", "2026-11-29", 1000],
    ]);
    const rs = records(events);
    expect(rs.find((r) => r.type === "payment" && r.grossMinor === 1000)).toMatchObject({ lines: [{ kind: "royalty" }], review: expect.stringContaining("withheld") });
  });
  it("refuses payments in another currency", () => {
    expect(() => readKdp(file("kdp", "payments.csv"), "EUR")).toThrow(/USD/);
  });
});

describe("Amazon settlement report", () => {
  const events = readAmazonSettlement(file("amazon-seller", "settlement.txt"), "USD");
  const rs = records(events);
  it("adds each order's rows into one sale, keeps the tax Amazon kept off the seller's money, and finds the deposit", () => {
    const first = events.find((e) => e.kind === "order" && e.id === "111-0000001-0000001");
    expect(first).toMatchObject({ itemMinor: 2500, shippingMinor: 399, taxMinor: 207, sku: "BK-7", payout: "9000000001" });
    expect(events.find((e) => e.kind === "payout")).toMatchObject({ id: "9000000001", on: "2026-11-16", amountMinor: 2012 });
  });
  it("adds up to the settlement's total", () => {
    expect(credited(rs)).toBe(2012);
  });
});

describe("Mercari sales report", () => {
  const events = readMercari(file("mercari", "sales.csv"), "USD");
  it("records completed sales only, on the day they completed", () => {
    expect(events.map((e) => [e.id, e.on])).toEqual([["m00000000001", "2026-11-06"], ["m00000000002", "2026-11-09"]]);
    expect(credited(records(events))).toBe(1710 + 3454);
  });
});

describe("spreadsheet reader", () => {
  it("reads the first sheet's shared strings, inline strings and numbers, keeping empty cells in place", () => {
    const xml = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
    const book = zipSync({
      "xl/workbook.xml": xml("<workbook/>"),
      "xl/sharedStrings.xml": xml('<sst><si><t>Payment Date</t></si><si><r><t>Pay</t></r><r><t>ment Amount</t></r></si><si><t>Fish &amp; Chips</t></si></sst>'),
      "xl/worksheets/sheet1.xml": xml('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2"><v>46355</v></c><c r="B2" t="inlineStr"><is><t>x</t></is></c><c r="C2" t="s"><v>2</v></c></row></sheetData></worksheet>'),
    });
    expect(readXlsx(book)).toEqual([["Payment Date", "", "Payment Amount"], ["46355", "x", "Fish & Chips"]]);
  });
});
