import { afterAll, describe, expect, it } from "vitest";
import { Ledger, manualConnection } from "@/core/ledger";
import { monthlyPnl, pnlEntries, pnlReport, pnlSeries, rowKey } from "./pnl";
import { manualAdapter } from "@/adapters/manual";
import entries from "@/adapters/manual/fixtures/entries.json";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";

describe.skipIf(!hasDb)("monthly P&L", () => {
  afterAll(closePools);

  async function seeded() {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const conn = manualConnection(biz.businessId);
    const inputs = [];
    for (const body of entries) inputs.push(...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn)));
    expect((await ledger.ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);
    return { biz, actor, ledger };
  }
  const row = (rows: { name: string; amountMinor: number }[], name: string) => rows.find((r) => r.name === name)?.amountMinor;

  it("reads several periods at once with the same rows and totals as one at a time", async () => {
    const { biz, actor, ledger } = await seeded();
    const ranges = [
      { from: "2026-11-01", to: "2026-12-01" }, { from: "2026-10-01", to: "2026-11-01" },
      { from: "2025-11-01", to: "2025-12-01" }, { from: "2026-01-01", to: "2027-01-01" }, { from: "2026-11-10", to: "2026-11-20" },
    ];
    await ledger.tx(actor, async (db) => {
      const together = await pnlSeries(db, biz.businessId, ranges);
      for (const [i, range] of ranges.entries()) {
        const alone = await pnlReport(db, biz.businessId, range);
        expect(together[i]!.totals, range.from).toEqual(alone.totals);
        expect(together[i]!.income).toEqual(alone.income);
        expect(together[i]!.expenses).toEqual(alone.expenses);
        expect(together[i]!.notOnPnl).toEqual(alone.notOnPnl);
      }
      expect(await pnlSeries(db, biz.businessId, [])).toEqual([]);
    });
  });

  it("counts the evening of a period's last day in that period", async () => {
    const { biz, actor, ledger } = await seeded();
    const conn = manualConnection(biz.businessId);
    // 8 pm on Nov 30 in Chicago is already Dec 1 in UTC; the business's day decides.
    const late = { ...(entries[1] as object), entryId: "0b6f2a8e-5c1d-4f7a-9e3b-1a2c3d4e5f77", occurredAt: "2026-11-30T20:00:00-06:00" };
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, body: late, authenticatedUserId: actor.userId }, conn);
    expect((await ledger.ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);
    await ledger.tx(actor, async (db) => {
      const nov = await monthlyPnl(db, biz.businessId, "2026-11");
      const dec = await monthlyPnl(db, biz.businessId, "2026-12");
      expect(row(nov.income, "Massage services")).toBe(20000 + 9000);
      expect(dec.totals.incomeMinor).toBe(0);
      const year = await pnlReport(db, biz.businessId, { from: "2026-01-01", to: "2027-01-01" });
      expect(year.totals.incomeMinor).toBe(nov.totals.incomeMinor);
    });
  });

  it("totals the fixture month with the default (placeholder) settings", async () => {
    const { biz, actor, ledger } = await seeded();
    const r = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    expect(row(r.income, "Massage services")).toBe(20000);
    expect(row(r.income, "Discounts given")).toBe(-1000);
    expect(row(r.income, "Retail product sales")).toBe(0); // sold 24.00, refunded 24.00
    // Cash basis (the default): the 50.00 paid with a gift card was counted when the card was sold.
    expect(row(r.income, "Less: paid with gift cards (counted when sold)")).toBe(-5000);
    expect(r.totals.incomeMinor).toBe(14000);
    // Uncategorized: linen 84.00 + phone 80.00 at 60% business use = 84.00 + 48.00
    expect(r.expenses).toEqual([{ categoryId: null, name: "Uncategorized", amountMinor: 13200, fullAmountMinor: 16400 }]);
    expect(r.totals.netMinor).toBe(800);
    // Tips and sales tax are held, not income, until the owner says otherwise.
    expect(row(r.notOnPnl, "Tips owed to practitioners")).toBe(4000);
    expect(row(r.notOnPnl, "Sales tax collected")).toBe(0);
    expect(r.unconfirmedSettings).toContain("tips_in_gross_receipts");
  });

  it("follows the owner's tax settings", async () => {
    const { biz, actor, ledger } = await seeded();
    await owner().query(
      `UPDATE business_tax_settings SET tips_in_gross_receipts = true, apply_business_use_pct = false,
              confirmed_by_preparer = '{"tips_in_gross_receipts": "2026-11-20"}' WHERE business_id = $1`,
      [biz.businessId],
    );
    const r = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    expect(row(r.income, "Tips (reported as income)")).toBe(4000);
    expect(r.totals.incomeMinor).toBe(18000);
    expect(r.totals.expensesMinor).toBe(16400);
    expect(r.unconfirmedSettings).not.toContain("tips_in_gross_receipts");
  });

  it("on accrual, a service paid with a gift card counts when it's done", async () => {
    const { biz, actor, ledger } = await seeded();
    await owner().query("UPDATE business_tax_settings SET accounting_basis = 'accrual' WHERE business_id = $1", [biz.businessId]);
    const r = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    expect(r.basis).toBe("accrual");
    expect(row(r.income, "Less: paid with gift cards (counted when sold)")).toBeUndefined();
    expect(r.totals.incomeMinor).toBe(19000);
  });

  it("an empty month is all zeros, and other months' entries stay out", async () => {
    const { biz, actor, ledger } = await seeded();
    const r = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-10"));
    expect(r.totals).toEqual({ incomeMinor: 0, expensesMinor: 0, netMinor: 0 });
  });

  it("is not readable by front-desk staff", async () => {
    const { biz, ledger } = await seeded();
    const staff = crypto.randomUUID();
    await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [staff, `staff-${staff}@example.test`]);
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'staff')", [biz.businessId, staff]);
    const r = await ledger.tx({ userId: staff, businessId: biz.businessId }, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    // RLS hides every payment and expense from staff, so the report is empty.
    expect(r.totals).toEqual({ incomeMinor: 0, expensesMinor: 0, netMinor: 0 });
  });

  it("every row's drill-down entries add up to the row", async () => {
    const { biz, actor, ledger } = await seeded();
    await owner().query("UPDATE business_tax_settings SET revenue_presentation = 'net_of_fees' WHERE business_id = $1", [biz.businessId]);
    const r = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    for (const section of ["income", "expenses", "notOnPnl"] as const) {
      expect(r[section].length).toBeGreaterThan(0);
      for (const row of r[section]) {
        const entries = await ledger.tx(actor, (db) => pnlEntries(db, biz.businessId, "2026-11", section, rowKey(row)));
        expect(entries.length).toBeGreaterThan(0);
        expect(entries.reduce((t, e) => t + e.amountMinor, 0)).toBe(row.amountMinor);
      }
    }
    const massage = r.income.find((x) => x.name === "Massage services")!;
    const entries = await ledger.tx(actor, (db) => pnlEntries(db, biz.businessId, "2026-11", "income", rowKey(massage)));
    expect(entries[0]).toMatchObject({ date: expect.stringMatching(/^2026-11-\d\d$/), source: { type: "payment" } });
  });
});
