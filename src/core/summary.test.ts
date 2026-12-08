import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { lastWeek, movement, periodsJustEnded, reminderEmail, summaryEmail, summaryLines, type WeekSummary } from "./summary";

const ctx = { timeZone: "America/Chicago", fiscalYearStartMonth: 1 };
const at = (s: string) => DateTime.fromISO(s, { zone: "America/Chicago" });

describe("last week", () => {
  it("is the last full Monday to Sunday in the business's time zone", () => {
    // Tuesday Dec 8 2026
    expect(lastWeek(at("2026-12-08T09:00"), ctx.timeZone)).toEqual({ from: "2026-11-30", to: "2026-12-07", label: "Nov 30 – Dec 6, 2026" });
    // On a Monday, it is the week that just ended.
    expect(lastWeek(at("2026-12-07T00:30"), ctx.timeZone).from).toBe("2026-11-30");
    // Late Sunday in Chicago is already Monday in UTC; the business's day decides.
    expect(lastWeek(DateTime.fromISO("2026-12-07T03:00:00Z"), ctx.timeZone).from).toBe("2026-11-23");
  });
  it("names both years when the week crosses one", () => {
    expect(lastWeek(at("2027-01-05T09:00"), ctx.timeZone).label).toBe("Dec 28, 2026 – Jan 3, 2027");
  });
});

describe("periods that just ended", () => {
  const s = { estimatePeriods: "quarters" as const, salesTaxFiling: "quarterly" as const };
  it("mentions a quarter the day after it ends, once", () => {
    const r = periodsJustEnded("2026-09-29", "2026-10-01", ctx, s);
    expect(r.map((x) => x.key)).toEqual(["estimate:2026-07-01", "sales-tax:2026-07-01"]);
    expect(r[0]!.title).toBe("The estimate period Jul–Sep 2026 has ended");
    expect(r[1]!.path).toBe("reports/sales-tax?period=2026-Q3");
    expect(periodsJustEnded("2026-09-30", "2026-10-02", ctx, s)).toEqual([]);
  });
  it("says nothing on the last day itself", () => {
    expect(periodsJustEnded("2026-09-28", "2026-09-30", ctx, s)).toEqual([]);
  });
  it("adds the year at year end, and never gives a due date", () => {
    const r = periodsJustEnded("2026-12-30", "2027-01-01", ctx, s);
    expect(r.map((x) => x.key)).toEqual(["estimate:2026-10-01", "sales-tax:2026-10-01", "year:2026-01-01"]);
    for (const x of r) expect(`${x.title} ${x.body}`).not.toMatch(/due (on|by)|\b(Jan|Apr|Jun|Sep)\w* 15\b/);
  });
  it("follows uneven estimate periods, monthly filing and a fiscal year", () => {
    const uneven = periodsJustEnded("2026-05-30", "2026-06-01", ctx, { estimatePeriods: "uneven", salesTaxFiling: "monthly" });
    expect(uneven.map((x) => x.key)).toEqual(["estimate:2026-04-01", "sales-tax:2026-05-01"]);
    const july = periodsJustEnded("2026-06-29", "2026-07-01", { ...ctx, fiscalYearStartMonth: 7 }, { estimatePeriods: "quarters", salesTaxFiling: null });
    expect(july.map((x) => x.key)).toEqual(["estimate:2026-04-01", "year:2025-07-01"]);
    expect(july[1]!.title).toBe("FY2025 has ended");
  });
  it("looks back a month at most when first turned on", () => {
    expect(periodsJustEnded(null, "2026-10-20", ctx, s).map((x) => x.key)).toEqual(["estimate:2026-07-01", "sales-tax:2026-07-01"]);
    expect(periodsJustEnded(null, "2026-11-20", ctx, s)).toEqual([]);
  });
});

const summary: WeekSummary = {
  business: "Willow <Wellness> (fake)", currency: "USD",
  week: { from: "2026-11-30", to: "2026-12-07", label: "Nov 30 – Dec 6, 2026" },
  totals: { incomeMinor: 410000, expensesMinor: 250000, netMinor: 160000 },
  before: { incomeMinor: 380000, expensesMinor: 250000, netMinor: 130000 },
  month: { label: "December", totals: { incomeMinor: 350000, expensesMinor: 90000, netMinor: 260000 } },
  topExpenses: [{ categoryId: "r", name: "Rent", amountMinor: 200000 }],
  quiet: false,
};

describe("the words", () => {
  it("describes how an amount moved", () => {
    expect(movement(1500, 1000, "USD")).toBe("up $5.00 (50%) from the week before");
    expect(movement(1000, 1000, "USD")).toBe("the same as the week before");
    expect(movement(500, 0, "USD")).toBe("up $5.00 from the week before");
  });
  it("leads with what was kept", () => {
    const l = summaryLines(summary);
    expect(l.kept).toBe("You kept $1,600.00, up $300.00 (23%) from the week before.");
    expect(l.wentOut).toBe("$2,500.00 went out, the same as the week before.");
    expect(summaryLines({ ...summary, totals: { incomeMinor: 0, expensesMinor: 5000, netMinor: -5000 } }).kept).toBe("You spent $50.00 more than came in.");
    expect(summaryLines({ ...summary, quiet: true }).kept).toBe("Nothing came in or went out.");
    expect(l.month).toBe("December so far: $2,600.00 kept, from $3,500.00 in and $900.00 out.");
    expect(summaryLines({ ...summary, month: { label: "December", totals: { incomeMinor: 1000, expensesMinor: 3000, netMinor: -2000 } } }).month)
      .toBe("December so far: $20.00 more went out than came in, with $10.00 in and $30.00 out.");
  });
  it("builds an email with links back and a way to turn it off", () => {
    const e = summaryEmail(summary, { base: "https://books.example/b/1", waiting: 3, reminders: periodsJustEnded("2026-09-29", "2026-10-01", ctx, { estimatePeriods: "quarters", salesTaxFiling: null }) });
    expect(e.subject).toBe("Willow <Wellness> (fake): your week, Nov 30 – Dec 6, 2026");
    expect(e.text).toContain("You kept $1,600.00");
    expect(e.text).toContain("3 things are waiting in your Inbox: https://books.example/b/1/inbox");
    expect(e.text).toContain("https://books.example/b/1/reports/estimates");
    expect(e.text).toContain("https://books.example/b/1/settings/notifications");
    expect(e.html).toContain("Willow &lt;Wellness&gt; (fake)");
    expect(e.html).not.toContain("<Wellness>");
  });
  it("builds a reminder email on its own", () => {
    const r = periodsJustEnded("2026-12-30", "2027-01-01", ctx, { estimatePeriods: "quarters", salesTaxFiling: null });
    expect(reminderEmail("Willow (fake)", r, "https://books.example/b/1").subject).toBe("Willow (fake): 2 periods have ended");
    expect(reminderEmail("Willow (fake)", r.slice(1), "https://books.example/b/1").subject).toBe("Willow (fake): 2026 has ended");
  });
});

import { afterAll } from "vitest";
import { Ledger, manualConnection } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import entries from "@/adapters/manual/fixtures/entries.json";
import { app, closePools, hasDb, newBusiness } from "../../tests/helpers/db";
import { loadWeekSummary } from "./summary";
import { pnlReport } from "./reports/pnl";

describe.skipIf(!hasDb)("last week from the books", () => {
  afterAll(closePools);
  it("matches the profit and loss for the same days", async () => {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const conn = manualConnection(biz.businessId);
    for (const body of entries) await ledger.ingest(actor, manualAdapter, conn, await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn));
    // The fixture entries fall on Nov 2 to 10, 2026; Monday Nov 9 looks back at Nov 2 to 8.
    await ledger.tx(actor, async (db) => {
      const s = await loadWeekSummary(db, biz.businessId, at("2026-11-09T08:00"));
      expect(s.week).toMatchObject({ from: "2026-11-02", to: "2026-11-09" });
      expect(s.totals).toEqual((await pnlReport(db, biz.businessId, { from: "2026-11-02", to: "2026-11-09" })).totals);
      expect(s.month).toMatchObject({ label: "November" });
      expect(s.month.totals).toEqual((await pnlReport(db, biz.businessId, { from: "2026-11-01", to: "2026-11-09" })).totals);
      expect(s.before).toEqual({ incomeMinor: 0, expensesMinor: 0, netMinor: 0 });
      expect(s.quiet).toBe(false);
      expect(s.topExpenses[0]!.amountMinor).toBeGreaterThan(0);
    });
  });
});
