// The read-only tools an assistant gets over MCP. Each runs as the member
// behind the grant, inside one transaction with their row-level security, so
// it can never see more than that member can in the app.
//
// Client names never leave: every result goes through the redactor, which
// turns each client's name into a stable code ("Client 4F2A"). find_client
// turns a name the person types into that code, on two pans' side, so the
// assistant can still ask about one client. Amounts come back as decimal
// strings in the business's currency, so nothing has to divide by 100.

import type pg from "pg";
import type { Adapter, Connection } from "../adapter";
import type { Ledger } from "../ledger";
import { z } from "zod";
import { listCategories } from "../categories";
import { HORIZONS, loadForecast, type Horizon } from "../forecast";
import { loadInbox, type InboxOptions } from "../inbox";
import { minorDigits } from "../money";
import { loadRecurring } from "../recurring";
import { listInvoices, moneyOwed } from "../invoices";
import { DateTime } from "luxon";
import { clientCode, redactValue, type RedactContext } from "../redact";
import { parsePeriod, periodContext, type Period } from "../reports/period";
import { pnlEntries, pnlReport } from "../reports/pnl";
import { appEntries, appsPnl } from "../reports/apps";
import { itemProfit, marketplaceEntries, marketplacesPnl } from "../reports/marketplaces";
import { missingReceipts } from "../reports/receipts";
import { salesTaxReport } from "../reports/sales-tax";
import { taxLineSummary } from "../reports/tax-lines";
import { can, ROLE_LABELS, type Role } from "../roles";
import { tool, ToolError, type Tool } from "./server";

export interface McpCtx {
  businessId: string;
  userId: string;
  grantId: string;
  role: Role;
  scope: "read" | "read write";
  ledger: Ledger;
  /** The entry adapter and its built-in connection, for recording. */
  entry: { adapter: Adapter; connection: Connection };
  /** Set inside the call's transaction. */
  db: pg.ClientBase | null;
  /** The address a receipt is sent to for an upload key, or left out when this copy of two pans has no file storage. */
  receiptUploadUrl?: (token: string) => string;
  /** Which helpers the business uses, for the review inbox. */
  inboxOptions: (db: pg.ClientBase, businessId: string) => Promise<InboxOptions>;
}

export const db = (c: McpCtx) => {
  if (!c.db) throw new Error("Tool ran outside a transaction");
  return c.db;
};

const PERIOD = {
  period: z.string().regex(/^(\d{4}-(0[1-9]|1[0-2])|\d{4}-Q[1-4]|(FY)?\d{4})$/).optional()
    .describe('A month "2026-11", a quarter "2026-Q3" or a year "2026" (fiscal year). Leave out, with from/to, for a custom range.'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("First day of a custom range, YYYY-MM-DD."),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Last day of a custom range, YYYY-MM-DD, inclusive."),
};

async function period(c: McpCtx, a: { period?: string; from?: string; to?: string }, fallback: "month" | "year" = "month"): Promise<{ p: Period; currency: string }> {
  const ctx = await periodContext(db(c), c.businessId);
  if (!a.period && (a.from || a.to) && !(a.from && a.to)) throw new ToolError("Give both from and to for a custom range.");
  const p = parsePeriod(a, ctx, fallback);
  if (!a.period && a.from && a.to && p.kind !== "custom") throw new ToolError("That range isn't valid: from must be on or before to, and at most two years long.");
  return { p, currency: ctx.currency };
}

const range = (p: Period) => ({ from: p.from, to: p.to });

export async function redactContext(c: McpCtx): Promise<RedactContext> {
  const { rows } = await db(c).query("SELECT id, display_name FROM parties WHERE business_id = $1 AND type = 'client'", [c.businessId]);
  // Account nicknames are labels the owner chose ("Main checking"), not identifiers; numbers are masked regardless.
  return { clients: rows.map((r) => ({ id: r.id, name: r.display_name })), accountNicknames: [] };
}

/** Turns every `xxxMinor` field into `xxx` as a decimal string, recursively. */
export function decimalAmounts(v: unknown, currency: string): unknown {
  const digits = minorDigits(currency);
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === "object" && !(x instanceof Date)) {
      return Object.fromEntries(Object.entries(x).map(([k, val]) =>
        /Minor$/.test(k) && typeof val === "number"
          ? [k.replace(/Minor$/, ""), (val / 10 ** digits).toFixed(digits)]
          : [k, walk(val)]));
    }
    return x;
  };
  return walk(v);
}

export async function out(c: McpCtx, data: unknown, currency?: string) {
  const cur = currency ?? (await periodContext(db(c), c.businessId)).currency;
  return redactValue(decimalAmounts(data, cur), await redactContext(c));
}

const reads = (c: McpCtx) => can(c.role, "viewReports");

export const READ_TOOLS: Tool<McpCtx>[] = [
  tool({
    name: "get_business",
    title: "About this business",
    description: "The business this connection is for: its name, currency, time zone, fiscal year, today's date there, and your role. Call this first.",
    input: z.object({}),
    run: async (c) => {
      const r = (await db(c).query(
        `SELECT b.name, b.currency, b.time_zone, b.fiscal_year_start_month, t.accounting_basis,
                to_char(now() AT TIME ZONE b.time_zone, 'YYYY-MM-DD') AS today
           FROM businesses b LEFT JOIN business_tax_settings t ON t.business_id = b.id WHERE b.id = $1`,
        [c.businessId],
      )).rows[0];
      return out(c, {
        name: r.name, currency: r.currency, timeZone: r.time_zone, fiscalYearStartMonth: Number(r.fiscal_year_start_month),
        accountingBasis: r.accounting_basis, today: r.today, yourRole: ROLE_LABELS[c.role],
        amounts: `Amounts are decimal strings in ${r.currency}.`,
        clients: "Clients appear as codes such as \"Client 4F2A\". Use find_client to get the code for a name.",
      }, r.currency);
    },
  }),

  tool({
    name: "get_profit_and_loss",
    title: "Profit and loss",
    description: "Income, expenses and net for a period, by category, using the business's tax settings. Each row has a key for get_report_entries.",
    input: z.object(PERIOD),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a);
      const r = await pnlReport(db(c), c.businessId, range(p));
      const rows = (xs: typeof r.income) => xs.map((x) => ({ ...x, key: x.categoryId ?? `name:${x.name}` }));
      return out(c, { period: p.label, ...r, income: rows(r.income), expenses: rows(r.expenses), notOnPnl: rows(r.notOnPnl) }, currency);
    },
  }),

  tool({
    name: "get_profit_and_loss_by_app",
    title: "Profit and loss by app",
    description: "Income, expenses and net for each app the business sells, plus what is shared between them, for a period. The apps add up to get_profit_and_loss. Each app has an id and each row a key for get_report_entries.",
    input: z.object(PERIOD),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a);
      const r = await appsPnl(db(c), c.businessId, range(p));
      const rows = (xs: typeof r.apps[number]["income"]) => xs.map((x) => ({ ...x, key: x.categoryId ?? `name:${x.name}` }));
      return out(c, { period: p.label, ...r, apps: r.apps.map((x) => ({ ...x, income: rows(x.income), expenses: rows(x.expenses) })) }, currency);
    },
  }),

  tool({
    name: "get_profit_by_marketplace",
    title: "Profit by marketplace",
    description: "Income, expenses and net for each marketplace the business sells on, plus what isn't tied to one, for a period. They add up to get_profit_and_loss. Each marketplace has a key and each row a key for get_report_entries.",
    input: z.object(PERIOD),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a);
      const r = await marketplacesPnl(db(c), c.businessId, range(p));
      const rows = (xs: typeof r.marketplaces[number]["income"]) => xs.map((x) => ({ ...x, key: x.categoryId ?? `name:${x.name}` }));
      return out(c, { period: p.label, ...r, marketplaces: r.marketplaces.map((x) => ({ ...x, income: rows(x.income), expenses: rows(x.expenses) })) }, currency);
    },
  }),

  tool({
    name: "get_profit_by_item",
    title: "Profit by item",
    description: "Each item sold in a period: what it sold for (sales tax left out), its share of the fees, what it cost and the profit. Sales with several items split evenly between them.",
    input: z.object(PERIOD),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a);
      const r = await itemProfit(db(c), c.businessId, range(p));
      const shown = r.items.slice(0, 300);
      return out(c, { period: p.label, ...r, items: shown, truncated: r.items.length > shown.length }, currency);
    },
  }),

  tool({
    name: "get_report_entries",
    title: "Entries behind a report row",
    description: "The individual payments, refunds, fees and expenses behind one row of get_profit_and_loss, with dates and descriptions. Give app to see only one app's part of the row, or marketplace for one marketplace's part.",
    input: z.object({
      ...PERIOD,
      section: z.enum(["income", "expenses", "notOnPnl"]),
      key: z.string().min(1).max(200).describe("The row's key from get_profit_and_loss."),
      app: z.string().min(1).max(40).optional().describe("An appId from get_profit_and_loss_by_app (\"shared\" for what isn't tied to one app)."),
      marketplace: z.string().regex(/^[a-z0-9_:-]{1,60}$/).optional().describe("A marketplace key from get_profit_by_marketplace (\"none\" for what isn't tied to one)."),
    }),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a);
      const entries = a.marketplace && a.section !== "notOnPnl"
        ? (await marketplaceEntries(db(c), c.businessId, range(p), a.marketplace, a.section, a.key)).entries
        : a.app && a.section !== "notOnPnl"
        ? await appEntries(db(c), c.businessId, range(p), a.app, a.section, a.key)
        : await pnlEntries(db(c), c.businessId, range(p), a.section, a.key);
      const shown = entries.slice(0, 200);
      return out(c, { period: p.label, count: entries.length, truncated: entries.length > shown.length, entries: shown }, currency);
    },
  }),

  tool({
    name: "list_payments",
    title: "Payments",
    description: "Payments received in a period, newest first, optionally for one client (use find_client for the code).",
    input: z.object({ ...PERIOD, client: z.string().regex(/^Client [0-9A-F]{4}$/).optional().describe('A client code such as "Client 4F2A".') }),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a);
      let partyIds: string[] | null = null;
      if (a.client) {
        partyIds = (await redactContext(c)).clients.filter((x) => clientCode(x.id) === a.client).map((x) => x.id);
        if (!partyIds.length) throw new ToolError(`No client has the code ${a.client}.`);
      }
      const { rows } = await db(c).query(
        `SELECT p.id, to_char(p.occurred_at AT TIME ZONE b.time_zone, 'YYYY-MM-DD') AS date, p.party_id, p.gross_minor::bigint AS gross,
                coalesce((SELECT sum(r.amount_minor) FROM refunds r WHERE r.payment_id = p.id AND r.voided_at IS NULL), 0)::bigint AS refunded
           FROM payments p JOIN businesses b ON b.id = p.business_id
          WHERE p.business_id = $1 AND p.voided_at IS NULL
            AND p.occurred_at >= ($2::date::timestamp AT TIME ZONE b.time_zone) AND p.occurred_at < ($3::date::timestamp AT TIME ZONE b.time_zone)
            AND ($4::uuid[] IS NULL OR p.party_id = ANY ($4))
          ORDER BY p.occurred_at DESC LIMIT 201`,
        [c.businessId, p.from, p.to, partyIds],
      );
      const payments = rows.slice(0, 200).map((r) => ({
        id: r.id, date: r.date, client: r.party_id ? clientCode(r.party_id) : null, grossMinor: Number(r.gross), refundedMinor: Number(r.refunded),
      }));
      return out(c, { period: p.label, truncated: rows.length > 200, payments }, currency);
    },
  }),

  tool({
    name: "find_client",
    title: "Find a client's code",
    description: "Looks up clients by name on two pans' side and returns their codes, never their names. Use the code with list_payments.",
    input: z.object({ name: z.string().trim().min(2).max(120) }),
    available: reads,
    run: async (c, a) => {
      const { rows } = await db(c).query(
        `SELECT id, lower(display_name) = lower($2) AS exact FROM parties
          WHERE business_id = $1 AND type = 'client' AND voided_at IS NULL AND display_name ILIKE '%' || $3 || '%'
          ORDER BY exact DESC, display_name LIMIT 10`,
        [c.businessId, a.name, a.name.replace(/[\\%_]/g, (m) => `\\${m}`)],
      );
      return { matches: rows.map((r) => ({ client: clientCode(r.id), exactName: r.exact })) };
    },
  }),

  tool({
    name: "list_categories",
    title: "Categories",
    description: "The business's income and expense categories, with the tax line each one maps to.",
    input: z.object({}),
    available: reads,
    run: async (c) => out(c, { categories: (await listCategories(db(c), c.businessId)).map(({ archived: _, ...x }) => x) }),
  }),

  tool({
    name: "get_missing_receipts",
    title: "Missing receipts",
    description: "Expenses in a period that need a receipt and don't have one.",
    input: z.object(PERIOD),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a);
      return out(c, { period: p.label, ...(await missingReceipts(db(c), c.businessId, range(p))) }, currency);
    },
  }),

  tool({
    name: "get_sales_tax",
    title: "Sales tax",
    description: "Sales tax collected and taxable sales for a period, by rate.",
    input: z.object(PERIOD),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a, "month");
      return out(c, { period: p.label, ...(await salesTaxReport(db(c), c.businessId, range(p))) }, currency);
    },
  }),

  tool({
    name: "get_tax_lines",
    title: "Totals by tax line",
    description: "Income and expenses for a period grouped by tax form line, for the tax preparer. Says when the mapping isn't confirmed yet.",
    input: z.object(PERIOD),
    available: reads,
    run: async (c, a) => {
      const { p, currency } = await period(c, a, "year");
      return out(c, { period: p.label, ...(await taxLineSummary(db(c), c.businessId, range(p))) }, currency);
    },
  }),

  tool({
    name: "get_recurring_costs",
    title: "Recurring costs",
    description: "Costs that come back on a schedule (rent, software, payroll), found from the expenses: how often, the usual amount, when the next is expected, what they add up to a month, and flags for a price change, a missed one or a possible double charge.",
    input: z.object({}),
    available: reads,
    run: async (c) => {
      const r = await loadRecurring(db(c), c.businessId);
      return out(c, {
        today: r.today, monthlyMinor: r.monthlyMinor,
        costs: r.costs.map(({ vendorId: _, categoryId, last, ...x }) => ({ ...x, category: categoryId ? r.categories.get(categoryId) ?? null : null, lastPaidOn: last.date, lastMinor: last.amountMinor })),
      }, r.currency);
    },
  }),

  tool({
    name: "get_cash_forecast",
    title: "Cash forecast",
    description: "What is safe to spend over the next 30, 60 or 90 days: the bank balance the owner typed, payouts on their way, expected recurring costs day by day, and money held for sales tax, tips and the owner's own tax set-aside. Sales that haven't happened are not counted. cash is null until the owner has typed a bank balance. It is not a tax calculation.",
    input: z.object({ days: z.union([z.literal(30), z.literal(60), z.literal(90)]).optional().describe("How far ahead to look. 30 when left out.") }),
    available: reads,
    run: async (c, a) => {
      const days: Horizon = (HORIZONS as readonly number[]).includes(a.days ?? 30) ? ((a.days ?? 30) as Horizon) : 30;
      const { accounts, ...f } = await loadForecast(db(c), c.businessId, days);
      if (f.cashMinor === null) return out(c, { today: f.today, cashMinor: null, note: "No bank balance has been typed in yet (Reports, Cash forecast), so there is nothing to forecast from." }, f.currency);
      return out(c, { ...f, events: f.events.map(({ ref: _, ...e }) => e), accounts: accounts.map(({ id: _, ...x }) => x) }, f.currency);
    },
  }),

  tool({
    name: "get_money_owed",
    title: "Money owed on invoices",
    description: "What clients owe the business on issued invoices today: the total, how much is late, by age (not due yet, 1-30, 31-60, 61-90, over 90 days late), by client, and each open invoice with its id, number, due date and what's left. Clients appear as codes.",
    input: z.object({}),
    available: reads,
    run: async (c) => {
      const tz = (await db(c).query("SELECT time_zone FROM businesses WHERE id = $1", [c.businessId])).rows[0].time_zone as string;
      const today = DateTime.now().setZone(tz).toISODate()!;
      const owed = await moneyOwed(db(c), c.businessId, today);
      const open = (await listInvoices(db(c), c.businessId, "owed", today)).map((i) => ({
        id: i.id, number: i.number, client: clientCode(i.partyId), issuedOn: i.issuedOn, dueOn: i.dueOn, totalMinor: i.totalMinor, paidMinor: i.paidMinor, owedMinor: i.owedMinor, daysLate: i.daysLate,
      }));
      return out(c, { today, ...owed, byClient: owed.byClient.map(({ partyId: _, ...x }) => x), invoices: open.slice(0, 100) }, owed.currency);
    },
  }),

  tool({
    name: "get_review_inbox",
    title: "Review inbox",
    description: "What is waiting for a person to review: uncategorized bank lines, deposits that don't match, connection problems.",
    input: z.object({}),
    available: (c) => can(c.role, "reviewInbox"),
    run: async (c) => {
      const inbox = await loadInbox(db(c), c.businessId, await c.inboxOptions(db(c), c.businessId));
      const items = inbox.items.slice(0, 50).map((i) => {
        const { id, kind, title, detail } = i;
        return {
          id, kind, title, detail, when: "when" in i ? i.when : undefined, amountMinor: "amountMinor" in i ? i.amountMinor : undefined,
          suggestedCategoryId: "suggestion" in i ? i.suggestion?.categoryId ?? i.aiSuggestion?.categoryId ?? undefined : undefined,
        };
      });
      return out(c, { total: inbox.items.length, counts: inbox.counts, items });
    },
  }),
];

export const SERVER_INFO = {
  name: "twopans",
  title: "two pans",
  version: "1.0.0",
  instructions:
    "two pans is the bookkeeping ledger for one wellness business. These tools work on its books as the member who connected you. " +
    "If you were allowed to record, confirm each entry with the person before saving it; every change you make is listed for them and can be undone. " +
    "An invoice starts as a draft; issuing one gives it a number and fixes it, so issue only when the person says to. two pans sends nothing to clients for you. " +
    "Totals come from two pans' own reports: quote them, don't add them up yourself. Tax rules are questions for the business's tax preparer. " +
    "Clients appear only as codes; use find_client to look one up by name.",
};
