// The three marketplace report readers, checked against fake reports: every
// order adds up to what the marketplace credited, and buyer details are never kept.
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AdapterInputError, type UploadedFile } from "@/core/adapter";
import { CanonicalRecord } from "@/core/canonical";
import { Ledger } from "@/core/ledger";
import { addItem, ItemInput } from "@/core/items";
import { autoLinkSales } from "@/core/items";
import { monthlyPnl } from "@/core/reports/pnl";
import { app, closePools, hasDb, newBusiness } from "../../../tests/helpers/db";
import { readEbay } from "../ebay";
import { ebayAdapter } from "../ebay";
import { readEtsy } from "../etsy";
import { readPoshmark } from "../poshmark";
import { normalizeMarketEvent, type MarketEvent } from "./shared";

const file = (dir: string, name: string): UploadedFile => ({ name, text: fs.readFileSync(path.join(__dirname, "..", dir, "fixtures", name), "utf8") });
const records = (events: MarketEvent[]) => events.flatMap((e) => normalizeMarketEvent(e)).map((r) => CanonicalRecord.parse(r));
/** What the seller's balance gained: sales less refunds and every fee. */
const credited = (rs: CanonicalRecord[]) => rs.reduce((t, r) =>
  t + (r.type === "payment" ? r.grossMinor : r.type === "refund" ? -r.amountMinor : r.type === "fee" ? -r.amountMinor : 0), 0);

describe("Poshmark sales report", () => {
  const events = readPoshmark(file("poshmark", "sales.csv"), "USD");
  it("makes a sale per listing, bundles included, with the fee read from the row", () => {
    expect(events.map((e) => e.kind)).toEqual(["order", "order", "order", "order"]);
    const coat = events[1] as Extract<MarketEvent, { kind: "order" }>;
    expect(coat).toMatchObject({ on: "2026-11-10", title: "Wool coat", itemMinor: 3000 });
    expect(coat.fees).toEqual([{ kind: "marketplace", label: "Poshmark fee", amount: 600 }, { kind: "shipping_label", label: "Shipping discount you paid", amount: 250 }]);
    // Net earnings: 36.00 + 21.50 + 7.05 + 15.67.
    expect(credited(records(events))).toBe(8022);
  });
  it("keeps no buyer details", () => {
    expect(JSON.stringify(events)).not.toMatch(/fake_buyer|"IL"|"TX"/);
  });
  it("refuses a file that isn't the sales report", () => {
    expect(() => readPoshmark({ name: "x.csv", text: "a,b\n1,2" }, "USD")).toThrow(AdapterInputError);
  });
});

describe("eBay transaction report", () => {
  const events = readEbay(file("ebay", "transactions.csv"), "USD");
  const rs = records(events);
  it("reads orders, the refund, the label, a fee and both payouts past the notes at the top", () => {
    expect(events.map((e) => e.kind).sort()).toEqual(["charge", "charge", "order", "order", "payout", "payout", "refund"]);
    const camera = events.find((e) => e.kind === "order" && e.title === "Vintage camera") as Extract<MarketEvent, { kind: "order" }>;
    expect(camera).toMatchObject({ itemMinor: 5500, shippingMinor: 800, taxMinor: 441, sku: "CAM-1", payout: "5000000001" });
    expect(camera.fees.reduce((t, f) => t + f.amount, 0)).toBe(832);
  });
  it("adds up to what the payouts sent, less the fee still owed", () => {
    // 54.68 + 17.12 - 6.15 - 17.17 - 3.50: what eBay credited across the report.
    expect(credited(rs)).toBe(5468 + 1712 - 615 - 1717 - 350);
    expect(rs.filter((r) => r.type === "payout").map((r) => r.type === "payout" && r.netMinor)).toEqual([5468, 1097]);
  });
  it("gives the tax back with the refund", () => {
    const back = rs.filter((r) => r.type === "fee" && r.kind === "store_tax").map((r) => r.type === "fee" && r.amountMinor);
    expect(back.sort((a, b) => Number(a) - Number(b))).toEqual([-145, 145, 441]);
  });
  it("keeps no buyer details", () => {
    expect(JSON.stringify(events)).not.toMatch(/fake_buyer|Springfield|Dayton/);
  });
  it("refuses a report in another currency", () => {
    const f = file("ebay", "transactions.csv");
    expect(() => readEbay({ ...f, text: f.text.replaceAll('"USD"', '"GBP"') }, "USD")).toThrow(/GBP/);
  });
});

describe("Etsy monthly statement", () => {
  const events = readEtsy(file("etsy", "statement.csv"), "USD");
  const rs = records(events);
  it("puts each order's fees and the sales tax Etsy collected with the sale", () => {
    const mug = events.find((e) => e.kind === "order" && e.id === "3000000001") as Extract<MarketEvent, { kind: "order" }>;
    expect(mug).toMatchObject({ title: "Hand-thrown mug", itemMinor: 3500, taxMinor: 240 });
    expect(mug.fees.map((f) => f.amount)).toEqual([137, 33, 195]);
  });
  it("adds up to the statement's net", () => {
    expect(credited(rs)).toBe(3135 + 1061 - 1165 - 200 - 20);
    expect(rs.find((r) => r.type === "payout")).toMatchObject({ netMinor: 2811, arrivalOn: "2026-11-28" });
  });
});

describe.skipIf(!hasDb)("marketplace sales in the books", () => {
  afterAll(closePools);
  it("counts sales on their order date, keeps eBay's tax off the P&L, and matches items by code", async () => {
    const biz = await newBusiness("Sample Resale (fake)", "marketplace");
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const connection = await ledger.createConnection(actor, "ebay", "eBay", {});
    await ledger.tx(actor, (db) => addItem(db, biz.businessId, ItemInput.parse({ name: "Camera", sku: "cam-1", cost: "12.00", acquiredOn: "2026-09-01", source: "", note: "" })));
    const inputs = await ebayAdapter.parseFiles!([file("ebay", "transactions.csv")], connection, { businessId: biz.businessId, currency: "USD", timeZone: "America/Chicago" });
    expect((await ledger.ingest(actor, ebayAdapter, connection, inputs)).failed).toEqual([]);
    await ledger.tx(actor, async (db) => {
      expect(await autoLinkSales(db, biz.businessId)).toBe(1);
      const nov = await monthlyPnl(db, biz.businessId, "2026-11");
      // Items and shipping: 55 + 8 + 20, less the 20 refunded. Tax is never income.
      expect(nov.totals.incomeMinor).toBe(5500 + 800 + 2000 - 2000);
      expect(nov.expenses.find((r) => r.name === "Cost of items sold")?.amountMinor).toBe(1200);
    });
  });
});
