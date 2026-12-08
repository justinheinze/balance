import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { manualAdapter } from "@/adapters/manual";
import { Ledger, manualConnection } from "@/core/ledger";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import {
  ageBucket, daysLate, InvoiceError, invoiceDetail, invoiceStatus, issueInvoice, lineAmount, linkPayment, listInvoices, moneyOwed, owedAt,
  parseQuantity, paymentCandidates, recordInvoicePaymentWith, saveDraft, saveInvoiceSettings, loadInvoiceSettings, splitPayment, taxOn, totals,
  unlinkPayment, voidInvoice, writeOff, sendsInvoices, formatQuantity,
} from "./invoices";
import { dueMinor, invoiceEmail, invoicePdf, toView } from "./invoice-doc";
import { INVOICE_PAYMENTS, pnlReport, WRITTEN_OFF } from "./reports/pnl";

describe("invoice arithmetic", () => {
  it("prices a line by quantity to the nearest cent", () => {
    expect(lineAmount(1000, 12500)).toBe(12500);
    expect(lineAmount(1500, 8000)).toBe(12000);
    expect(lineAmount(333, 1000)).toBe(333);
    expect(lineAmount(1005, 1)).toBe(1); // 1.005 cents rounds to 1
    expect(lineAmount(1500, 1)).toBe(2); // half a cent rounds up
  });
  it("taxes only the taxable lines, at thousandths of a percent", () => {
    expect(taxOn(10000, 8250)).toBe(825);
    expect(taxOn(999, 8375)).toBe(84);
    const t = totals([{ quantityMilli: 1000, unitMinor: 50000, taxable: false }, { quantityMilli: 2000, unitMinor: 2500, taxable: true }], 8250);
    expect(t).toEqual({ amounts: [50000, 5000], subtotalMinor: 55000, taxMinor: 413, totalMinor: 55413 });
    expect(totals([{ quantityMilli: 1000, unitMinor: 100, taxable: true }], null).taxMinor).toBe(0);
  });
  it("reads quantities people type", () => {
    expect([parseQuantity("1"), parseQuantity("2.5"), parseQuantity(" 0.125 "), parseQuantity("0"), parseQuantity("-1"), parseQuantity("1.2345")])
      .toEqual([1000, 2500, 125, null, null, null]);
    expect([formatQuantity(1000), formatQuantity(2500), formatQuantity(125)]).toEqual(["1", "2.5", "0.125"]);
  });
  it("splits a payment by what each line still needs, and the rest exactly", () => {
    const parts = [{ key: "a", amountMinor: 50000 }, { key: "b", amountMinor: 5000 }, { key: "tax", amountMinor: 413 }];
    const first = splitPayment(parts, {}, 20000);
    expect(Object.values(first).reduce((s, v) => s + v, 0)).toBe(20000);
    expect(first).toEqual({ a: 18046, b: 1805, tax: 149 });
    const rest = splitPayment(parts, first, 55413 - 20000);
    expect(rest).toEqual({ a: 50000 - 18046, b: 5000 - 1805, tax: 413 - 149 });
    expect(() => splitPayment(parts, first, 55413)).toThrow(InvoiceError);
    expect(() => splitPayment(parts, {}, 0)).toThrow(InvoiceError);
  });
  it("names the state and age of an invoice", () => {
    const base = { issued: true, voided: false, writtenOff: false, totalMinor: 1000, paidMinor: 0, dueOn: "2026-12-10" };
    expect(invoiceStatus({ ...base, issued: false }, "2026-12-08")).toBe("draft");
    expect(invoiceStatus(base, "2026-12-08")).toBe("open");
    expect(invoiceStatus({ ...base, paidMinor: 400 }, "2026-12-08")).toBe("partly_paid");
    expect(invoiceStatus(base, "2026-12-11")).toBe("late");
    expect(invoiceStatus({ ...base, paidMinor: 1000 }, "2026-12-11")).toBe("paid");
    expect(invoiceStatus({ ...base, writtenOff: true }, "2026-12-11")).toBe("written_off");
    expect(invoiceStatus({ ...base, voided: true }, "2026-12-11")).toBe("void");
    expect([daysLate("2026-12-10", "2026-12-08"), daysLate("2026-12-10", "2026-12-10"), daysLate("2026-11-01", "2026-12-10")]).toEqual([0, 0, 39]);
    expect([ageBucket(0), ageBucket(1), ageBucket(30), ageBucket(31), ageBucket(90), ageBucket(91)]).toEqual(["current", "1_30", "1_30", "31_60", "61_90", "over_90"]);
  });
  it("offers Invoices where onboarding said so, or where the business bills by default", () => {
    expect(sendsInvoices({ sends_invoices: true, business_type: "wellness" })).toBe(true);
    expect(sendsInvoices({ sends_invoices: false, business_type: "software" })).toBe(false);
    expect(sendsInvoices({ sends_invoices: false }, true)).toBe(true);
    expect(sendsInvoices({ sends_invoices: null, business_type: "software" })).toBe(true);
    expect(sendsInvoices({ sends_invoices: null, business_type: "creative" })).toBe(true);
    expect(sendsInvoices({ sends_invoices: null, business_type: "hair", also_does: ["creative"] })).toBe(true);
    expect(sendsInvoices({ sends_invoices: null, business_type: "hair", payment_channels: ["card_processor"] })).toBe(false);
    expect(sendsInvoices({ sends_invoices: null, business_type: "hair", payment_channels: ["transfer"] })).toBe(true);
  });
});

describe("what the client sees", () => {
  const v = toView({
    business: "Lens & Light (fake)", currency: "USD", number: "INV-0007", issuedOn: "2026-12-01", dueOn: "2026-12-15", client: "Pat Example",
    note: "Thanks for the shoot!", subtotalMinor: "55000", taxMinor: "413", totalMinor: "55413", taxName: "Sales tax", taxMilliPct: 8250,
    fromDetails: "12 Fake St\nAustin, TX", paymentInstructions: "Pay by bank transfer to pay@example.test", writtenOff: false, paidMinor: "20000",
    lines: [{ description: "Family session, 2 hours", quantityMilli: 1000, unitMinor: 50000, amountMinor: 50000, taxable: false },
      { description: "Prints", quantityMilli: 2000, unitMinor: 2500, amountMinor: 5000, taxable: true }],
  });
  it("reads the link's answer into numbers", () => {
    expect(v.totalMinor).toBe(55413);
    expect(dueMinor(v)).toBe(35413);
  });
  it("writes an email with the link and how to pay, and a reminder with what's left", () => {
    const e = invoiceEmail(v, "https://example.test/i/abc", { reminder: false, today: "2026-12-01" });
    expect(e.subject).toBe("Invoice INV-0007 from Lens & Light (fake): $554.13 due December 15, 2026");
    expect(e.text).toContain("https://example.test/i/abc");
    expect(e.text).toContain("Pay by bank transfer to pay@example.test");
    expect(e.html).toContain("Lens &amp; Light (fake)");
    const r = invoiceEmail(v, "https://example.test/i/abc", { reminder: true, today: "2026-12-20" });
    expect(r.subject).toBe("Reminder: invoice INV-0007 from Lens & Light (fake), $354.13 was due December 15, 2026");
  });
  it("draws a PDF", async () => {
    const bytes = await invoicePdf(v);
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
  });
});

describe.skipIf(!hasDb)("invoices in the books", () => {
  afterAll(closePools);
  const ledger = new Ledger(app());

  async function setup(basis: "cash" | "accrual") {
    const biz = await newBusiness("Lens & Light (fake)", "other");
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    await owner().query("UPDATE business_tax_settings SET accounting_basis = $2 WHERE business_id = $1", [biz.businessId, basis]);
    const conn = manualConnection(biz.businessId);
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, authenticatedUserId: actor.userId,
      body: { entryType: "party", entryId: randomUUID(), partyType: "client", party: { name: "Pat Example", email: "pat@example.test" } } }, conn);
    const res = await ledger.ingest(actor, manualAdapter, conn, inputs);
    const partyId = res.records.find((r) => r.type === "party")!.id;
    const service = (await owner().query("SELECT category_id FROM category_defaults WHERE business_id = $1 AND purpose = 'payment_line:service'", [biz.businessId])).rows[0].category_id;
    const rate = (await owner().query("INSERT INTO sales_tax_rates (business_id, name, rate_milli_pct) VALUES ($1, 'Sales tax', 8250) RETURNING id", [biz.businessId])).rows[0].id;
    const draft = {
      partyId, issuedOn: "2026-11-20", dueOn: "2026-12-04", salesTaxRateId: rate, note: "Thank you",
      lines: [
        { kind: "service" as const, description: "Family session", quantityMilli: 1000, unitMinor: 50000, categoryId: service, taxable: false },
        { kind: "product" as const, description: "Prints", quantityMilli: 2000, unitMinor: 2500, categoryId: null, taxable: true },
      ],
    };
    return { biz, actor, partyId, rate, draft };
  }
  const pay = (actor: { userId: string; businessId: string }, id: string, on: string, amountMinor: number, entryId = randomUUID()) =>
    recordInvoicePaymentWith(ledger, manualAdapter, actor, id, { entryId, on, amountMinor, tender: "transfer" }, "2026-12-08");

  it("drafts, issues with the next number, takes a deposit and the rest, and splits each payment across the lines", async () => {
    const { biz, actor, draft } = await setup("cash");
    const id = await ledger.tx(actor, (db) => saveDraft(db, biz.businessId, draft));
    // A draft changes freely and isn't numbered.
    await ledger.tx(actor, (db) => saveDraft(db, biz.businessId, { ...draft, note: "Thanks!" }, id));
    let d = (await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, id, "2026-12-08")))!;
    expect(d).toMatchObject({ number: null, status: "draft", subtotalMinor: 55000, taxMinor: 413, totalMinor: 55413, owedMinor: 0, note: "Thanks!" });
    expect(d.lines.map((l) => [l.amountMinor, l.taxable])).toEqual([[50000, false], [5000, true]]);
    await expect(pay(actor, id, "2026-11-21", 100)).rejects.toThrow("Only an issued invoice");

    await ledger.tx(actor, async (db) => saveInvoiceSettings(db, biz.businessId, { ...(await loadInvoiceSettings(db, biz.businessId)), numberPrefix: "LL-", nextNumber: 41, paymentInstructions: "Bank transfer" }));
    expect(await ledger.tx(actor, (db) => issueInvoice(db, biz.businessId, id))).toBe("LL-0041");
    expect((await ledger.tx(actor, (db) => loadInvoiceSettings(db, biz.businessId))).nextNumber).toBe(42);
    // Issued: fixed.
    await expect(ledger.tx(actor, (db) => saveDraft(db, biz.businessId, draft, id))).rejects.toThrow(InvoiceError);
    await expect(ledger.tx(actor, (db) => db.query("UPDATE invoice_lines SET description = 'x' WHERE invoice_id = $1", [id]))).rejects.toThrow(/already issued/);
    await expect(ledger.tx(actor, (db) => db.query("UPDATE invoices SET due_on = '2027-01-01' WHERE id = $1", [id]))).rejects.toThrow(/already issued/);

    const deposit = randomUUID();
    await pay(actor, id, "2026-11-21", 20000, deposit);
    await pay(actor, id, "2026-11-21", 20000, deposit); // a double-tapped Save is one payment
    d = (await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, id, "2026-12-08")))!;
    expect(d).toMatchObject({ status: "late", paidMinor: 20000, owedMinor: 35413, daysLate: 4 });
    expect(d.payments).toHaveLength(1);
    await expect(pay(actor, id, "2026-12-01", 35414)).rejects.toThrow(InvoiceError);
    await pay(actor, id, "2026-12-01", 35413);
    d = (await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, id, "2026-12-08")))!;
    expect(d).toMatchObject({ status: "paid", paidMinor: 55413, owedMinor: 0 });

    // The two payments' lines add back up to the invoice's lines, with the tax on a sales tax line.
    const lines = (await owner().query(
      `SELECT l.kind::text, sum(l.amount_minor)::int AS amt, bool_and(l.sales_tax_rate_id IS NOT NULL) AS rated
         FROM payment_lines l JOIN invoice_payments ip ON ip.payment_id = l.payment_id WHERE ip.invoice_id = $1 GROUP BY l.kind ORDER BY 1`, [id])).rows;
    expect(lines).toEqual([{ kind: "product", amt: 5000, rated: true }, { kind: "sales_tax", amt: 413, rated: true }, { kind: "service", amt: 50000, rated: false }]);

    // Cash basis: the payments are the income, when they came in.
    const nov = await ledger.tx(actor, (db) => pnlReport(db, biz.businessId, { from: "2026-11-01", to: "2026-12-01" }));
    expect(nov.totals.incomeMinor).toBe(Math.round(20000 * 55000 / 55413));
    expect(nov.notOnPnl.find((r) => r.name === INVOICE_PAYMENTS)).toBeUndefined();

    // A paid invoice can't be voided while its payments are linked.
    await expect(ledger.tx(actor, (db) => voidInvoice(db, biz.businessId, id, null))).rejects.toThrow(/has payments/);
  });

  it("on accrual counts the invoice when issued, holds its payments off, and lists a write-off", async () => {
    const { biz, actor, draft } = await setup("accrual");
    const id = await ledger.tx(actor, async (db) => { const i = await saveDraft(db, biz.businessId, draft); await issueInvoice(db, biz.businessId, i); return i; });
    await pay(actor, id, "2026-12-02", 20000);
    const nov = await ledger.tx(actor, (db) => pnlReport(db, biz.businessId, { from: "2026-11-01", to: "2026-12-01" }));
    expect(nov.totals.incomeMinor).toBe(55000); // the lines; the tax is held as owed to the state
    expect(nov.notes.join(" ")).toContain("count as income on the day they're issued");
    const dec = await ledger.tx(actor, (db) => pnlReport(db, biz.businessId, { from: "2026-12-01", to: "2027-01-01" }));
    expect(dec.totals.incomeMinor).toBe(0);
    expect(dec.notOnPnl.find((r) => r.name === INVOICE_PAYMENTS)?.amountMinor).toBe(20000);

    expect(await ledger.tx(actor, (db) => owedAt(db, biz.businessId, "2026-12-01"))).toBe(55413);
    expect(await ledger.tx(actor, (db) => owedAt(db, biz.businessId, "2026-12-03"))).toBe(35413);

    await ledger.tx(actor, (db) => writeOff(db, biz.businessId, id, "2026-12-06", "Client moved away", "2026-12-08"));
    const after = await ledger.tx(actor, (db) => pnlReport(db, biz.businessId, { from: "2026-12-01", to: "2027-01-01" }));
    expect(after.expenses.find((r) => r.name === WRITTEN_OFF)?.amountMinor).toBe(35413);
    const d = (await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, id, "2026-12-08")))!;
    expect(d).toMatchObject({ status: "written_off", owedMinor: 0 });
    expect(await ledger.tx(actor, (db) => owedAt(db, biz.businessId, "2026-12-07"))).toBe(0);
    // Nothing more can be paid on it; undoing the write-off opens it again.
    await expect(pay(actor, id, "2026-12-07", 100)).rejects.toThrow(InvoiceError);
    await ledger.tx(actor, (db) => writeOff(db, biz.businessId, id, null, null, "2026-12-08"));
    expect((await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, id, "2026-12-08")))!.owedMinor).toBe(35413);
  });

  it("links a payment from elsewhere, adds up what's owed by age and client, and keeps the client's link to issued invoices", async () => {
    const { biz, actor, partyId, draft } = await setup("cash");
    const a = await ledger.tx(actor, async (db) => { const i = await saveDraft(db, biz.businessId, draft); await issueInvoice(db, biz.businessId, i); return i; });
    const b = await ledger.tx(actor, async (db) => {
      const i = await saveDraft(db, biz.businessId, { ...draft, issuedOn: "2026-12-05", dueOn: "2026-12-19", salesTaxRateId: null, lines: [draft.lines[0]!] });
      await issueInvoice(db, biz.businessId, i); return i;
    });
    const drafted = await ledger.tx(actor, (db) => saveDraft(db, biz.businessId, draft));

    // A transfer typed in as an ordinary payment, then matched to invoice b.
    const conn = manualConnection(biz.businessId);
    const typed = async (amountMinor: number) => {
      const inputs = await manualAdapter.handleWebhook!({ headers: {}, authenticatedUserId: actor.userId, body: {
        entryType: "payment", entryId: randomUUID(), occurredAt: "2026-12-06T15:00:00-06:00", clientRef: `db:${partyId}`,
        lines: [{ kind: "service", amountMinor }], tenders: [{ tender: "transfer", amountMinor }] } }, conn);
      return (await ledger.ingest(actor, manualAdapter, conn, inputs)).records.find((r) => r.type === "payment")!.id;
    };
    const big = await typed(60000);
    const right = await typed(50000);
    const c = await ledger.tx(actor, (db) => paymentCandidates(db, biz.businessId, b, "2026-12-08"));
    expect(c.map((x) => x.id)).toEqual([right]);
    await expect(ledger.tx(actor, (db) => linkPayment(db, biz.businessId, b, big, null))).rejects.toThrow(InvoiceError);
    await ledger.tx(actor, (db) => linkPayment(db, biz.businessId, b, right, null));
    await expect(ledger.tx(actor, (db) => linkPayment(db, biz.businessId, a, right, null))).rejects.toThrow(/another invoice/);
    expect((await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, b, "2026-12-08")))!.status).toBe("paid");

    const owed = await ledger.tx(actor, (db) => moneyOwed(db, biz.businessId, "2026-12-08"));
    expect(owed).toMatchObject({ totalMinor: 55413, lateMinor: 55413, count: 1, lateCount: 1 });
    expect(owed.buckets.find((x) => x.key === "1_30")).toMatchObject({ minor: 55413, count: 1 });
    expect(owed.byClient).toEqual([{ partyId, client: "Pat Example", owedMinor: 55413, lateMinor: 55413, count: 1, oldestDaysLate: 4 }]);
    const lists = await ledger.tx(actor, async (db) => ({
      owed: await listInvoices(db, biz.businessId, "owed", "2026-12-08"),
      drafts: await listInvoices(db, biz.businessId, "draft", "2026-12-08"),
      paid: await listInvoices(db, biz.businessId, "paid", "2026-12-08"),
    }));
    expect([lists.owed.map((i) => i.id), lists.drafts.map((i) => i.id), lists.paid.map((i) => i.id)]).toEqual([[a], [drafted], [b]]);

    // Unlinking opens it again.
    const link = (await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, b, "2026-12-08")))!.payments[0]!.linkId;
    await ledger.tx(actor, (db) => unlinkPayment(db, biz.businessId, link));
    expect((await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, b, "2026-12-08")))!.owedMinor).toBe(50000);

    // The client's link: issued invoices only, with no sign-in.
    const keys = (await owner().query("SELECT id, link_key FROM invoices WHERE business_id = $1", [biz.businessId])).rows;
    const key = (x: string) => keys.find((k) => k.id === x)!.link_key;
    const pool = app();
    const view = (await pool.query("SELECT app.invoice_by_link($1) AS v", [key(a)])).rows[0].v;
    expect(toView(view)).toMatchObject({ business: "Lens & Light (fake)", client: "Pat Example", totalMinor: 55413, paidMinor: 0, number: "INV-0001" });
    expect((await pool.query("SELECT app.invoice_by_link($1) AS v", [key(drafted)])).rows[0].v).toBeNull();
    await pool.query("SELECT app.invoice_link_viewed($1)", [key(a)]);
    expect((await ledger.tx(actor, (db) => invoiceDetail(db, biz.businessId, a, "2026-12-08")))!.viewedAt).not.toBeNull();
    // Without a member, the tables themselves show nothing.
    expect((await pool.query("SELECT count(*)::int AS n FROM invoices")).rows[0].n).toBe(0);

    // Voiding hides it from the link.
    await ledger.tx(actor, (db) => voidInvoice(db, biz.businessId, a, "Sent to the wrong client"));
    expect((await pool.query("SELECT app.invoice_by_link($1) AS v", [key(a)])).rows[0].v).toBeNull();
  });

  it("can't issue or write off inside locked books", async () => {
    const { biz, actor, draft } = await setup("accrual");
    const id = await ledger.tx(actor, (db) => saveDraft(db, biz.businessId, draft));
    await owner().query("UPDATE businesses SET locked_through = '2026-11-30' WHERE id = $1", [biz.businessId]);
    await expect(ledger.tx(actor, (db) => issueInvoice(db, biz.businessId, id))).rejects.toThrow(/locked/);
    await ledger.tx(actor, (db) => saveDraft(db, biz.businessId, { ...draft, issuedOn: "2026-12-01", dueOn: "2026-12-15" }, id));
    await ledger.tx(actor, (db) => issueInvoice(db, biz.businessId, id));
    await expect(ledger.tx(actor, (db) => writeOff(db, biz.businessId, id, "2026-11-30", null, "2026-12-08"))).rejects.toThrow(/locked|before the invoice/);
  });
});
