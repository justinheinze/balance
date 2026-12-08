import { afterAll, describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { Ledger } from "@/core/ledger";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import { BalanceError, loadForecast, parseHorizon, project, setAccountBalance } from "./forecast";

const bill = (vendor: string, on: string, amountMinor: number, categoryId: string | null = null) => ({ key: vendor, vendor, on, amountMinor, categoryId });

describe("projecting cash", () => {
  it("walks the balance through money in and costs, and finds the lowest point", () => {
    const p = project({
      today: "2026-12-08", cashMinor: 500000,
      payouts: [{ id: "p1", on: "2026-12-20", label: "Payout from Card feed", amountMinor: 300000 }],
      bills: [bill("Rent", "2026-12-15", 285000), bill("Payroll", "2026-12-18", 250000), bill("Phone", "2026-12-28", 9000)],
      held: [],
    });
    expect(p.events.map((e) => [e.on, e.kind, e.afterMinor])).toEqual([
      ["2026-12-15", "out", 215000], ["2026-12-18", "out", -35000], ["2026-12-20", "in", 265000], ["2026-12-28", "out", 256000],
    ]);
    expect(p.low).toEqual({ on: "2026-12-18", minor: -35000 });
    expect(p).toMatchObject({ inMinor: 300000, outMinor: 544000, endMinor: 256000, safeMinor: -35000 });
  });
  it("with nothing coming, today is the lowest point", () => {
    const p = project({ today: "2026-12-08", cashMinor: 100000, payouts: [{ id: "p", on: "2026-12-09", label: "Payout", amountMinor: 5000 }], bills: [], held: [] });
    expect(p.low).toEqual({ on: "2026-12-08", minor: 100000 });
    expect(p.safeMinor).toBe(100000);
  });
  it("puts a late payout on today, and a cost before money in on the same day", () => {
    const p = project({
      today: "2026-12-08", cashMinor: 1000,
      payouts: [{ id: "late", on: "2026-12-05", label: "Payout", amountMinor: 4000 }],
      bills: [bill("Linen", "2026-12-08", 3000)], held: [],
    });
    expect(p.events.map((e) => [e.on, e.kind])).toEqual([["2026-12-08", "out"], ["2026-12-08", "in"]]);
    expect(p.low.minor).toBe(-2000);
  });
  it("keeps back what is held for others, without taking an expected payment off twice", () => {
    const p = project({
      today: "2026-12-08", cashMinor: 1000000, payouts: [],
      bills: [bill("State Revenue", "2026-12-20", 40000, "cat-sales-tax"), bill("Rent", "2026-12-15", 285000, "cat-rent")],
      held: [
        { key: "sales_tax", label: "Sales tax collected", heldMinor: 55000, categoryIds: ["cat-sales-tax"] },
        { key: "tax", label: "Set aside for taxes", heldMinor: 200000, categoryIds: ["cat-est"] },
        { key: "tips", label: "Tips owed", heldMinor: 0, categoryIds: [] },
      ],
    });
    expect(p.low.minor).toBe(675000);
    expect(p.held).toEqual([
      { key: "sales_tax", label: "Sales tax collected", heldMinor: 55000, payingMinor: 40000, keepMinor: 15000 },
      { key: "tax", label: "Set aside for taxes", heldMinor: 200000, payingMinor: 0, keepMinor: 200000 },
    ]);
    expect(p.safeMinor).toBe(675000 - 215000);
  });
  it("reads the window from the address", () => {
    expect([parseHorizon("60"), parseHorizon("45"), parseHorizon(undefined)]).toEqual([60, 30, 30]);
  });
});

describe.skipIf(!hasDb)("forecast from the books", () => {
  afterAll(closePools);
  const now = DateTime.fromISO("2026-12-08T15:00:00", { zone: "America/Chicago" });

  it("starts from the typed balance, moves it with later bank lines, adds payouts on the way and takes off recurring costs", async () => {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const o = owner();
    const one = async (sql: string, params: unknown[]) => (await o.query(sql, params)).rows[0];
    const acct = (await one("INSERT INTO accounts (business_id, type, nickname, currency) VALUES ($1, 'checking', 'Checking (fake)', $2) RETURNING id", [biz.businessId, biz.currency])).id;
    const card = (await one("INSERT INTO accounts (business_id, type, nickname, currency) VALUES ($1, 'credit_card', 'Card (fake)', $2) RETURNING id", [biz.businessId, biz.currency])).id;
    const raw = (await one("SELECT id FROM raw_events WHERE business_id = $1 LIMIT 1", [biz.businessId]))?.id
      ?? (await one(
        `INSERT INTO raw_events (business_id, source, external_id, payload, payload_hash)
         VALUES ($1, 'manual', 'forecast-test', '{}'::jsonb, '\\x00') RETURNING id`, [biz.businessId])).id;

    // Nothing typed yet: no starting point.
    const empty = await ledger.tx(actor, (db) => loadForecast(db, biz.businessId, 30, now));
    expect(empty.cashMinor).toBeNull();
    expect(empty.accounts.map((a) => a.nickname)).toEqual(["Checking (fake)"]);

    await ledger.tx(actor, (db) => setAccountBalance(db, biz.businessId, acct, 1000000, "2026-12-05", now));
    await expect(ledger.tx(actor, (db) => setAccountBalance(db, biz.businessId, acct, 1, "2026-12-09", now))).rejects.toBeInstanceOf(BalanceError);
    await expect(ledger.tx(actor, (db) => setAccountBalance(db, biz.businessId, card, 1, "2026-12-05", now))).rejects.toBeInstanceOf(BalanceError);

    const line = (on: string, amount: number, ext: string) => o.query(
      `INSERT INTO bank_transactions (business_id, account_id, posted_on, currency, amount_minor, description, source, external_id, raw_event_id)
       VALUES ($1, $2, $3, $4, $5, 'Fake line', 'manual', $6, $7)`, [biz.businessId, acct, on, biz.currency, amount, ext, raw]);
    await line("2026-12-04", -99999, "before");   // already inside the typed balance
    await line("2026-12-07", -25000, "after");
    const payout = (on: string, net: number, ext: string) => o.query(
      `INSERT INTO payouts (business_id, arrival_on, status, currency, gross_minor, net_minor, source, external_id, raw_event_id)
       VALUES ($1, $2, 'in_transit', $3, $4, $4, 'demo', $5, $6)`, [biz.businessId, on, biz.currency, net, ext, raw]);
    await payout("2026-12-06", 11111, "arrived-before-the-bank-caught-up"); // on or before the freshest bank day: taken as inside
    await payout("2026-12-10", 40000, "coming");
    await payout("2027-02-01", 70000, "outside-30-days");

    const f = await ledger.tx(actor, (db) => loadForecast(db, biz.businessId, 30, now, { demo: "Card feed" }));
    expect(f.cashMinor).toBe(975000);
    expect(f.accounts[0]).toMatchObject({ balanceMinor: 1000000, balanceOn: "2026-12-05", nowMinor: 975000, movedThrough: "2026-12-07" });
    expect(f.staleSince).toBe("2026-12-07");
    expect(f.events).toEqual([{ on: "2026-12-10", kind: "in", label: "Payout from Card feed", amountMinor: 40000, afterMinor: 1015000, ref: expect.any(String) }]);
    expect(f).toMatchObject({ today: "2026-12-08", until: "2027-01-07", low: { on: "2026-12-08", minor: 975000 }, endMinor: 1015000 });
    expect((await ledger.tx(actor, (db) => loadForecast(db, biz.businessId, 60, now))).inMinor).toBe(110000);
  });
});
