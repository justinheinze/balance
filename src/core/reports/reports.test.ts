import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DateTime } from "luxon";
import { Ledger, manualConnection } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import { csvAdapter } from "@/adapters/csv";
import { paymentsMapping, payoutsMapping } from "@/adapters/csv/fixtures/mappings";
import entries from "@/adapters/manual/fixtures/entries.json";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { adjacent, calendarYearOf, currentPeriod, customPeriod, parsePeriod, periodOfKind, yearPeriod } from "./period";
import { monthlyPnl, pnlEntries, pnlReport } from "./pnl";
import { NO_TAX_LINE, taxLineSummary } from "./tax-lines";
import { missingReceipts } from "./receipts";
import { BY_HAND, payoutReconciliation, setReportedCardTotal } from "./payouts";

const jan = { timeZone: "America/Chicago", fiscalYearStartMonth: 1 };
const july = { timeZone: "America/Chicago", fiscalYearStartMonth: 7 };

describe("report periods", () => {
  it("reads each kind from the URL", () => {
    expect(parsePeriod({ period: "2026-11" }, jan)).toMatchObject({ kind: "month", from: "2026-11-01", to: "2026-12-01", label: "November 2026" });
    expect(parsePeriod({ period: "2026-Q4" }, jan)).toMatchObject({ kind: "quarter", from: "2026-10-01", to: "2027-01-01", label: "Oct–Dec 2026" });
    expect(parsePeriod({ period: "2026" }, jan)).toMatchObject({ kind: "year", from: "2026-01-01", to: "2027-01-01", label: "2026" });
    expect(parsePeriod({ from: "2026-11-03", to: "2026-11-20" }, jan)).toMatchObject({ kind: "custom", from: "2026-11-03", to: "2026-11-21", query: "from=2026-11-03&to=2026-11-20" });
  });

  it("follows a fiscal year that doesn't start in January", () => {
    const fy = parsePeriod({ period: "FY2026" }, july);
    expect(fy).toMatchObject({ from: "2026-07-01", to: "2027-07-01", label: "FY2026 (Jul 2026 – Jun 2027)", query: "period=FY2026" });
    expect(currentPeriod("year", july, DateTime.fromISO("2027-03-10T12:00:00Z")).from).toBe("2026-07-01");
    expect(calendarYearOf(fy)).toBeNull();
    expect(calendarYearOf(yearPeriod(2026, jan))).toBe(2026);
  });

  it("steps to the previous and next period, across year ends", () => {
    const { prev, next } = adjacent(parsePeriod({ period: "2026-Q1" }, jan), jan);
    expect([prev.query, next.query]).toEqual(["period=2025-Q4", "period=2026-Q2"]);
    const m = adjacent(parsePeriod({ period: "2026-12" }, jan), jan);
    expect([m.prev.query, m.next.query]).toEqual(["period=2026-11", "period=2027-01"]);
    const c = adjacent(customPeriod("2026-11-01", "2026-11-10")!, jan);
    expect([c.prev.from, c.next.from, c.next.to]).toEqual(["2026-10-22", "2026-11-11", "2026-11-21"]);
  });

  it("switches kind around the same start date", () => {
    const m = parsePeriod({ period: "2026-08" }, july);
    expect(periodOfKind(m, "quarter", july).query).toBe("period=2026-Q3");
    expect(periodOfKind(m, "year", july).query).toBe("period=FY2026");
    expect(periodOfKind(parsePeriod({ period: "2026-03" }, july), "year", july).query).toBe("period=FY2025");
  });

  it("falls back to the current period for a bad or reversed range", () => {
    const now = currentPeriod("month", jan);
    expect(parsePeriod({ period: "2026-13" }, jan).query).toBe(now.query);
    expect(parsePeriod({ from: "2026-11-20", to: "2026-11-01" }, jan).query).toBe(now.query);
    expect(customPeriod("2020-01-01", "2026-01-01")).toBeNull();
  });
});

describe.skipIf(!hasDb)("reports over the ledger", () => {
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
  const nov = { from: "2026-11-01", to: "2026-12-01" };
  const q4 = { from: "2026-10-01", to: "2027-01-01" };

  it("a quarter's P&L includes its months, and drill-down works on any period", async () => {
    const { biz, actor, ledger } = await seeded();
    const [month, quarter] = await ledger.tx(actor, async (db) => [await monthlyPnl(db, biz.businessId, "2026-11"), await pnlReport(db, biz.businessId, q4)]);
    expect(quarter.totals).toEqual(month.totals);
    expect(quarter.income).toEqual(month.income);
    const row = quarter.income.find((r) => r.name === "Massage services")!;
    const e = await ledger.tx(actor, (db) => pnlEntries(db, biz.businessId, q4, "income", row.categoryId!));
    expect(e.reduce((t, x) => t + x.amountMinor, 0)).toBe(row.amountMinor);
  });

  it("tax category summary regroups the P&L by tax line and adds up to it", async () => {
    const { biz, actor, ledger } = await seeded();
    const [pnl, tax] = await ledger.tx(actor, async (db) => [await pnlReport(db, biz.businessId, nov), await taxLineSummary(db, biz.businessId, nov)]);
    expect(tax.totals).toEqual(pnl.totals);
    const gross = tax.income.find((l) => l.code === "sched_c:1")!;
    expect(gross).toMatchObject({ label: "Schedule C line 1: Gross receipts", placeholder: true });
    // The cash-basis gift card row has no category, so no tax line until the preparer assigns one.
    expect(tax.income.map((l) => l.code)).toEqual(["sched_c:1", "sched_c:2", null]);
    expect(gross.categories.map((c) => c.name)).toEqual(["Massage services", "Retail product sales"]);
    expect(tax.income[1]!.categories.map((c) => c.name)).toEqual(["Discounts given"]);
    // The two uncategorized expenses have no line yet.
    expect(tax.expenses).toEqual([expect.objectContaining({ code: null, label: NO_TAX_LINE, amountMinor: 13200 })]);
    expect(tax.mappingUnconfirmed).toBe(true);
  });

  it("an edited mapping is no longer a placeholder", async () => {
    const { biz, actor, ledger } = await seeded();
    await owner().query(
      `UPDATE categories SET tax_line_code = '1a', tax_line_label = 'Gross receipts (edited)'
        WHERE business_id = $1 AND tax_line_code = 'sched_c:1'`,
      [biz.businessId],
    );
    await owner().query("UPDATE business_tax_settings SET ask_preparer = '{}' WHERE business_id = $1", [biz.businessId]);
    const tax = await ledger.tx(actor, (db) => taxLineSummary(db, biz.businessId, nov));
    expect(tax.income.find((l) => l.code === "1a")).toMatchObject({ label: "Gross receipts (edited)", placeholder: false });
  });

  it("missing receipts lists expenses without one, above the threshold", async () => {
    const { biz, actor, ledger } = await seeded();
    let r = await ledger.tx(actor, (db) => missingReceipts(db, biz.businessId, nov));
    expect(r.thresholdMinor).toBeNull();
    expect(r.items.map((i) => i.amountMinor)).toEqual([8400, 8000]);
    expect(r.items[0]).toMatchObject({ date: "2026-11-02", vendor: "Fresh Linen Co (fake)", categories: ["Uncategorized"] });

    await owner().query("UPDATE business_tax_settings SET missing_receipt_threshold_minor = 8200 WHERE business_id = $1", [biz.businessId]);
    r = await ledger.tx(actor, (db) => missingReceipts(db, biz.businessId, nov));
    expect(r.items.map((i) => i.amountMinor)).toEqual([8400]);

    // Attaching a receipt takes it off the list.
    await owner().query(
      `INSERT INTO receipts (business_id, expense_id, blob_pathname, content_type, byte_size, sha256)
       VALUES ($1::uuid, $2, 'receipts/' || $1::text || '/fake.pdf', 'application/pdf', 10, '\\x00')`,
      [biz.businessId, r.items[0]!.expenseId],
    );
    r = await ledger.tx(actor, (db) => missingReceipts(db, biz.businessId, nov));
    expect(r.items).toEqual([]);
    expect(r.consideredCount).toBe(1);
  });

  it("payout reconciliation: hand-entered card payments and refunds", async () => {
    const { biz, actor, ledger } = await seeded();
    const r = await ledger.tx(actor, (db) => payoutReconciliation(db, biz.businessId, nov));
    expect(r.calendarYear).toBeNull();
    expect(r.sources).toEqual([
      expect.objectContaining({ connectionId: null, name: BY_HAND, cardPaymentsMinor: 10098, cardPaymentCount: 1, cardRefundsMinor: 2598, feesMinor: 0, depositsMinor: 0, tracksDeposits: false }),
    ]);
    // With no deposit records to compare, they stay out of the difference.
    expect(r.totals.differenceMinor).toBe(0);
  });

  it("payout reconciliation: imported payments and deposits tie out, and the year compares to the reported gross", async () => {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const fixture = (f: string) => fs.readFileSync(path.join(__dirname, "../../adapters/csv/fixtures", f), "utf8");
    const pay = await ledger.createConnection(actor, "csv", "Processor payments", paymentsMapping);
    const dep = await ledger.createConnection(actor, "csv", "Processor deposits", payoutsMapping);
    for (const [c, f] of [[pay, "payments.csv"], [dep, "payouts.csv"]] as const) {
      const inputs = await csvAdapter.parseFile!({ name: f, text: fixture(f) }, c, biz);
      expect((await ledger.ingest(actor, csvAdapter, c, inputs)).failed).toEqual([]);
    }

    const r = await ledger.tx(actor, (db) => payoutReconciliation(db, biz.businessId, nov));
    // The deposit report was imported separately but joins the payments it settled.
    expect(r.sources).toEqual([
      expect.objectContaining({
        connectionId: pay.id, name: "Processor payments", cardPaymentsMinor: 25598, cardPaymentCount: 2, feesMinor: 804,
        expectedNetMinor: 24794, depositsMinor: 24794, depositCount: 1, depositsAtBankCount: 0, differenceMinor: 0,
      }),
    ]);

    const year = { from: "2026-01-01", to: "2027-01-01" };
    let y = await ledger.tx(actor, (db) => payoutReconciliation(db, biz.businessId, year));
    expect(y.calendarYear).toBe(2026);
    expect(y.sources[0]!.reported).toEqual({ grossMinor: null, differenceMinor: null });

    await ledger.tx(actor, (db) => setReportedCardTotal(db, biz.businessId, { calendarYear: 2026, connectionId: pay.id!, grossMinor: 25000 }));
    await ledger.tx(actor, (db) => setReportedCardTotal(db, biz.businessId, { calendarYear: 2026, connectionId: pay.id!, grossMinor: 25598 }));
    await ledger.tx(actor, (db) => setReportedCardTotal(db, biz.businessId, { calendarYear: 2026, connectionId: null, grossMinor: 1000 }));
    y = await ledger.tx(actor, (db) => payoutReconciliation(db, biz.businessId, year));
    expect(y.sources.map((s) => [s.name, s.reported])).toEqual([
      ["Processor payments", { grossMinor: 25598, differenceMinor: 0 }],
      [BY_HAND, { grossMinor: 1000, differenceMinor: -1000 }],
    ]);
    // A correction updates the one row; the audit log keeps the earlier figure.
    const audit = await owner().query(
      "SELECT action FROM audit_log WHERE business_id = $1 AND table_name = 'reported_card_totals' ORDER BY at", [biz.businessId]);
    expect(audit.rows.map((a) => a.action)).toEqual(["insert", "update", "insert"]);

    // The accountant can read it but not change it.
    const acct = crypto.randomUUID();
    await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [acct, `acct-${acct}@example.test`]);
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'accountant')", [biz.businessId, acct]);
    const asAcct = { userId: acct, businessId: biz.businessId };
    expect((await ledger.tx(asAcct, (db) => payoutReconciliation(db, biz.businessId, year))).sources[0]!.reported!.grossMinor).toBe(25598);
    await expect(ledger.tx(asAcct, (db) => setReportedCardTotal(db, biz.businessId, { calendarYear: 2026, connectionId: null, grossMinor: 5 })))
      .rejects.toThrow(/row-level security/);
  });
});
