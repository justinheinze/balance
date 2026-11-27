import { afterAll, describe, expect, it } from "vitest";
import { manualAdapter } from "@/adapters/manual";
import entries from "@/adapters/manual/fixtures/entries.json";
import { addCategory, confirmTaxLine, listCategories, setArchived, updateCategory } from "./categories";
import { setCategory, voidRecord } from "./corrections";
import { exportCsv } from "./export";
import { Ledger, manualConnection } from "./ledger";
import { listPayments, paymentDetail } from "./payments";
import { monthlyPnl } from "./reports/pnl";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";

describe.skipIf(!hasDb)("categories, corrections, refunds and export", () => {
  afterAll(closePools);

  async function seeded() {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const conn = manualConnection(biz.businessId);
    const submit = async (body: unknown) =>
      ledger.ingest(actor, manualAdapter, conn, await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn));
    for (const body of entries) expect((await submit(body)).failed).toEqual([]);
    const pnl = () => ledger.tx(actor, (db) => monthlyPnl(db, biz.businessId, "2026-11"));
    const cats = () => ledger.tx(actor, (db) => listCategories(db, biz.businessId, true));
    return { biz, actor, ledger, submit, pnl, cats, b: biz.businessId, u: biz.ownerUserId };
  }

  it("editing a tax line clears its placeholder mark; confirming does too without changing it", async () => {
    const { ledger, actor, cats, b } = await seeded();
    const [massage, wellness] = await cats();
    expect(massage).toMatchObject({ name: "Massage services", taxLineCode: "sched_c:1", taxLineIsPlaceholder: true });
    await ledger.tx(actor, (db) => updateCategory(db, b, massage!.id, { name: "Massage and bodywork", taxLineCode: "1a", taxLineLabel: "Gross receipts or sales" }));
    await ledger.tx(actor, (db) => confirmTaxLine(db, b, wellness!.id));
    const after = await cats();
    expect(after[0]).toMatchObject({ name: "Massage and bodywork", taxLineCode: "1a", taxLineIsPlaceholder: false });
    expect(after[1]).toMatchObject({ taxLineCode: wellness!.taxLineCode, taxLineIsPlaceholder: false });
    // Renaming alone leaves the placeholder mark in place.
    await ledger.tx(actor, (db) => updateCategory(db, b, after[2]!.id, { name: "Retail", taxLineCode: after[2]!.taxLineCode, taxLineLabel: after[2]!.taxLineLabel }));
    expect((await cats())[2]).toMatchObject({ name: "Retail", taxLineIsPlaceholder: true });
  });

  it("adds, archives and restores a category; duplicate names and default categories are refused", async () => {
    const { ledger, actor, cats, b } = await seeded();
    const id = await ledger.tx(actor, (db) => addCategory(db, b, { name: "Laundry service", type: "expense", taxLineCode: "27a", taxLineLabel: "Other expenses" }));
    await expect(ledger.tx(actor, (db) => addCategory(db, b, { name: "Laundry service", type: "expense" }))).rejects.toThrow(/already a category/);
    await ledger.tx(actor, (db) => setArchived(db, b, id, true));
    expect((await ledger.tx(actor, (db) => listCategories(db, b))).some((c) => c.id === id)).toBe(false);
    await ledger.tx(actor, (db) => setArchived(db, b, id, false));
    expect((await cats()).find((c) => c.id === id)).toMatchObject({ archived: false, onPnl: true, taxLineIsPlaceholder: true });
    const tips = (await cats()).find((c) => c.name === "Tips owed to practitioners")!;
    await expect(ledger.tx(actor, (db) => setArchived(db, b, tips.id, true))).rejects.toThrow(/by default/);
  });

  it("an expense saved without a category can be categorized later, and the report follows", async () => {
    const { ledger, actor, pnl, cats, b, u } = await seeded();
    expect((await pnl()).expenses.map((r) => r.name)).toEqual(["Uncategorized"]);
    const phone = (await cats()).find((c) => c.name === "Phone and internet")!;
    const line = (await owner().query("SELECT l.id FROM expense_lines l WHERE l.business_id = $1 AND l.amount_minor = 8000", [b])).rows[0].id;
    await ledger.tx(actor, (db) => setCategory(db, b, u, "expense_lines", line, phone.id));
    expect((await pnl()).expenses).toEqual([
      { categoryId: phone.id, name: "Phone and internet", amountMinor: 4800, fullAmountMinor: 8000 },
      { categoryId: null, name: "Uncategorized", amountMinor: 8400, fullAmountMinor: 8400 },
    ]);
    // Changing it again supersedes the first correction instead of stacking up.
    const supplies = (await cats()).find((c) => c.type === "expense" && c.id !== phone.id)!;
    await ledger.tx(actor, (db) => setCategory(db, b, u, "expense_lines", line, supplies.id));
    const rows = (await owner().query("SELECT superseded_at IS NULL AS active FROM overrides WHERE record_id = $1 ORDER BY created_at", [line])).rows;
    expect(rows.map((r) => r.active)).toEqual([false, true]);
    await expect(ledger.tx(actor, (db) => setCategory(db, b, u, "expense_lines", line, crypto.randomUUID()))).rejects.toThrow(/from the list/);
  });

  it("a refund from the payment screen reverses the chosen lines and can't exceed them", async () => {
    const { ledger, actor, submit, pnl, b } = await seeded();
    const payments = await ledger.tx(actor, (db) => listPayments(db, b, "2026-11"));
    const target = payments.find((p) => p.refundedMinor === 0)!;
    const before = (await ledger.tx(actor, (db) => paymentDetail(db, b, target.id)))!;
    const service = before.lines.find((l) => l.kind === "service")!;
    const income = (await pnl()).totals.incomeMinor;
    const refund = (amountMinor: number) => submit({
      entryType: "refund", entryId: crypto.randomUUID(), paymentRef: `db:${target.id}`, occurredAt: "2026-11-20T10:00:00-06:00",
      tender: before.tenders[0]!.tender, lines: [{ paymentLineKey: service.key, amountMinor }],
    });
    expect((await refund(2500)).failed).toEqual([]);
    const after = (await ledger.tx(actor, (db) => paymentDetail(db, b, target.id)))!;
    expect(after.refundedMinor).toBe(2500);
    expect(after.lines.find((l) => l.id === service.id)!.refundedMinor).toBe(2500);
    expect(after.refunds).toMatchObject([{ date: "2026-11-20", amountMinor: 2500 }]);
    expect((await pnl()).totals.incomeMinor).toBe(income - 2500);
    expect((await refund(service.amountMinor)).failed).toHaveLength(1);
  });

  it("voiding takes an entry out of the reports and the lists, keeps it on record, and needs a reason", async () => {
    const { ledger, actor, pnl, b, u } = await seeded();
    const before = await pnl();
    const expense = (await owner().query("SELECT id FROM expenses WHERE business_id = $1 AND amount_minor = 8400", [b])).rows[0].id;
    await expect(ledger.tx(actor, (db) => voidRecord(db, b, u, "expenses", expense, " "))).rejects.toThrow(/why/);
    await ledger.tx(actor, (db) => voidRecord(db, b, u, "expenses", expense, "Entered twice"));
    expect((await pnl()).totals.expensesMinor).toBe(before.totals.expensesMinor - 8400);
    await expect(ledger.tx(actor, (db) => voidRecord(db, b, u, "expenses", expense, "Again"))).rejects.toThrow(/already voided/);

    const payments = await ledger.tx(actor, (db) => listPayments(db, b, "2026-11"));
    await ledger.tx(actor, (db) => voidRecord(db, b, u, "payments", payments[0]!.id, "Wrong client"));
    expect(await ledger.tx(actor, (db) => listPayments(db, b, "2026-11"))).toHaveLength(payments.length - 1);
    expect((await ledger.tx(actor, (db) => paymentDetail(db, b, payments[0]!.id)))!.voided).toEqual({ reason: "Wrong client" });
    const audit = await owner().query("SELECT 1 FROM audit_log WHERE business_id = $1 AND table_name = 'payments' AND action = 'update' AND after->>'void_reason' = 'Wrong client'", [b]);
    expect(audit.rowCount).toBe(1);
  });

  it("exports every kind of record as CSV, voided rows included, amounts as decimals", async () => {
    const { ledger, actor, b, u } = await seeded();
    const expense = (await owner().query("SELECT id FROM expenses WHERE business_id = $1 AND amount_minor = 8400", [b])).rows[0].id;
    await ledger.tx(actor, (db) => voidRecord(db, b, u, "expenses", expense, "=cmd, \"twice\""));
    const csv = (name: Parameters<typeof exportCsv>[2]) => ledger.tx(actor, (db) => exportCsv(db, b, name));
    const payments = (await csv("payments")).split("\r\n");
    expect(payments[0]).toBe("payment_id,date,time,client,line,category,practitioner,line_amount,payment_total_amount,paid_by,status,currency,source,voided,void_reason");
    expect(payments.some((l) => /,service,Massage services,.*,110\.00,/.test(l))).toBe(true);
    expect(payments.some((l) => /,discount,Discounts given,.*,-10\.00,/.test(l))).toBe(true);
    const expenses = await csv("expenses");
    expect(expenses).toContain(",80.00,60.00,80.00,");
    expect(expenses).toContain(`,yes,"'=cmd, ""twice"""`);
    expect((await csv("refunds")).split("\r\n").length).toBeGreaterThan(2);
    expect((await csv("categories")).split("\r\n")[1]).toBe("Massage services,income,yes,sched_c:1,Schedule C line 1: Gross receipts,no,no");
    for (const name of ["fees", "deposits", "bank_lines", "people"] as const) expect((await csv(name)).split("\r\n")[0]).toContain(",");
  });

  it("front-desk staff get nothing from the export", async () => {
    const { ledger, b } = await seeded();
    const staff = crypto.randomUUID();
    await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [staff, `staff-${staff}@example.test`]);
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'staff')", [b, staff]);
    const csv = await ledger.tx({ userId: staff, businessId: b }, (db) => exportCsv(db, b, "expenses"));
    expect(csv.trim().split("\r\n")).toHaveLength(1);
  });
});
