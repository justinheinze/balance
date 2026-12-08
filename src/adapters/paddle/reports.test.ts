// How reports treat money a reseller collected for the business, using the
// Paddle payout report fixture: one payout (arriving Nov 15) with two October
// sales, a refund and a wire fee, plus an October sale not paid out yet.
// Fake data only.

import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Ledger } from "@/core/ledger";
import { monthlyPnl, pnlEntries, rowKey } from "@/core/reports/pnl";
import { salesTaxReport } from "@/core/reports/sales-tax";
import { payoutReconciliation } from "@/core/reports/payouts";
import { loadPreparerQuestions } from "@/core/preparer";
import { listBankLines, matchBankLine } from "@/core/reconcile";
import { packageReports } from "@/core/yearend/reports";
import { periodContext, yearPeriod } from "@/core/reports/period";
import { appToday } from "@/core/app-today";
import { setVendorApp } from "@/core/reports/apps";
import { appEntries, appsPnl, listApps, moveProduct, renameApp, setExpenseApp, SHARED } from "@/core/reports/apps";
import { manualAdapter } from "@/adapters/manual";
import { manualConnection } from "@/core/ledger";
import entries from "@/adapters/manual/fixtures/entries.json";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { paddleAdapter } from "./index";

const REPORT = { name: "payout_reconciliation.csv", text: fs.readFileSync(path.join(__dirname, "fixtures", "payout_reconciliation.csv"), "utf8") };

describe.skipIf(!hasDb)("reports for sales a reseller made", () => {
  afterAll(closePools);

  async function seeded(basis: "cash" | "accrual" = "cash") {
    const biz = await newBusiness("Sample Apps (fake)", "software");
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const conn = await ledger.createConnection(actor, paddleAdapter.key, "Reseller", {});
    const inputs = await paddleAdapter.parseFiles!([REPORT], conn, biz);
    expect((await ledger.ingest(actor, paddleAdapter, conn, inputs)).failed).toEqual([]);
    await owner().query("UPDATE business_tax_settings SET accounting_basis = $2 WHERE business_id = $1", [biz.businessId, basis]);
    return { biz, actor, ledger };
  }

  it("marks the sales and the payout as sold for the business", async () => {
    const { biz } = await seeded();
    const p = await owner().query("SELECT count(*) FILTER (WHERE sold_for_you)::int AS yes, count(*)::int AS n FROM payments WHERE business_id = $1", [biz.businessId]);
    expect(p.rows[0].yes).toBe(p.rows[0].n);
    const o = await owner().query("SELECT bool_and(sold_for_you) AS all FROM payouts WHERE business_id = $1", [biz.businessId]);
    expect(o.rows[0].all).toBe(true);
  });

  it("on a cash basis, counts the sales, refund and fees when the payout arrives", async () => {
    const { biz, actor, ledger } = await seeded("cash");
    const oct = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-10"));
    expect(oct.totals).toEqual({ incomeMinor: 0, expensesMinor: 0, netMinor: 0 });
    const nov = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    // Paid out: sales of 11.00 and 20.00 less the refunded 11.00. The 6.00
    // November sale isn't paid out yet, so it isn't counted.
    expect(nov.totals.incomeMinor).toBe(2000);
    expect(nov.expenses.reduce((t, r) => t + r.amountMinor, 0)).toBeGreaterThan(0);
    expect(nov.notes.join(" ")).toMatch(/when their payout arrives/);
    for (const section of ["income", "expenses", "notOnPnl"] as const) {
      for (const row of nov[section]) {
        const entries = await ledger.tx(actor, (db) => pnlEntries(db, biz.businessId, "2026-11", section, rowKey(row)));
        expect(entries.every((e) => e.date === "2026-11-15")).toBe(true);
        expect(entries.reduce((t, e) => t + e.amountMinor, 0)).toBe(row.amountMinor);
      }
    }
  });

  it("on accrual, counts them when the sale was made", async () => {
    const { biz, actor, ledger } = await seeded("accrual");
    const oct = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-10"));
    expect(oct.totals.incomeMinor).toBe(2000);
    // The November sale counts in November, though it isn't paid out yet.
    const nov = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    expect(nov.totals.incomeMinor).toBe(600);
    expect(oct.notes.join(" ")).toMatch(/month the store reports them/);
  });

  it("leaves the sales off the sales tax report and shows them apart", async () => {
    const { biz, actor, ledger } = await seeded();
    const r = await ledger.tx(actor, (db) => salesTaxReport(db, biz.businessId, { from: "2026-10-01", to: "2026-11-01" }));
    expect(r.salesMinor).toBe(0);
    expect(r.collectedMinor).toBe(0);
    expect(r.notRecordedMinor).toBe(0);
    expect(r.byStoreMinor).toBeGreaterThan(0);
  });

  it("groups the reseller's sales at gross on the payouts report", async () => {
    const { biz, actor, ledger } = await seeded();
    const r = await ledger.tx(actor, (db) => payoutReconciliation(db, biz.businessId, { from: "2026-10-01", to: "2026-12-01" }));
    expect(r.sources).toHaveLength(1);
    const s = r.sources[0]!;
    expect(s).toMatchObject({ name: "Reseller", soldForYou: true, depositsMinor: 1615, depositCount: 1 });
    // Every sale, whatever the customer paid with, before the reseller's cut.
    expect(s.cardPaymentCount).toBe(3);
    expect(s.cardPaymentsMinor).toBeGreaterThan(3600);
  });

  it("asks the preparer app questions and drops tips and HSA", async () => {
    const { biz, actor, ledger } = await seeded();
    await owner().query("UPDATE business_profiles SET payment_channels = '{reseller}' WHERE business_id = $1", [biz.businessId]);
    const { questions } = await ledger.tx(actor, (db) => loadPreparerQuestions(db, biz.businessId));
    const topics = questions.map((q) => q.topic);
    expect(topics).toEqual(expect.arrayContaining(["store_sales_gross", "store_foreign_tax", "reseller_forms", "app_development_costs", "app_equipment"]));
    expect(topics).not.toContain("tips_in_gross_receipts");
    expect(topics).not.toContain("hsa_fsa");
    expect(topics).not.toContain("sales_tax_in_gross_receipts");
    expect(topics).not.toContain("digital_sales_tax");
    const pnl = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    expect(pnl.unconfirmedSettings).not.toContain("tips_in_gross_receipts");
    expect(pnl.unconfirmedSettings).not.toContain("sales_tax_in_gross_receipts");
    expect(pnl.heldNote).not.toMatch(/Tips|sales tax you collected/);
  });

  it("splits the P&L by app, and moving a product moves its sales", async () => {
    const { biz, actor, ledger } = await seeded("accrual");
    // A few expenses entered by hand, one of them tied to an app below.
    const conn = manualConnection(biz.businessId);
    const inputs = [];
    for (const body of entries) inputs.push(...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn)));
    expect((await ledger.ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);

    const apps = await ledger.tx(actor, (db) => listApps(db, biz.businessId));
    expect(apps.map((a) => a.name).sort()).toEqual(["Sample Notes Mac (fake)", "Sample Notes Sync (fake)"]);
    const mac = apps.find((a) => a.name.includes("Mac"))!;
    const sync = apps.find((a) => a.name.includes("Sync"))!;

    const range = { from: "2026-10-01", to: "2026-12-01" };
    const pnl = await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-10"));
    const oct = await ledger.tx(actor, (db) => appsPnl(db, biz.businessId, { from: "2026-10-01", to: "2026-11-01" }));
    expect(oct.totals).toEqual(pnl.totals);
    expect(oct.apps.find((a) => a.appId === sync.id)!.totals.incomeMinor).toBe(2000);
    // Each row of an app's column opens to its own entries, and the year-end package carries the report.
    for (const a of oct.apps) for (const section of ["income", "expenses"] as const) for (const row of a[section]) {
      const es = await ledger.tx(actor, (db) => appEntries(db, biz.businessId, { from: "2026-10-01", to: "2026-11-01" }, a.appId, section, rowKey(row)));
      expect(es.reduce((t, e) => t + e.amountMinor, 0)).toBe(row.amountMinor);
    }
    const tables = await ledger.tx(actor, async (db) =>
      packageReports(db, biz.businessId, 2026, yearPeriod(2026, await periodContext(db, biz.businessId)), { salesTax: false, practitioners: false, deposits: true }));
    const table = tables.find((t) => t.title === "Profit and loss by app")!;
    expect(table.sections.map((x) => x.heading)).toEqual(expect.arrayContaining([mac.name, sync.name, "Shared, not tied to one app"]));
    // The Mac sale of 11.00 was refunded in full.
    expect(oct.apps.find((a) => a.appId === mac.id)!.totals.incomeMinor).toBe(0);

    const expenseId = (await owner().query("SELECT id FROM expenses WHERE business_id = $1 ORDER BY created_at LIMIT 1", [biz.businessId])).rows[0].id;
    const amount = (await owner().query("SELECT sum(amount_minor)::int AS a FROM expense_lines WHERE expense_id = $1", [expenseId])).rows[0].a;
    const before = await ledger.tx(actor, (db) => appsPnl(db, biz.businessId, range));
    await ledger.tx(actor, (db) => setExpenseApp(db, biz.businessId, expenseId, sync.id));
    await ledger.tx(actor, (db) => moveProduct(db, biz.businessId, mac.products[0]!, sync.id));
    await ledger.tx(actor, (db) => renameApp(db, biz.businessId, sync.id, "Sample Notes (fake)"));
    const after = await ledger.tx(actor, (db) => appsPnl(db, biz.businessId, range));
    expect(after.totals).toEqual(before.totals);
    const one = after.apps.find((a) => a.appId === sync.id)!;
    expect(one.name).toBe("Sample Notes (fake)");
    expect(one.totals.incomeMinor).toBe(before.apps.filter((a) => a.appId !== SHARED).reduce((t, a) => t + a.totals.incomeMinor, 0));
    expect(after.apps.find((a) => a.appId === SHARED)!.totals.expensesMinor)
      .toBeLessThan(before.apps.find((a) => a.appId === SHARED)!.totals.expensesMinor);
    expect(amount).toBeGreaterThan(0);
    // The emptied app is put away.
    const listed = await ledger.tx(actor, (db) => listApps(db, biz.businessId));
    expect(listed.find((a) => a.id === mac.id)!.archived).toBe(true);
    await expect(ledger.tx(actor, (db) => renameApp(db, biz.businessId, mac.id, "sample notes (FAKE)"))).rejects.toThrow(/already has that name/);
  });

  it("takes the payout's date from the bank line it is matched to", async () => {
    const { biz, actor, ledger } = await seeded("cash");
    const payout = (await owner().query("SELECT id, net_minor::int AS net FROM payouts WHERE business_id = $1", [biz.businessId])).rows[0];
    const accountId = await ledger.createAccount(actor, { type: "checking", nickname: "Operating" });
    // The bank shows the money 17 days after the date on the report.
    await owner().query(
      `INSERT INTO bank_transactions (business_id, account_id, posted_on, currency, amount_minor, description, source, external_id, raw_event_id)
       SELECT $1, $2, '2026-12-02', 'USD', $3, 'Reseller payout (fake)', 'test', 'b1', id FROM raw_events WHERE business_id = $1 LIMIT 1`,
      [biz.businessId, accountId, payout.net],
    );
    const [line] = await ledger.tx(actor, (db) => listBankLines(db, biz.businessId, "2026-12"));
    expect(line!.suggestions).toMatchObject([{ type: "deposit", id: payout.id }]);
    expect(await ledger.tx(actor, (db) => matchBankLine(db, biz.businessId, line!.id, { type: "deposit", id: payout.id }))).toBe(true);
    const date = async () => (await owner().query("SELECT to_char(arrival_on, 'YYYY-MM-DD') AS d FROM payouts WHERE id = $1", [payout.id])).rows[0].d;
    expect(await date()).toBe("2026-12-02");
    expect((await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"))).totals.incomeMinor).toBe(0);
    expect((await ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-12"))).totals.incomeMinor).toBe(2000);
    // Reading the same report again doesn't put the reported date back.
    const conn = (await owner().query("SELECT id FROM connections WHERE business_id = $1 AND adapter_key = $2", [biz.businessId, paddleAdapter.key])).rows[0];
    const again = await paddleAdapter.parseFiles!([REPORT], { id: conn.id, businessId: biz.businessId, settings: {} } as never, biz);
    await ledger.ingest(actor, paddleAdapter, { id: conn.id, businessId: biz.businessId, settings: {} } as never, again);
    expect(await date()).toBe("2026-12-02");
  });

  it("ties a vendor's expenses to an app, new ones as they are recorded", async () => {
    const { biz, actor, ledger } = await seeded();
    const conn = manualConnection(biz.businessId);
    const expense = async (day: string, vendorId?: string) => {
      const body = { entryType: "expense", entryId: crypto.randomUUID(), incurredOn: day, ...(vendorId ? { vendorRef: `db:${vendorId}` } : { vendor: { name: "Sample Ads (fake)" } }), lines: [{ amountMinor: 700, businessUseBps: 10000 }] };
      const res = await ledger.ingest(actor, manualAdapter, conn, await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn));
      expect(res.failed).toEqual([]);
      return res.records.find((r) => r.type === "expense")!.id;
    };
    const first = await expense("2026-10-03");
    const app1 = (await ledger.tx(actor, (db) => listApps(db, biz.businessId)))[0]!;
    const vendor = (await owner().query("SELECT vendor_party_id AS v FROM expenses WHERE id = $1", [first])).rows[0].v;
    expect(await ledger.tx(actor, (db) => setVendorApp(db, biz.businessId, vendor, app1.id))).toBe(1);
    const second = await expense("2026-10-09", vendor);
    const tied = async (id: string) => (await owner().query("SELECT app_id FROM expenses WHERE id = $1", [id])).rows[0].app_id;
    expect(await tied(first)).toBe(app1.id);
    expect(await tied(second)).toBe(app1.id);
    expect((await ledger.tx(actor, (db) => listApps(db, biz.businessId))).find((a) => a.id === app1.id)!.vendors).toMatchObject([{ name: "Sample Ads (fake)" }]);
    // Letting go leaves what is already tied and stops tying new ones.
    await ledger.tx(actor, (db) => setVendorApp(db, biz.businessId, vendor, null));
    expect(await tied(await expense("2026-10-12", vendor))).toBeNull();
    expect(await tied(second)).toBe(app1.id);
  });

  it("the home screen's month adds up and names the latest sales by product", async () => {
    const { biz, actor, ledger } = await seeded();
    const v = await ledger.tx(actor, (db) => appToday(db, biz.businessId));
    expect(v.apps.reduce((t, a) => t + a.netMinor, 0)).toBe(v.month.netMinor);
    expect(v.month.netMinor).toBe(v.month.incomeMinor - v.month.expensesMinor);
    expect(v.recent.length).toBeGreaterThan(0);
    expect(v.recent.every((r) => r.soldForYou && r.title !== "Sale")).toBe(true);
    expect(v.waitingMonths).toBe(0);
  });
});
