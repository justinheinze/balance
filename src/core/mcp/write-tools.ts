// Tools that record in the books, for grants with the write scope. Writes land
// directly, like a person entering them, through the same entry adapter and
// pipeline as the app's own forms. Each one is listed in assistant_changes
// with what undoing it needs, and returns a change id the assistant can pass
// to undo_change. Invoices are in invoice-tools.ts and receipts in
// receipt-tools.ts. There are no tools for tax settings, category mappings,
// members or connections.

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DateTime } from "luxon";
import { AdapterInputError } from "../adapter";
import { listChanges, recordChange, undoChange } from "../assistant-changes";
import { BankActionError, entryIdFor, expenseFromBankLine } from "../bank-actions";
import { CorrectionError, setCategory, type LineTable } from "../corrections";
import { minorDigits, parseAmount } from "../money";
import { paymentDetail } from "../payments";
import { clientCode } from "../redact";
import { normalizeText } from "../rules";
import { can } from "../roles";
import { tool, ToolError, type Tool } from "./server";
import { db, out, redactContext, type McpCtx } from "./tools";

const writes = (c: McpCtx) => c.scope === "read write" && can(c.role, "recordExpense");

const AMOUNT = z.string().regex(/^\d{1,7}(\.\d{1,2})?$/).describe('A positive amount such as "84.20", in the business currency.');
const REQUEST_ID = z.guid().optional().describe("Optional. Send the same id when retrying, so the entry is saved once.");

async function currency(c: McpCtx): Promise<string> {
  return (await db(c).query("SELECT currency FROM businesses WHERE id = $1", [c.businessId])).rows[0].currency;
}

async function checkCategory(c: McpCtx, id: string, type: "income" | "expense") {
  const r = (await db(c).query("SELECT name, type FROM categories WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [id, c.businessId])).rows[0];
  if (!r) throw new ToolError("No such category. Use list_categories for the ids.");
  if (r.type !== type) throw new ToolError(`That is an ${r.type} category; pick an ${type} one.`);
  return r.name as string;
}

async function ingest(c: McpCtx, body: Record<string, unknown>, type: "expense" | "payment"): Promise<string> {
  const events = await c.entry.adapter.handleWebhook!({ headers: {}, body, authenticatedUserId: c.userId }, c.entry.connection);
  const res = await c.ledger.ingestIn(db(c) as never, { userId: c.userId, businessId: c.businessId }, c.entry.adapter, c.entry.connection, events);
  if (res.failed.length) throw new ToolError(res.failed[0]!.error);
  const rec = res.records.find((r) => r.type === type);
  if (rec) return rec.id;
  // The same request_id again (a retry): hand back the entry it made the first time.
  const { rows } = await db(c).query(
    `SELECT id FROM ${type === "expense" ? "expenses" : "payments"}
      WHERE business_id = $1 AND source = $2 AND external_id = $3 AND voided_at IS NULL`,
    [c.businessId, c.entry.adapter.key, body.entryId],
  );
  if (rows[0]) return rows[0].id;
  throw new ToolError("This entry was already saved with that request_id.");
}

const run = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof CorrectionError || e instanceof BankActionError) throw new ToolError(e.message);
    if (e instanceof AdapterInputError) throw new ToolError(`two pans couldn't save that: ${e.message}`);
    throw e;
  }
};

export const READ_ENTRY_TOOL: Tool<McpCtx> = tool({
  name: "get_entry",
  title: "One payment or expense",
  description: "One payment or expense with its lines, their ids and categories. Use the line ids with set_category.",
  input: z.object({ type: z.enum(["payment", "expense"]), id: z.guid() }),
  available: (c) => can(c.role, "viewReports"),
  run: async (c, a) => {
    if (a.type === "payment") {
      const p = await paymentDetail(db(c), c.businessId, a.id);
      if (!p) throw new ToolError("No payment with that id.");
      const party = (await db(c).query("SELECT party_id FROM payments WHERE id = $1", [a.id])).rows[0]?.party_id as string | null;
      return out(c, { ...p, client: party ? clientCode(party) : null, lines: p.lines.map((l) => ({ ...l, lineType: "payment_line" })) }, p.currency);
    }
    const e = (await db(c).query(
      `SELECT e.id, to_char(e.incurred_on, 'YYYY-MM-DD') AS date, e.amount_minor::bigint AS amount, e.currency, e.memo, e.voided_at,
              v.display_name AS vendor, EXISTS (SELECT 1 FROM receipts r WHERE r.expense_id = e.id AND r.voided_at IS NULL) AS has_receipt
         FROM expenses e LEFT JOIN parties v ON v.id = e.vendor_party_id WHERE e.id = $1 AND e.business_id = $2`,
      [a.id, c.businessId],
    )).rows[0];
    if (!e) throw new ToolError("No expense with that id.");
    const lines = (await db(c).query(
      `SELECT l.id, l.amount_minor::bigint AS amount, l.business_use_bps, c.id AS category_id, c.name AS category
         FROM expense_lines l
         LEFT JOIN categories c ON c.id = coalesce((app.override_value('expense_lines', l.id, 'category_id') #>> '{}')::uuid, l.category_id)
        WHERE l.expense_id = $1 AND l.voided_at IS NULL ORDER BY l.line_key`,
      [a.id],
    )).rows;
    return out(c, {
      id: e.id, date: e.date, vendor: e.vendor, memo: e.memo, amountMinor: Number(e.amount), voided: e.voided_at !== null, hasReceipt: e.has_receipt,
      lines: lines.map((l) => ({ lineType: "expense_line", id: l.id, amountMinor: Number(l.amount), businessUsePercent: l.business_use_bps / 100, categoryId: l.category_id, category: l.category })),
    }, e.currency);
  },
});

export const WRITE_TOOLS: Tool<McpCtx>[] = [
  tool({
    name: "record_expense",
    title: "Record an expense",
    description: "Records an expense the person describes, like the Add expense form. Confirm the details with the person first. Returns a change_id for undo_change.",
    input: z.object({
      date: z.iso.date().describe("When it was spent, YYYY-MM-DD."),
      vendor: z.string().trim().min(1).max(120),
      amount: AMOUNT,
      category_id: z.guid().describe("An expense category id from list_categories."),
      memo: z.string().trim().max(140).optional(),
      business_use_percent: z.number().int().min(0).max(100).optional().describe("Leave out for 100."),
      request_id: REQUEST_ID,
    }),
    write: true,
    available: writes,
    run: (c, a) => run(async () => {
      const cur = await currency(c);
      const category = await checkCategory(c, a.category_id, "expense");
      const vendors = (await db(c).query("SELECT id, display_name FROM parties WHERE business_id = $1 AND type = 'vendor' AND voided_at IS NULL", [c.businessId])).rows;
      const vendorId = vendors.find((v) => normalizeText(v.display_name) === normalizeText(a.vendor))?.id as string | undefined;
      const amountMinor = parseAmount(a.amount, cur);
      const expenseId = await ingest(c, {
        entryType: "expense",
        entryId: a.request_id ? entryIdFor(`mcp:${c.grantId}:${a.request_id}`) : randomUUID(),
        incurredOn: a.date,
        ...(vendorId ? { vendorRef: `db:${vendorId}` } : { vendor: { name: a.vendor } }),
        ...(a.memo ? { memo: a.memo } : {}),
        lines: [{ amountMinor, categoryId: a.category_id, businessUseBps: (a.business_use_percent ?? 100) * 100 }],
      }, "expense");
      const changeId = await recordChange(db(c), { userId: c.userId, businessId: c.businessId }, {
        grantId: c.grantId, tool: "record_expense", targetTable: "expenses", targetId: expenseId, once: true,
        summary: `Recorded a ${a.amount} expense at ${a.vendor} on ${a.date} (${category})`,
      });
      return out(c, { change_id: changeId, expense_id: expenseId, amountMinor, category });
    }),
  }),

  tool({
    name: "record_payment",
    title: "Record a payment",
    description: "Records a payment a client made, like the front desk form, for services, products and tips. Confirm with the person first. Returns a change_id for undo_change.",
    input: z.object({
      when: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/).describe("YYYY-MM-DD or YYYY-MM-DDTHH:MM, in the business's time zone."),
      client: z.string().regex(/^Client [0-9A-F]{4}$/).optional().describe("A client code from find_client."),
      new_client_name: z.string().trim().min(1).max(120).optional().describe("A new client's name, when they aren't in two pans yet."),
      lines: z.array(z.object({
        kind: z.enum(["service", "product", "tip"]),
        amount: AMOUNT,
        category_id: z.guid().optional().describe("An income category id; leave out for the usual one."),
      })).min(1).max(10),
      paid_by: z.enum(["card", "cash", "check", "transfer", "other"]),
      request_id: REQUEST_ID,
    }),
    write: true,
    available: (c) => c.scope === "read write" && can(c.role, "recordPayment") && can(c.role, "reviewInbox"),
    run: (c, a) => run(async () => {
      if (a.client && a.new_client_name) throw new ToolError("Give a client code or a new client's name, not both.");
      const cur = await currency(c);
      const tz = (await db(c).query("SELECT time_zone FROM businesses WHERE id = $1", [c.businessId])).rows[0].time_zone as string;
      const when = DateTime.fromISO(a.when.length === 10 ? `${a.when}T12:00` : a.when, { zone: tz });
      if (!when.isValid) throw new ToolError("That date isn't valid.");
      let clientId: string | undefined;
      if (a.client) {
        clientId = (await redactContext(c)).clients.find((x) => clientCode(x.id) === a.client)?.id;
        if (!clientId) throw new ToolError(`No client has the code ${a.client}.`);
      }
      for (const l of a.lines) if (l.category_id) await checkCategory(c, l.category_id, "income");
      const lines = a.lines.map((l) => ({ kind: l.kind, amountMinor: parseAmount(l.amount, cur), ...(l.category_id ? { categoryId: l.category_id } : {}) }));
      const total = lines.reduce((s, l) => s + l.amountMinor, 0);
      const paymentId = await ingest(c, {
        entryType: "payment",
        entryId: a.request_id ? entryIdFor(`mcp:${c.grantId}:${a.request_id}`) : randomUUID(),
        occurredAt: when.toISO(),
        ...(clientId ? { clientRef: `db:${clientId}` } : a.new_client_name ? { client: { name: a.new_client_name } } : {}),
        lines,
        tenders: [{ tender: a.paid_by, amountMinor: total }],
      }, "payment");
      const shown = (total / 10 ** minorDigits(cur)).toFixed(minorDigits(cur));
      const changeId = await recordChange(db(c), { userId: c.userId, businessId: c.businessId }, {
        grantId: c.grantId, tool: "record_payment", targetTable: "payments", targetId: paymentId, once: true,
        summary: `Recorded a ${shown} payment by ${a.paid_by} on ${when.toFormat("yyyy-MM-dd")}${a.client ? ` from ${a.client}` : ""}`,
      });
      return out(c, { change_id: changeId, payment_id: paymentId, totalMinor: total });
    }),
  }),

  tool({
    name: "expense_from_bank_line",
    title: "Turn a bank line into an expense",
    description: "Answers a \"What was this spending?\" item from get_review_inbox: records the expense and matches the bank line to it. Returns a change_id for undo_change.",
    input: z.object({
      bank_line_id: z.guid().describe("The item id from get_review_inbox."),
      category_id: z.guid(),
      vendor_name: z.string().trim().min(1).max(120).optional().describe("Leave out to use two pans' guess from the description."),
    }),
    write: true,
    available: (c) => c.scope === "read write" && can(c.role, "reviewInbox"),
    run: (c, a) => run(async () => {
      const category = await checkCategory(c, a.category_id, "expense");
      const actor = { userId: c.userId, businessId: c.businessId };
      const expenseId = await expenseFromBankLine(db(c), { ledger: c.ledger, entry: c.entry }, actor, a.bank_line_id, {
        categoryId: a.category_id, ...(a.vendor_name ? { vendorName: a.vendor_name } : {}),
      });
      const changeId = await recordChange(db(c), actor, {
        grantId: c.grantId, tool: "expense_from_bank_line", targetTable: "expenses", targetId: expenseId,
        summary: `Made a bank line into an expense (${category})`, undo: { bankLineId: a.bank_line_id },
      });
      return { change_id: changeId, expense_id: expenseId, category };
    }),
  }),

  tool({
    name: "set_category",
    title: "Change a line's category",
    description: "Changes the category of one payment line, expense line or fee. Get line ids from get_entry. Returns a change_id for undo_change.",
    input: z.object({ line_type: z.enum(["payment_line", "expense_line", "fee"]), line_id: z.guid(), category_id: z.guid() }),
    write: true,
    available: (c) => c.scope === "read write" && can(c.role, "editCategories"),
    run: (c, a) => run(async () => {
      const table = (a.line_type === "fee" ? "fees" : `${a.line_type}s`) as LineTable;
      const before = (await db(c).query(
        `SELECT coalesce((app.override_value($3, t.id, 'category_id') #>> '{}')::uuid, t.category_id) AS category_id FROM ${table} t WHERE t.id = $1 AND t.business_id = $2`,
        [a.line_id, c.businessId, table],
      )).rows[0];
      if (!before) throw new ToolError("No line with that id.");
      const category = await checkCategory(c, a.category_id, a.line_type === "payment_line" ? "income" : "expense");
      await setCategory(db(c), c.businessId, c.userId, table, a.line_id, a.category_id);
      const changeId = await recordChange(db(c), { userId: c.userId, businessId: c.businessId }, {
        grantId: c.grantId, tool: "set_category", targetTable: table, targetId: a.line_id,
        summary: `Changed a ${a.line_type.replace("_", " ")} to ${category}`, undo: { previousCategoryId: before.category_id },
      });
      return { change_id: changeId, category };
    }),
  }),

  tool({
    name: "list_my_changes",
    title: "Changes this assistant made",
    description: "What this connection has recorded or changed, newest first, and whether each was undone.",
    input: z.object({}),
    available: writes,
    run: async (c) => ({
      changes: (await listChanges(db(c), c.businessId, { grantId: c.grantId, limit: 50 })).map((x) => ({
        change_id: x.id, tool: x.tool, summary: x.summary, at: x.createdAt.toISOString(), undone: x.undoneAt !== null,
      })),
    }),
  }),

  tool({
    name: "undo_change",
    title: "Undo a change",
    description: "Undoes something this connection recorded or changed: a payment, expense or invoice is voided (a draft is discarded), a receipt is taken off its expense, a category goes back to what it was.",
    input: z.object({ change_id: z.guid() }),
    write: true,
    available: writes,
    run: (c, a) => run(async () => ({ undone: await undoChange(db(c), { userId: c.userId, businessId: c.businessId }, a.change_id, c.grantId) })),
  }),
];
