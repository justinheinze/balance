import { afterAll, describe, expect, it } from "vitest";
import { Ledger, manualConnection } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import entries from "@/adapters/manual/fixtures/entries.json";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import { BooksLockedError, LockError, isLocked, lockLabel, lockedThrough, setLock } from "./books-lock";
import { setCategory, voidRecord } from "./corrections";
import { monthlyPnl } from "./reports/pnl";

describe("lock dates", () => {
  it("covers the lock day and everything before it", () => {
    expect(isLocked("2025-12-31", "2025-12-31")).toBe(true);
    expect(isLocked("2025-12-31", "2026-01-01")).toBe(false);
    expect(isLocked(null, "2020-01-01")).toBe(false);
    expect(lockLabel("2025-12-31")).toBe("Dec 31, 2025");
  });
});

// The fixture entries are all dated in November 2026.
describe.skipIf(!hasDb)("locking a closed period", () => {
  afterAll(closePools);

  async function seeded() {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const conn = manualConnection(biz.businessId);
    const ingest = async (body: unknown) => {
      const inputs = await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn);
      return ledger.ingest(actor, manualAdapter, conn, inputs);
    };
    for (const body of entries) expect((await ingest(body)).failed).toEqual([]);
    return { biz, actor, ledger, ingest };
  }
  const one = async (sql: string, params: unknown[]) => (await owner().query(sql, params)).rows[0];

  it("refuses new and changed entries in the locked period, and lets them through again once unlocked", async () => {
    const { biz, actor, ledger, ingest } = await seeded();
    const before = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    await ledger.tx(actor, (db) => setLock(db, biz.businessId, "2026-11-30"));
    expect(await ledger.tx(actor, (db) => lockedThrough(db, biz.businessId))).toBe("2026-11-30");

    const expense = await one("SELECT id FROM expenses WHERE business_id = $1 LIMIT 1", [biz.businessId]);
    const line = await one("SELECT id FROM expense_lines WHERE business_id = $1 LIMIT 1", [biz.businessId]);
    const payment = await one("SELECT id FROM payments WHERE business_id = $1 AND NOT EXISTS (SELECT 1 FROM payout_items i WHERE i.payment_id = payments.id) LIMIT 1", [biz.businessId]);
    const category = await one("SELECT id FROM categories WHERE business_id = $1 AND type = 'expense' LIMIT 1", [biz.businessId]);

    // Voiding and re-categorizing are changes to a locked month.
    await expect(ledger.tx(actor, (db) => voidRecord(db, biz.businessId, actor.userId, "expenses", expense.id, "entered twice"))).rejects.toThrow(BooksLockedError);
    await expect(ledger.tx(actor, (db) => voidRecord(db, biz.businessId, actor.userId, "payments", payment.id, "entered twice"))).rejects.toThrow(/locked through Nov 30, 2026/);
    await expect(ledger.tx(actor, (db) => setCategory(db, biz.businessId, actor.userId, "expense_lines", line.id, category.id))).rejects.toThrow(BooksLockedError);

    // A new entry dated in the locked month is reported, not saved.
    const res = await ingest({ entryType: "expense", entryId: "0b6f2a8e-5c1d-4f7a-9e3b-1a2c3d4e5f99", incurredOn: "2026-11-20", vendor: { name: "Late Supplies (fake)" }, memo: "Found later", lines: [{ amountMinor: 1200 }] });
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0]!.error).toMatch(/locked through Nov 30, 2026/);

    // The same records arriving again change nothing, so they pass.
    for (const body of entries) expect((await ingest(body)).failed).toEqual([]);

    // The numbers did not move.
    expect((await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"))).totals).toEqual(before.totals);

    // Unlocked, the same changes go through.
    await ledger.tx(actor, (db) => setLock(db, biz.businessId, null));
    await ledger.tx(actor, (db) => voidRecord(db, biz.businessId, actor.userId, "expenses", expense.id, "entered twice"));
    await ledger.tx(actor, (db) => setCategory(db, biz.businessId, actor.userId, "expense_lines", line.id, category.id));
  });

  it("leaves later dates alone", async () => {
    const { biz, actor, ledger } = await seeded();
    await ledger.tx(actor, (db) => setLock(db, biz.businessId, "2026-10-31"));
    const expense = await one("SELECT id FROM expenses WHERE business_id = $1 LIMIT 1", [biz.businessId]);
    await ledger.tx(actor, (db) => voidRecord(db, biz.businessId, actor.userId, "expenses", expense.id, "entered twice"));
  });

  it("only locks a day that has ended, and only for an owner", async () => {
    const { biz, actor, ledger } = await seeded();
    await expect(ledger.tx(actor, (db) => setLock(db, biz.businessId, "2999-01-01"))).rejects.toThrow(LockError);
    await expect(ledger.tx(actor, (db) => setLock(db, biz.businessId, "not a date"))).rejects.toThrow(LockError);
    const staff = (await owner().query("INSERT INTO auth.users (id, email) VALUES (gen_random_uuid(), $1) RETURNING id", [`staff-${biz.businessId}@example.test`])).rows[0].id;
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'bookkeeper')", [biz.businessId, staff]);
    await expect(ledger.tx({ userId: staff, businessId: biz.businessId }, (db) => setLock(db, biz.businessId, "2026-10-31"))).rejects.toThrow(LockError);
    expect(await ledger.tx(actor, (db) => lockedThrough(db, biz.businessId))).toBeNull();
  });
});
