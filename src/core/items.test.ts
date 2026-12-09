import { afterAll, describe, expect, it } from "vitest";
import { Ledger, manualConnection } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import { setLock } from "./books-lock";
import {
  addItem, addLot, backInStock, costOfItemsLeaving, inventoryYear, ItemInput, linkSale, listItems, markLeft, onHand,
  parseLotLines, personalSales, saleCandidates, salesWithoutItems, setPersonalSale, splitCost, toMinor, voidItem,
} from "./items";
import { monthlyPnl, PERSONAL_SALES } from "./reports/pnl";

describe("item costs", () => {
  it("splits a lot's price so the parts add up exactly", () => {
    expect(splitCost(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(splitCost(1000, [2, 1, 1])).toEqual([500, 250, 250]);
    expect(splitCost(1, [1, 1])).toEqual([1, 0]);
    expect(splitCost(999, [1, 1, 1, 1, 1, 1, 1]).reduce((s, p) => s + p, 0)).toBe(999);
    expect(splitCost(500, [])).toEqual([]);
  });
  it("reads lot lines with optional codes and weights", () => {
    expect(parseLotLines("Wool coat\n  Boots | BT-2 | 2 \n\nScarf || 0.5")).toEqual([
      { name: "Wool coat", sku: null, weight: 1 },
      { name: "Boots", sku: "BT-2", weight: 2 },
      { name: "Scarf", sku: null, weight: 0.5 },
    ]);
    expect(() => parseLotLines("Hat | | -1")).toThrow(/positive/);
    expect(() => parseLotLines("| X")).toThrow(/name/);
  });
  it("turns amounts into cents without floating point", () => {
    expect(toMinor("12")).toBe(1200);
    expect(toMinor("12.5")).toBe(1250);
    expect(toMinor("0.07")).toBe(7);
    expect(ItemInput.safeParse({ name: "Jacket", sku: "", cost: "8.999", acquiredOn: "2026-01-01", source: "", note: "" }).success).toBe(false);
  });
});

describe.skipIf(!hasDb)("items in the database", () => {
  afterAll(closePools);

  async function seeded() {
    const biz = await newBusiness("Thrift Flip (fake)", "marketplace");
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const conn = manualConnection(biz.businessId);
    const sale = async (entryId: string, occurredAt: string, amountMinor: number) => {
      const inputs = await manualAdapter.handleWebhook!({
        headers: {}, authenticatedUserId: actor.userId,
        body: { entryType: "payment", entryId, occurredAt, lines: [{ kind: "product", amountMinor }], tenders: [{ tender: "transfer", amountMinor }] },
      }, conn);
      expect((await ledger.ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);
      return (await owner().query("SELECT id FROM payments WHERE business_id = $1 AND occurred_at = $2::timestamptz", [biz.businessId, occurredAt])).rows[0].id as string;
    };
    return { biz, actor, ledger, sale };
  }
  const item = (name: string, cost: string, acquiredOn: string, extra: Partial<ItemInput> = {}) =>
    ItemInput.parse({ name, sku: "", cost, acquiredOn, source: "", note: "", ...extra });

  it("counts an item's cost in the month it sells, and keeps the rest on hand", async () => {
    const { biz, actor, ledger, sale } = await seeded();
    const B = biz.businessId;
    const paymentId = await sale("7a1e0000-0000-4000-8000-000000000001", "2026-11-03T15:30:00-06:00", 4500);
    const ids = await ledger.tx(actor, async (db) => {
      const jacket = await addItem(db, B, item("Denim jacket", "8.00", "2026-10-01", { sku: "JK-1" }));
      expect(await addLot(db, B, { name: "Estate box (fake)", totalMinor: 1000, acquiredOn: "2026-10-05", source: null, lines: parseLotLines("Lamp\nVase\nClock") })).toBe(3);
      return { jacket };
    });
    await ledger.tx(actor, async (db) => {
      const guesses = await saleCandidates(db, B, paymentId);
      expect(guesses).toHaveLength(4);
      expect(await salesWithoutItems(db, B)).toEqual([expect.objectContaining({ id: paymentId, grossMinor: 4500 })]);
      expect(await linkSale(db, B, ids.jacket, paymentId)).toBe(true);
      expect(await linkSale(db, B, ids.jacket, paymentId)).toBe(false);
      expect(await salesWithoutItems(db, B)).toEqual([]);
      const lamp = (await listItems(db, B, { q: "lamp" }))[0]!;
      expect(lamp.costMinor).toBe(334);
      expect(await markLeft(db, B, lamp.id, "donated", "2026-11-20")).toBe(true);
      const vase = (await listItems(db, B, { q: "vase" }))[0]!;
      expect(await markLeft(db, B, vase.id, "kept", "2026-12-01")).toBe(true);
    });
    await ledger.tx(actor, async (db) => {
      const nov = await monthlyPnl(db, B, "2026-11");
      const cost = nov.expenses.find((r) => r.name === "Cost of items sold");
      expect(cost?.amountMinor).toBe(800 + 334);
      expect(await costOfItemsLeaving(db, B, "2026-11-01", "2026-12-01")).toHaveLength(2);
      expect(await costOfItemsLeaving(db, B, "2026-12-01", "2027-01-01")).toHaveLength(0);
      expect(await onHand(db, B)).toEqual({ count: 1, costMinor: 333 });
      const y = await inventoryYear(db, B, 2026);
      expect(y).toMatchObject({ startMinor: 0, boughtMinor: 1800, keptMinor: 333, purchasesMinor: 1467, endMinor: 333, costOfGoodsSoldMinor: 1134, soldMinor: 800, donatedMinor: 334 });
      expect((await inventoryYear(db, B, 2027)).startMinor).toBe(333);
    });
    // Another business can't see or change these items.
    const other = await newBusiness("Other Shop (fake)", "marketplace");
    await ledger.tx({ userId: other.ownerUserId, businessId: other.businessId }, async (db) => {
      expect(await listItems(db, B, { filter: "all" })).toEqual([]);
      expect(await voidItem(db, B, ids.jacket)).toBe(false);
    });
  });

  it("keeps sales of the owner's own things off the profit and loss", async () => {
    const { biz, actor, ledger, sale } = await seeded();
    const B = biz.businessId;
    const paymentId = await sale("7a1e0000-0000-4000-8000-000000000002", "2026-11-10T12:00:00-06:00", 2000);
    await ledger.tx(actor, async (db) => {
      const mine = await addItem(db, B, item("My old boots", "25.00", "2026-01-01", { personal: true }));
      expect(await linkSale(db, B, mine, paymentId)).toBe(true);
      const nov = await monthlyPnl(db, B, "2026-11");
      expect(nov.totals.incomeMinor).toBe(0);
      expect(nov.totals.expensesMinor).toBe(0);
      expect(nov.notOnPnl.find((r) => r.name === PERSONAL_SALES)?.amountMinor).toBe(2000);
      expect(await personalSales(db, B, "2026-01-01", "2027-01-01")).toEqual([expect.objectContaining({ grossMinor: 2000, items: "My old boots" })]);
      expect((await inventoryYear(db, B, 2026)).boughtMinor).toBe(0);
      expect(await setPersonalSale(db, B, paymentId, false)).toBe(true);
      expect((await monthlyPnl(db, B, "2026-11")).totals.incomeMinor).toBe(2000);
    });
  });

  it("lets items bought in a locked year sell later, but not change the locked figures", async () => {
    const { biz, actor, ledger, sale } = await seeded();
    const B = biz.businessId;
    const { early, gone } = await ledger.tx(actor, async (db) => ({
      early: await addItem(db, B, item("Record player", "30.00", "2025-06-01")),
      gone: await addItem(db, B, item("Broken mirror", "5.00", "2025-07-01")),
    }));
    await ledger.tx(actor, (db) => markLeft(db, B, gone, "lost", "2025-08-01"));
    await ledger.tx(actor, (db) => setLock(db, B, "2025-12-31"));
    const paymentId = await sale("7a1e0000-0000-4000-8000-000000000003", "2026-02-01T12:00:00-06:00", 9000);
    expect(await ledger.tx(actor, (db) => linkSale(db, B, early, paymentId))).toBe(true);
    await expect(ledger.tx(actor, (db) => backInStock(db, B, gone))).rejects.toThrow(/locked/);
    await expect(ledger.tx(actor, (db) => db.query("UPDATE items SET cost_minor = 100 WHERE id = $1", [early]))).rejects.toThrow(/locked/);
    await expect(ledger.tx(actor, (db) => addItem(db, B, item("Late find", "1.00", "2025-12-01")))).rejects.toThrow(/locked/);
    expect(await ledger.tx(actor, (db) => backInStock(db, B, early))).toBe(true);
  });
});
