// Invoices over MCP: reading them, and for grants that may record, making a
// draft, issuing it and recording money received on it. They go through the
// same functions as the Invoices screens (core/invoices.ts). Each change is
// listed in assistant_changes; undoing one discards the draft, voids the
// issued invoice, or voids the payment.
//
// Nothing here reaches a client: there is no tool that emails an invoice, and
// the client's link is never returned. Sending stays with a person.

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DateTime } from "luxon";
import { AdapterInputError } from "../adapter";
import { recordChange } from "../assistant-changes";
import { entryIdFor } from "../bank-actions";
import {
  formatQuantity, InvoiceError, invoiceDetail, issueInvoice, listInvoices, loadInvoiceSettings, parseQuantity, recordInvoicePaymentIn, saveDraft,
  type InvoiceDetail, type InvoiceSummary,
} from "../invoices";
import { minorDigits, MoneyParseError, parseAmount } from "../money";
import { clientCode } from "../redact";
import { can } from "../roles";
import { tool, ToolError, type Tool } from "./server";
import { db, out, redactContext, type McpCtx } from "./tools";

const reads = (c: McpCtx) => can(c.role, "viewReports");
const writes = (c: McpCtx) => c.scope === "read write" && can(c.role, "manageInvoices");

const DATE = z.iso.date();
const CLIENT = z.string().regex(/^Client [0-9A-F]{4}$/);
const REQUEST_ID = z.guid().optional().describe("Optional. Send the same id when retrying, so it is saved once.");

async function business(c: McpCtx): Promise<{ currency: string; today: string }> {
  const r = (await db(c).query("SELECT currency, time_zone FROM businesses WHERE id = $1", [c.businessId])).rows[0];
  return { currency: r.currency, today: DateTime.now().setZone(r.time_zone).toISODate()! };
}

const run = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof InvoiceError) throw new ToolError(e.message);
    if (e instanceof MoneyParseError) throw new ToolError("Give prices as amounts, like 125.00.");
    if (e instanceof AdapterInputError) throw new ToolError(`two pans couldn't save that: ${e.message}`);
    throw e;
  }
};

const shown = (minor: number, currency: string) => (minor / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));

/** What an assistant sees of an invoice in a list: the client as a code, no link, no email address. */
const row = (i: InvoiceSummary) => ({
  id: i.id, number: i.number, status: i.status, client: clientCode(i.partyId), issuedOn: i.issuedOn, dueOn: i.dueOn,
  totalMinor: i.totalMinor, paidMinor: i.paidMinor, owedMinor: i.owedMinor, daysLate: i.daysLate,
  sent: i.sentAt !== null, openedByClient: i.viewedAt !== null,
});

const detail = (d: InvoiceDetail) => ({
  ...row(d),
  subtotalMinor: d.subtotalMinor, taxMinor: d.taxMinor, salesTax: d.salesTax ? { name: d.salesTax.name, percent: d.salesTax.milliPct / 1000 } : null,
  note: d.note, voidReason: d.voidReason,
  writtenOff: d.writtenOff ? { on: d.writtenOff.on, amountMinor: d.writtenOff.minor } : null,
  lines: d.lines.map((l) => ({
    kind: l.kind, description: l.description, quantity: formatQuantity(l.quantityMilli), unitPriceMinor: l.unitMinor, amountMinor: l.amountMinor,
    categoryId: l.categoryId, category: l.category, taxable: l.taxable,
  })),
  payments: d.payments.map((p) => ({ paymentId: p.paymentId, date: p.date, amountMinor: p.amountMinor, paidBy: p.tender })),
});

async function partyFor(c: McpCtx, code: string): Promise<string> {
  const id = (await redactContext(c)).clients.find((x) => clientCode(x.id) === code)?.id;
  if (!id) throw new ToolError(`No client has the code ${code}. Use find_client.`);
  return id;
}

/** Adds a client the way the forms do, through the entry adapter. The same entry id again finds the same client. */
async function addClient(c: McpCtx, entryId: string, name: string, email: string | undefined): Promise<string> {
  const events = await c.entry.adapter.handleWebhook!({
    headers: {}, authenticatedUserId: c.userId,
    body: { entryType: "party", entryId, partyType: "client", party: { name, ...(email ? { email } : {}) } },
  }, c.entry.connection);
  const res = await c.ledger.ingestIn(db(c) as never, { userId: c.userId, businessId: c.businessId }, c.entry.adapter, c.entry.connection, events);
  if (res.failed.length) throw new ToolError(res.failed[0]!.error);
  const rec = res.records.find((r) => r.type === "party");
  if (rec) return rec.id;
  const again = (await db(c).query("SELECT id FROM parties WHERE business_id = $1 AND source = $2 AND external_id = $3", [c.businessId, c.entry.adapter.key, entryId])).rows[0];
  if (!again) throw new ToolError("two pans couldn't add that client. Try again.");
  return again.id;
}

export const INVOICE_READ_TOOLS: Tool<McpCtx>[] = [
  tool({
    name: "list_invoices",
    title: "Invoices",
    description: "The business's invoices with their ids, numbers, status, dates and what's left to pay. Clients appear as codes. Use get_invoice for the lines.",
    input: z.object({
      show: z.enum(["owed", "draft", "paid", "all"]).optional().describe('"owed" (the default) is every issued invoice with money still to come; "draft" is not issued yet; "paid" includes written off; "all" lists voided ones last.'),
      client: CLIENT.optional().describe("Only this client's invoices: a code from find_client."),
    }),
    available: reads,
    run: async (c, a) => {
      const { currency, today } = await business(c);
      const all = await listInvoices(db(c), c.businessId, a.show ?? "owed", today, a.client ? await partyFor(c, a.client) : undefined);
      return out(c, { today, total: all.length, invoices: all.slice(0, 100).map(row) }, currency);
    },
  }),

  tool({
    name: "get_invoice",
    title: "One invoice",
    description: "One invoice with its lines, sales tax and the payments recorded on it.",
    input: z.object({ invoice_id: z.guid().describe("The id from list_invoices or get_money_owed.") }),
    available: reads,
    run: async (c, a) => {
      const { today } = await business(c);
      const d = await invoiceDetail(db(c), c.businessId, a.invoice_id, today);
      if (!d) throw new ToolError("No invoice with that id.");
      return out(c, detail(d), d.currency);
    },
  }),
];

export const INVOICE_WRITE_TOOLS: Tool<McpCtx>[] = [
  tool({
    name: "create_invoice",
    title: "Make an invoice",
    description:
      "Makes an invoice for a client, like the New invoice form. It is saved as a draft the person can look over and change, unless issue is true. " +
      "Confirm the client, lines and dates with the person first. two pans doesn't send it: the person sends it from the invoice's screen. Returns a change_id for undo_change.",
    input: z.object({
      client: CLIENT.optional().describe("A client code from find_client."),
      new_client_name: z.string().trim().min(1).max(120).optional().describe("A new client's name, when they aren't in two pans yet."),
      new_client_email: z.email().max(200).optional().describe("The new client's email, if the person gave one."),
      issued_on: DATE.optional().describe("The invoice date, YYYY-MM-DD. Leave out for today."),
      due_on: DATE.optional().describe("Leave out to use the business's usual number of days."),
      lines: z.array(z.object({
        kind: z.enum(["service", "product"]).optional().describe("Leave out for service."),
        description: z.string().trim().min(1).max(300),
        quantity: z.string().regex(/^\d{1,6}(\.\d{1,3})?$/).optional().describe('Such as "1" or "2.5". Leave out for 1.'),
        unit_price: z.string().regex(/^\d{1,7}(\.\d{1,2})?$/).describe('The price of one, such as "125.00".'),
        category_id: z.guid().optional().describe("An income category id from list_categories; leave out for the usual one."),
        taxable: z.boolean().optional().describe("Whether sales tax applies to this line. Needs sales_tax."),
      })).min(1).max(50),
      sales_tax: z.string().trim().min(1).max(80).optional().describe("The name of the business's sales tax rate to charge on taxable lines. Leave out for no sales tax."),
      note: z.string().trim().max(1000).optional().describe("Shown to the client under the lines."),
      issue: z.boolean().optional().describe("True gives the invoice its number now and fixes its lines. Leave out to save a draft."),
      request_id: REQUEST_ID,
    }),
    write: true,
    available: writes,
    run: (c, a) => run(async () => {
      if (Boolean(a.client) === Boolean(a.new_client_name)) throw new ToolError("Give a client code or a new client's name, one or the other.");
      if (a.new_client_email && !a.new_client_name) throw new ToolError("An email goes with a new client's name.");
      const { currency, today } = await business(c);
      const actor = { userId: c.userId, businessId: c.businessId };
      // The same request_id again (a retry): hand back the invoice it made the first time.
      if (a.request_id) {
        const before = (await db(c).query(
          `SELECT id, target_id FROM assistant_changes
            WHERE business_id = $1 AND grant_id = $2 AND tool = 'create_invoice' AND undo->>'requestId' = $3 ORDER BY created_at LIMIT 1`,
          [c.businessId, c.grantId, a.request_id],
        )).rows[0];
        if (before) {
          const d = await invoiceDetail(db(c), c.businessId, before.target_id, today);
          return out(c, { change_id: before.id, invoice_id: before.target_id, number: d?.number ?? null, status: d?.status, totalMinor: d?.totalMinor }, currency);
        }
      }
      let salesTaxRateId: string | null = null;
      if (a.sales_tax) {
        const rates = (await db(c).query("SELECT id, name FROM sales_tax_rates WHERE business_id = $1 AND archived_at IS NULL ORDER BY name", [c.businessId])).rows;
        salesTaxRateId = rates.find((r) => r.name.trim().toLowerCase() === a.sales_tax!.toLowerCase())?.id ?? null;
        if (!salesTaxRateId) {
          throw new ToolError(rates.length
            ? `No sales tax rate is called "${a.sales_tax}". The rates are: ${rates.map((r) => r.name).join(", ")}.`
            : "This business has no sales tax rates set up. A person can add one under Settings, Tax.");
        }
      } else if (a.lines.some((l) => l.taxable)) {
        throw new ToolError("A taxable line needs sales_tax: the name of the rate to charge.");
      }
      for (const l of a.lines) {
        if (!l.category_id) continue;
        const cat = (await db(c).query("SELECT type FROM categories WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [l.category_id, c.businessId])).rows[0];
        if (!cat) throw new ToolError("No such category. Use list_categories for the ids.");
        if (cat.type !== "income") throw new ToolError("Invoice lines take an income category.");
      }
      const issuedOn = a.issued_on ?? today;
      const dueOn = a.due_on ?? DateTime.fromISO(issuedOn).plus({ days: (await loadInvoiceSettings(db(c), c.businessId)).dueDays }).toISODate()!;
      const partyId = a.client
        ? await partyFor(c, a.client)
        : await addClient(c, a.request_id ? entryIdFor(`mcp:${c.grantId}:${a.request_id}:client`) : randomUUID(), a.new_client_name!, a.new_client_email);
      const invoiceId = await saveDraft(db(c), c.businessId, {
        partyId, issuedOn, dueOn, salesTaxRateId, note: a.note ?? null,
        lines: a.lines.map((l) => ({
          kind: l.kind ?? "service", description: l.description, quantityMilli: parseQuantity(l.quantity ?? "1") ?? 0,
          unitMinor: parseAmount(l.unit_price, currency), categoryId: l.category_id ?? null, taxable: l.taxable === true,
        })),
      });
      const number = a.issue ? await issueInvoice(db(c), c.businessId, invoiceId) : null;
      const d = (await invoiceDetail(db(c), c.businessId, invoiceId, today))!;
      const changeId = await recordChange(db(c), actor, {
        grantId: c.grantId, tool: "create_invoice", targetTable: "invoices", targetId: invoiceId,
        summary: `${number ? `Made and issued invoice ${number}` : "Made a draft invoice"} for ${shown(d.totalMinor, currency)} to ${clientCode(partyId)}, due ${dueOn}`,
        ...(a.request_id ? { undo: { requestId: a.request_id } } : {}),
      });
      return out(c, { change_id: changeId, invoice_id: invoiceId, number, status: d.status, subtotalMinor: d.subtotalMinor, taxMinor: d.taxMinor, totalMinor: d.totalMinor, dueOn }, currency);
    }),
  }),

  tool({
    name: "issue_invoice",
    title: "Issue a draft invoice",
    description:
      "Issues a draft: gives it the next invoice number and fixes its lines, so it counts as money owed. Only when the person says to. " +
      "It can't go back to a draft: undo_change with the returned change_id voids the invoice.",
    input: z.object({ invoice_id: z.guid() }),
    write: true,
    available: writes,
    run: (c, a) => run(async () => {
      const { currency, today } = await business(c);
      const number = await issueInvoice(db(c), c.businessId, a.invoice_id);
      const d = (await invoiceDetail(db(c), c.businessId, a.invoice_id, today))!;
      const changeId = await recordChange(db(c), { userId: c.userId, businessId: c.businessId }, {
        grantId: c.grantId, tool: "issue_invoice", targetTable: "invoices", targetId: a.invoice_id,
        summary: `Issued invoice ${number} for ${shown(d.totalMinor, currency)} to ${clientCode(d.partyId)}`,
      });
      return out(c, { change_id: changeId, invoice_id: a.invoice_id, number, status: d.status, totalMinor: d.totalMinor, dueOn: d.dueOn }, currency);
    }),
  }),

  tool({
    name: "record_invoice_payment",
    title: "Record a payment on an invoice",
    description:
      "Records money a client paid on an issued invoice, in full or in part, like Record a payment on the invoice's screen. " +
      "Confirm the amount and day with the person first. Returns a change_id for undo_change, which voids the payment so the invoice is owed again.",
    input: z.object({
      invoice_id: z.guid(),
      amount: z.string().regex(/^\d{1,7}(\.\d{1,2})?$/).describe('What came in, such as "250.00". Not more than the invoice still needs.'),
      on: DATE.optional().describe("The day the money came in, YYYY-MM-DD. Leave out for today."),
      paid_by: z.enum(["card", "cash", "check", "transfer", "other"]),
      request_id: REQUEST_ID,
    }),
    write: true,
    available: (c) => writes(c) && can(c.role, "recordPayment"),
    run: (c, a) => run(async () => {
      const { currency, today } = await business(c);
      const actor = { userId: c.userId, businessId: c.businessId };
      const amountMinor = parseAmount(a.amount, currency);
      if (amountMinor <= 0) throw new ToolError("Give the amount that came in.");
      const on = a.on ?? today;
      const paymentId = await recordInvoicePaymentIn(db(c), c.ledger, c.entry.adapter, actor, a.invoice_id, {
        entryId: a.request_id ? entryIdFor(`mcp:${c.grantId}:${a.request_id}`) : randomUUID(), on, amountMinor, tender: a.paid_by,
      }, today);
      const d = (await invoiceDetail(db(c), c.businessId, a.invoice_id, today))!;
      const changeId = await recordChange(db(c), actor, {
        grantId: c.grantId, tool: "record_invoice_payment", targetTable: "payments", targetId: paymentId, once: true,
        summary: `Recorded ${a.amount} paid by ${a.paid_by} on ${on} on invoice ${d.number}`,
      });
      return out(c, { change_id: changeId, payment_id: paymentId, invoice_id: a.invoice_id, number: d.number, status: d.status, paidMinor: d.paidMinor, owedMinor: d.owedMinor }, currency);
    }),
  }),
];
