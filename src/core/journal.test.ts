import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Ledger, manualConnection } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import entries from "@/adapters/manual/fixtures/entries.json";
import { app, closePools, hasDb, newBusiness, owner, type TestBusiness } from "../../tests/helpers/db";
import { BooksLockedError, setLock } from "./books-lock";
import { seedDemoBusiness } from "./demo";
import {
  BOOKS_START, JournalError, accountLedger, accountTotals, balanceSheet, fiscalYearStart, journal, postJournalEntry, postableAccounts,
  sheetFrom, trialBalance, voidJournalEntry, type Journal,
} from "./journal";
import { pnlReport, pnlSeries } from "./reports/pnl";

const NOW = new Date("2026-11-27T21:30:00Z");
const YEAR = { from: "2026-01-01", to: "2027-01-01" };
const EVER = { from: BOOKS_START, to: "2027-01-01" };

/** Income less expenses, read off the journal's income and expense accounts. */
function earned(j: Journal, from = j.from, to = j.to) {
  let income = 0, expenses = 0;
  for (const t of accountTotals(j, from, to)) {
    if (t.account.kind === "income") income += t.creditMinor - t.debitMinor;
    if (t.account.kind === "expense") expenses += t.debitMinor - t.creditMinor;
  }
  return { incomeMinor: income, expensesMinor: expenses, netMinor: income - expenses };
}

function everyEntryBalances(j: Journal) {
  for (const e of j.entries) {
    const debits = e.lines.reduce((t, l) => t + l.debitMinor, 0), credits = e.lines.reduce((t, l) => t + l.creditMinor, 0);
    if (debits !== credits) throw new Error(`${e.key} on ${e.date} doesn't balance: ${debits} against ${credits}`);
    for (const l of e.lines) {
      if (!j.accounts.has(l.account)) throw new Error(`${e.key} names an account that isn't listed: ${l.account}`);
      if ((l.debitMinor === 0) === (l.creditMinor === 0) || l.debitMinor < 0 || l.creditMinor < 0) throw new Error(`${e.key} has a line that isn't one debit or one credit`);
    }
  }
}

describe("fiscal years", () => {
  it("finds the first day of the year a date falls in", () => {
    expect(fiscalYearStart("2026-11-27", 1)).toBe("2026-01-01");
    expect(fiscalYearStart("2026-03-10", 7)).toBe("2025-07-01");
    expect(fiscalYearStart("2026-07-01", 7)).toBe("2026-07-01");
  });
});

describe.skipIf(!hasDb)("the books as double entries", () => {
  afterAll(closePools);
  const ledger = () => new Ledger(app());
  const actorOf = (biz: TestBusiness) => ({ userId: biz.ownerUserId, businessId: biz.businessId });

  /** Every setting that moves a number between income, expenses and what's held. */
  const SETTINGS = [
    "accounting_basis = 'cash', revenue_presentation = 'gross_with_fee_expense', tips_in_gross_receipts = false, sales_tax_in_gross_receipts = false, apply_business_use_pct = true",
    "accounting_basis = 'accrual', revenue_presentation = 'gross_with_fee_expense', tips_in_gross_receipts = false, sales_tax_in_gross_receipts = false, apply_business_use_pct = true",
    "accounting_basis = 'cash', revenue_presentation = 'net_of_fees', tips_in_gross_receipts = true, sales_tax_in_gross_receipts = true, apply_business_use_pct = false",
    "accounting_basis = 'accrual', revenue_presentation = 'net_of_fees', tips_in_gross_receipts = true, sales_tax_in_gross_receipts = true, apply_business_use_pct = false",
  ];

  /** The journal agrees with the profit and loss, and the balance sheet balances, under each setting. */
  async function tiesOut(biz: TestBusiness) {
    const actor = actorOf(biz);
    const months = Array.from({ length: 11 }, (_, i) => ({ from: `2026-${String(i + 1).padStart(2, "0")}-01`, to: `2026-${String(i + 2).padStart(2, "0")}-01` }));
    for (const settings of SETTINGS) {
      await owner().query(`UPDATE business_tax_settings SET ${settings} WHERE business_id = $1`, [biz.businessId]);
      await ledger().tx(actor, async (db) => {
        const j = await journal(db, biz.businessId, EVER);
        expect(j.entries.length).toBeGreaterThan(100);
        everyEntryBalances(j);
        const pnl = await pnlReport(db, biz.businessId, YEAR);
        expect(earned(j, YEAR.from, YEAR.to), settings).toEqual(pnl.totals);
        // Month by month too, so nothing is dated differently in the two reports.
        const byMonth = await pnlSeries(db, biz.businessId, months);
        months.forEach((m, i) => expect(earned(j, m.from, m.to), `${m.from} ${settings}`).toEqual(byMonth[i]!.totals));
        // Each income and expense row of the P&L is an account with the same total.
        const totals = accountTotals(j, YEAR.from, YEAR.to);
        const byName = (kind: string) => {
          const m = new Map<string, number>();
          for (const t of totals) if (t.account.kind === kind) m.set(t.account.name, (m.get(t.account.name) ?? 0) + (kind === "income" ? t.creditMinor - t.debitMinor : t.debitMinor - t.creditMinor));
          return m;
        };
        const income = byName("income"), expense = byName("expense");
        for (const r of pnl.income) expect(income.get(r.name) ?? 0, `${r.name} ${settings}`).toBe(r.amountMinor);
        for (const r of pnl.expenses) expect(expense.get(r.name) ?? 0, `${r.name} ${settings}`).toBe(r.amountMinor);

        const tb = trialBalance(j);
        expect(tb.debitMinor).toBe(tb.creditMinor);
        const sheet = sheetFrom(j, "2026-11-27");
        expect(sheet.differenceMinor).toBe(0);
        expect(sheet.totals.assetsMinor).not.toBe(0);
        // This year's earnings on the sheet are the P&L for the year so far.
        const soFar = await pnlReport(db, biz.businessId, { from: "2026-01-01", to: "2026-11-28" });
        expect(sheet.equity.find((r) => r.key === "earned:this-year")!.amountMinor).toBe(soFar.totals.netMinor);
        expect(await balanceSheet(db, biz.businessId, "2026-11-27")).toEqual(sheet);
      });
    }
  }

  it("ties out for a sample appointment business with gift cards, packages, tips, sales tax, deposits and invoices", async () => {
    const biz = await newBusiness("Sample Wellness (fake)");
    await owner().query(
      `UPDATE business_profiles SET sells_retail = true, collects_sales_tax = true, sells_gift_cards = true, sells_packages = true,
         practitioner_arrangement = 'mixed', payment_channels = '{card_processor,cash,transfer}', bank_feed_mode = 'automatic', onboarding_completed_at = now()
        WHERE business_id = $1`, [biz.businessId]);
    await owner().query("UPDATE business_tax_settings SET gift_card_tracking = 'per_card', sales_tax_filing_frequency = 'quarterly', sales_tax_taxable_default = 'products' WHERE business_id = $1", [biz.businessId]);
    const actor = actorOf(biz);
    await ledger().tx(actor, async (db) => {
      await db.query("SELECT app.mark_demo_business($1)", [biz.businessId]);
      await seedDemoBusiness(db, actor, { now: NOW });
    });
    await tiesOut(biz);
    // On accrual the gift cards and packages still owed are on the sheet as what the business owes.
    await ledger().tx(actor, async (db) => {
      const sheet = await balanceSheet(db, biz.businessId, "2026-11-27");
      expect(sheet.basis).toBe("accrual");
      expect(sheet.liabilities.map((r) => r.name).join()).toMatch(/gift card/i);
      // Card payments wait in "not deposited yet" until their deposit; deposits land in the bank.
      expect(sheet.assets.find((r) => r.key === "s:on_the_way")).toBeDefined();
      expect(sheet.assets.some((r) => r.key.startsWith("a:"))).toBe(true);
    });
  }, 240_000);

  it("ties out for a sample app business paid by stores weeks later", async () => {
    const biz = await newBusiness("Sample Apps (fake)", "software");
    await owner().query(
      `UPDATE business_profiles SET payment_channels = '{app_store,card_processor,transfer}', practitioner_arrangement = 'contractors',
         collects_sales_tax = false, sells_gift_cards = false, sells_packages = false, sells_retail = false, bank_feed_mode = 'automatic',
         work_locations = '{home}', onboarding_completed_at = now() WHERE business_id = $1`, [biz.businessId]);
    const actor = actorOf(biz);
    await ledger().tx(actor, async (db) => {
      await db.query("SELECT app.seed_home_categories($1)", [biz.businessId]);
      await db.query("SELECT app.mark_demo_business($1)", [biz.businessId]);
      await seedDemoBusiness(db, actor, { now: NOW });
    });
    await tiesOut(biz);
  }, 240_000);

  it("ties out for a sample marketplace seller, with items on hand at cost", async () => {
    const biz = await newBusiness("Sample Resale (fake)", "marketplace");
    await owner().query(
      `UPDATE business_profiles SET payment_channels = '{marketplace}', practitioner_arrangement = 'owner_only', marketplace_sells = '{resale,made,royalties}',
         sells_personal_items = true, collects_sales_tax = false, sells_gift_cards = false, sells_packages = false, sells_retail = true,
         bank_feed_mode = 'automatic', onboarding_completed_at = now() WHERE business_id = $1`, [biz.businessId]);
    const actor = actorOf(biz);
    await ledger().tx(actor, async (db) => {
      await db.query("SELECT app.mark_demo_business($1)", [biz.businessId]);
      await seedDemoBusiness(db, actor, { now: NOW });
    });
    await tiesOut(biz);
    // What's on hand on the sheet is the cost of the items still in stock.
    const stock = (await owner().query(
      `SELECT coalesce(sum(cost_minor), 0)::bigint AS cost FROM items
        WHERE business_id = $1 AND voided_at IS NULL AND NOT personal AND acquired_on <= '2026-11-27' AND (left_on IS NULL OR left_on > '2026-11-27')`,
      [biz.businessId],
    )).rows[0];
    const sheet = await ledger().tx(actor, (db) => balanceSheet(db, biz.businessId, "2026-11-27"));
    expect(sheet.assets.find((r) => r.key === "s:inventory")?.amountMinor ?? 0).toBe(Number(stock.cost));
    expect(Number(stock.cost)).toBeGreaterThan(0);
  }, 240_000);

  async function seeded() {
    const biz = await newBusiness();
    const actor = actorOf(biz);
    const conn = manualConnection(biz.businessId);
    const inputs = [];
    for (const body of entries) inputs.push(...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn)));
    expect((await ledger().ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);
    const cat = async (key: string) => (await owner().query("SELECT id FROM categories WHERE business_id = $1 AND template_key = $2", [biz.businessId, key])).rows[0].id as string;
    const bank = (await owner().query(
      "INSERT INTO accounts (business_id, type, nickname, last_four, currency) VALUES ($1, 'checking', 'Operating (fake)', '4321', 'USD') RETURNING id", [biz.businessId],
    )).rows[0].id as string;
    return { biz, actor, cat, bank };
  }
  const nov = { from: "2026-11-01", to: "2026-12-01" };

  it("reads a payment, a refund and an expense as balanced entries", async () => {
    const { biz, actor } = await seeded();
    const j = await ledger().tx(actor, (db) => journal(db, biz.businessId, nov));
    everyEntryBalances(j);
    const name = (key: string) => j.accounts.get(key)!.name;
    // The cash payment: service income and tips owed on one side, money not yet deposited on the other.
    const cash = j.entries.find((e) => e.source.type === "payment" && e.date === "2026-11-04")!;
    // Debits first; the lines of one payment come in no promised order after that.
    const shape = (e: typeof cash) => e.lines.map((l) => [name(l.account), l.debitMinor, l.creditMinor] as const).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    expect(cash.lines[0]).toMatchObject({ account: "s:cash", debitMinor: 10500 });
    expect(shape(cash)).toEqual([
      ["Cash on hand", 10500, 0], ["Massage services", 0, 9000], ["Tips owed to practitioners", 0, 1500],
    ]);
    expect(cash.description).toBe("Payment, Robin Sample");
    // The card payment waits to be deposited.
    const card = j.entries.find((e) => e.source.type === "payment" && e.date === "2026-11-03")!;
    expect(card.lines.find((l) => l.account === "s:on_the_way")).toMatchObject({ debitMinor: 15098 - 5000, description: "Payment, Pat Example" });
    // The phone bill is 60% business: the rest is the owner's, and the whole bill left an account nobody chose.
    const phone = j.entries.find((e) => e.source.type === "expense" && e.date === "2026-11-10")!;
    expect(shape(phone)).toEqual([
      ["Uncategorized", 4800, 0], ["Owner: personal share and personal sales", 3200, 0], ["Not assigned to an account", 0, 8000],
    ]);
    const refund = j.entries.find((e) => e.source.type === "refund")!;
    expect(refund.lines.at(-1)).toMatchObject({ account: "s:on_the_way", creditMinor: 2598, description: "Refund, Pat Example" });
  });

  it("an expense paid from an account, and a deposit, move that account", async () => {
    const { biz, actor, bank } = await seeded();
    await owner().query("UPDATE expenses SET payment_account_id = $2 WHERE business_id = $1 AND incurred_on = '2026-11-02'", [biz.businessId, bank]);
    const raw = (await owner().query("SELECT id FROM raw_events WHERE business_id = $1 LIMIT 1", [biz.businessId])).rows[0].id;
    await owner().query(
      `INSERT INTO payouts (business_id, arrival_on, destination_account_id, currency, gross_minor, fees_minor, refunds_minor, net_minor, source, external_id, raw_event_id)
       VALUES ($1, '2026-11-06', $2, 'USD', 10098, 300, 2598, 7200, 'manual', 'fake-deposit-1', $3)`, [biz.businessId, bank, raw]);
    const j = await ledger().tx(actor, (db) => journal(db, biz.businessId, nov));
    everyEntryBalances(j);
    const book = accountLedger(j, `a:${bank}`, nov.from, nov.to)!;
    expect(book.account).toMatchObject({ name: "Operating (fake) (ends 4321)", kind: "asset" });
    expect(book.lines.map((l) => [l.date, l.debitMinor, l.creditMinor, l.balanceMinor])).toEqual([
      ["2026-11-02", 0, 8400, -8400], ["2026-11-06", 7200, 0, -1200],
    ]);
    expect(book.closingMinor).toBe(-1200);
    // The deposit emptied that much out of what was waiting.
    const waiting = accountLedger(j, "s:on_the_way", nov.from, nov.to)!;
    expect(waiting.lines.find((l) => l.source.type === "payout")).toMatchObject({ creditMinor: 7200 });
    // A business that keeps one cash drawer account gets its cash sales there.
    const drawer = (await owner().query(
      "INSERT INTO accounts (business_id, type, nickname, currency, balance_minor, balance_on) VALUES ($1, 'cash_drawer', 'Front desk drawer (fake)', 'USD', 12000, '2026-11-20') RETURNING id", [biz.businessId],
    )).rows[0].id as string;
    const withDrawer = await ledger().tx(actor, (db) => journal(db, biz.businessId, nov));
    everyEntryBalances(withDrawer);
    expect(accountLedger(withDrawer, `a:${drawer}`, nov.from, nov.to)).toMatchObject({ closingMinor: 10500, account: { stated: { amountMinor: 12000, on: "2026-11-20" } } });
    expect(withDrawer.accounts.has("s:cash")).toBe(false);
  });

  it("a posted entry counts on the profit and loss and the balance sheet, and a voided one stops counting", async () => {
    const { biz, actor, cat, bank } = await seeded();
    const [equipment, rent] = [await cat("asset_equipment"), await cat("exp_rent")];
    const before = await ledger().tx(actor, (db) => pnlReport(db, biz.businessId, nov));
    const opening = await ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, {
      entryOn: "2026-11-01", memo: "Opening balances", opening: true,
      lines: [{ account: `a:${bank}`, debitMinor: 500_000, creditMinor: 0 }, { account: `c:${equipment}`, debitMinor: 240_000, creditMinor: 0 }, { account: "s:opening", debitMinor: 0, creditMinor: 740_000 }],
    }));
    const id = await ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, {
      entryOn: "2026-11-30", memo: "Rent owed for November",
      lines: [{ account: `c:${rent}`, debitMinor: 90_000, creditMinor: 0, note: "Studio rent" }, { account: `a:${bank}`, debitMinor: 0, creditMinor: 90_000 }],
    }));
    expect(opening).not.toBe(id);

    const after = await ledger().tx(actor, (db) => pnlReport(db, biz.businessId, nov));
    expect(after.totals.expensesMinor).toBe(before.totals.expensesMinor + 90_000);
    expect(after.totals.incomeMinor).toBe(before.totals.incomeMinor);
    expect(after.expenses.find((r) => r.categoryId === rent)).toMatchObject({ amountMinor: 90_000 });

    const sheet = await ledger().tx(actor, (db) => balanceSheet(db, biz.businessId, "2026-11-30"));
    expect(sheet.differenceMinor).toBe(0);
    expect(sheet.hasOpening).toBe(true);
    expect(sheet.assets.find((r) => r.key === `a:${bank}`)).toMatchObject({ amountMinor: 410_000 });
    expect(sheet.assets.find((r) => r.key === `c:${equipment}`)).toMatchObject({ amountMinor: 240_000 });
    expect(sheet.equity.find((r) => r.key === "s:opening")).toMatchObject({ name: "Opening balances", amountMinor: 740_000 });
    expect(sheet.equity.find((r) => r.key === "earned:this-year")!.amountMinor).toBe(after.totals.netMinor);
    // The day before, the rent hadn't been posted.
    const dayBefore = await ledger().tx(actor, (db) => balanceSheet(db, biz.businessId, "2026-11-29"));
    expect(dayBefore.assets.find((r) => r.key === `a:${bank}`)).toMatchObject({ amountMinor: 500_000 });

    await ledger().tx(actor, (db) => voidJournalEntry(db, biz.businessId, id, "Paid by the landlord's credit"));
    expect((await ledger().tx(actor, (db) => pnlReport(db, biz.businessId, nov))).totals).toEqual(before.totals);
    await expect(ledger().tx(actor, (db) => voidJournalEntry(db, biz.businessId, id, "again"))).rejects.toThrow(JournalError);
    const voided = (await owner().query("SELECT voided_by, void_reason FROM journal_entries WHERE id = $1", [id])).rows[0];
    expect(voided).toEqual({ voided_by: actor.userId, void_reason: "Paid by the landlord's credit" });
    // Posting and voiding are both in the audit history.
    const audit = await owner().query("SELECT count(*)::int AS n FROM audit_log WHERE business_id = $1 AND table_name = 'journal_entries'", [biz.businessId]);
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(3);
  });

  it("lists every account a line can be posted to, in balance sheet order", async () => {
    const { biz, actor, bank } = await seeded();
    const list = await ledger().tx(actor, (db) => postableAccounts(db, biz.businessId));
    expect(list[0]).toEqual({ key: `a:${bank}`, name: "Operating (fake) (ends 4321)", kind: "asset" });
    const kinds = list.map((a) => a.kind);
    expect(kinds.indexOf("asset")).toBeLessThan(kinds.indexOf("liability"));
    expect(kinds.lastIndexOf("equity")).toBeLessThan(kinds.indexOf("income"));
    expect(list.find((a) => a.key === "s:opening")).toMatchObject({ name: "Opening balances", kind: "equity" });
    expect(list.some((a) => a.name === "Massage services" && a.kind === "income")).toBe(true);
  });

  it("refuses an entry that doesn't balance, in the app and in the database", async () => {
    const { biz, actor, cat, bank } = await seeded();
    const rent = await cat("exp_rent");
    const post = (lines: { account: string; debitMinor: number; creditMinor: number }[], memo = "Test") =>
      ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, { entryOn: "2026-11-15", memo, lines }));
    await expect(post([{ account: `c:${rent}`, debitMinor: 100, creditMinor: 0 }, { account: `a:${bank}`, debitMinor: 0, creditMinor: 90 }])).rejects.toThrow(/don't add up/);
    await expect(post([{ account: `c:${rent}`, debitMinor: 100, creditMinor: 0 }])).rejects.toThrow(/at least two lines/);
    await expect(post([{ account: `c:${rent}`, debitMinor: 100, creditMinor: 100 }, { account: `a:${bank}`, debitMinor: 0, creditMinor: 0 }])).rejects.toThrow(/one side/);
    await expect(post([{ account: "s:gift_cards", debitMinor: 100, creditMinor: 0 }, { account: `a:${bank}`, debitMinor: 0, creditMinor: 100 }])).rejects.toThrow(/Choose an account/);
    await expect(post([{ account: `c:${rent}`, debitMinor: 100, creditMinor: 0 }, { account: `a:${bank}`, debitMinor: 0, creditMinor: 100 }], "  ")).rejects.toThrow(/what the entry is for/);
    // Another business's account can't be named.
    const other = await newBusiness("Other Studio (fake)");
    const theirs = (await owner().query("SELECT id FROM categories WHERE business_id = $1 LIMIT 1", [other.businessId])).rows[0].id;
    await expect(post([{ account: `c:${theirs}`, debitMinor: 100, creditMinor: 0 }, { account: `a:${bank}`, debitMinor: 0, creditMinor: 100 }])).rejects.toThrow(/isn't in this business/);

    // Straight to the tables, past the app's checks: the database still refuses at commit.
    const raw = (lines: [number, number][]) => ledger().tx(actor, async (db) => {
      const id = (await db.query("INSERT INTO journal_entries (business_id, entry_on, memo) VALUES ($1, '2026-11-15', 'Raw') RETURNING id", [biz.businessId])).rows[0].id;
      for (const [i, [debit, credit]] of lines.entries())
        await db.query("INSERT INTO journal_lines (business_id, entry_id, position, category_id, debit_minor, credit_minor) VALUES ($1, $2, $3, $4, $5, $6)", [biz.businessId, id, i, rent, debit, credit]);
      return id as string;
    });
    await expect(raw([[100, 0], [0, 99]])).rejects.toThrow(/doesn't balance/);
    await expect(raw([])).rejects.toThrow(/at least two lines/);
    await expect(raw([[100, 100]])).rejects.toThrow();
    const good = await raw([[100, 0], [0, 100]]);
    // A line can't be slipped into an entry made earlier, and an entry's facts can't be edited.
    await expect(ledger().tx(actor, (db) => db.query(
      "INSERT INTO journal_lines (business_id, entry_id, position, category_id, debit_minor, credit_minor) VALUES ($1, $2, 5, $3, 50, 0), ($1, $2, 6, $3, 0, 50)", [biz.businessId, good, rent],
    ))).rejects.toThrow(/written with their entry/);
    await expect(ledger().tx(actor, (db) => db.query("UPDATE journal_entries SET memo = 'Changed' WHERE id = $1", [good]))).rejects.toThrow(/permission denied/);
    await expect(ledger().tx(actor, (db) => db.query("UPDATE journal_lines SET debit_minor = 1 WHERE entry_id = $1", [good]))).rejects.toThrow(/permission denied/);
    await expect(ledger().tx(actor, (db) => db.query("DELETE FROM journal_lines WHERE entry_id = $1", [good]))).rejects.toThrow(/permission denied/);
    expect((await owner().query("SELECT count(*)::int AS n FROM journal_entries WHERE business_id = $1", [biz.businessId])).rows[0].n).toBe(1);
  });

  it("lets an accountant read the journal and nobody but an owner or bookkeeper post to it", async () => {
    const { biz, actor, cat, bank } = await seeded();
    const rent = await cat("exp_rent");
    const entry = { entryOn: "2026-11-15", memo: "Adjustment", lines: [{ account: `c:${rent}`, debitMinor: 700, creditMinor: 0 }, { account: `a:${bank}`, debitMinor: 0, creditMinor: 700 }] };
    const id = await ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, entry));
    const member = async (role: string) => {
      const userId = randomUUID();
      await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [userId, `${role}-${userId}@example.test`]);
      await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [biz.businessId, userId, role]);
      return { userId, businessId: biz.businessId };
    };
    const [accountant, bookkeeper, staff] = [await member("accountant"), await member("bookkeeper"), await member("staff")];
    const count = (a: { userId: string; businessId: string }) => ledger().tx(a, async (db) => (await db.query("SELECT count(*)::int AS n FROM journal_lines")).rows[0].n as number);

    expect(await count(accountant)).toBe(2);
    await expect(ledger().tx(accountant, (db) => postJournalEntry(db, biz.businessId, entry))).rejects.toThrow(/row-level security/);
    await expect(ledger().tx(accountant, (db) => voidJournalEntry(db, biz.businessId, id, "no"))).rejects.toThrow(JournalError);
    expect(await count(staff)).toBe(0);
    await expect(ledger().tx(staff, (db) => postJournalEntry(db, biz.businessId, entry))).rejects.toThrow(/row-level security/);
    await ledger().tx(bookkeeper, (db) => postJournalEntry(db, biz.businessId, entry));
    expect(await count(bookkeeper)).toBe(4);

    // Someone from another business sees none of it, and can't post into this one.
    const other = await newBusiness("Other Studio (fake)");
    expect(await count(actorOf(other))).toBe(0);
    await expect(ledger().tx(actorOf(other), (db) => postJournalEntry(db, biz.businessId, entry))).rejects.toThrow(/row-level security/);
    const theirs = await ledger().tx(actorOf(other), (db) => journal(db, biz.businessId, nov).catch(() => null));
    expect(theirs).toBeNull();
  });

  it("keeps a locked period closed to new and voided entries", async () => {
    const { biz, actor, cat, bank } = await seeded();
    const rent = await cat("exp_rent");
    const entry = (entryOn: string) => ({ entryOn, memo: "Adjustment", lines: [{ account: `c:${rent}`, debitMinor: 700, creditMinor: 0 }, { account: `a:${bank}`, debitMinor: 0, creditMinor: 700 }] });
    const id = await ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, entry("2026-11-15")));
    await ledger().tx(actor, (db) => setLock(db, biz.businessId, "2026-11-30"));
    await expect(ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, entry("2026-11-20")))).rejects.toThrow(BooksLockedError);
    await expect(ledger().tx(actor, (db) => voidJournalEntry(db, biz.businessId, id, "late"))).rejects.toThrow(BooksLockedError);
    await ledger().tx(actor, (db) => postJournalEntry(db, biz.businessId, entry("2026-12-01")));
  });
});
