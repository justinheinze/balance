// Reseller adapter (Paddle Billing): the payout reconciliation report.
//
// Paddle is the seller of record: it charges the customer, adds and pays the
// sales tax or VAT, takes its fee and pays out once a month. Its payout
// reconciliation report (Reports in the Paddle dashboard, CSV) has one row
// per balance movement: a sale, a refund, a chargeback, a rebate or a wire
// fee, each with the gross, the tax, every fee and what it added to the
// payout, all in the balance currency. The rows of one payout share a
// remittance reference and add up to the payout to the cent.
//
// parseFiles() keeps only what the books need from each row (never the
// customer's email, ZIP or tax code) and makes one raw event per payout,
// plus one per row not paid out yet. Bringing the same report in twice adds
// nothing, and a row brought in before its payout is linked to it later.
//
// With an API key that may read and write reports, sync() asks Paddle for the
// same report and reads it the same way. Paddle builds a report in the
// background, so a sync that finds it isn't ready leaves its id in the cursor
// and the next sync picks it up. The report covers the last two months and
// more, and only payouts whose whole period falls inside it are kept, so a
// payout is never stored with some of its rows cut off.

import { createHash } from "node:crypto";
import Papa from "papaparse";
import { z } from "zod";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput, UploadedFile } from "@/core/adapter";
import { AdapterInputError, NeedsReauthError } from "@/core/adapter";
import { parseAmount } from "@/core/money";
import { normalizeGroup, Group, type Row } from "./normalize";

const SOURCE = "paddle";
const MAX_ROWS = 50_000;
const REQUIRED = [
  "remittance_reference", "transaction_id", "adjustment_id", "balance_movement_type", "direction", "balance_movement_date",
  "balance_currency_code", "total_gross_in_balance_currency", "tax_in_balance_currency", "balance_movement_in_balance_currency",
] as const;

const cell = (r: Record<string, string>, k: string) => (r[k] ?? "").trim();

function readReport(file: UploadedFile, currency: string): Row[] {
  const parsed = Papa.parse<Record<string, string>>(file.text.replace(/^﻿/, ""), {
    header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase(),
  });
  const fields = parsed.meta.fields ?? [];
  const missing = REQUIRED.filter((c) => !fields.includes(c));
  if (missing.length) throw new AdapterInputError(`${file.name} isn't a payout reconciliation report: it has no ${missing[0]} column.`);
  if (parsed.data.length > MAX_ROWS) throw new AdapterInputError(`${file.name} has more than ${MAX_ROWS} rows.`);
  return parsed.data.map((r, i) => {
    const bal = cell(r, "balance_currency_code").toUpperCase();
    if (bal !== currency) throw new AdapterInputError(`${file.name}: Paddle keeps this balance in ${bal}, but the books are kept in ${currency}.`);
    const amount = (k: string) => {
      const v = cell(r, k);
      if (v === "") return 0;
      try {
        return parseAmount(v, bal);
      } catch {
        throw new AdapterInputError(`${file.name}, row ${i + 2}: ${k} "${v}" isn't an amount`);
      }
    };
    const movedAt = new Date(cell(r, "balance_movement_date"));
    if (Number.isNaN(movedAt.getTime())) throw new AdapterInputError(`${file.name}, row ${i + 2}: no balance movement date`);
    const payoutAt = cell(r, "payout_created_at");
    const direction = cell(r, "direction");
    if (direction !== "in" && direction !== "out") throw new AdapterInputError(`${file.name}, row ${i + 2}: direction "${direction}" isn't in or out`);
    return {
      type: cell(r, "balance_movement_type").toLowerCase().slice(0, 40),
      direction,
      reference: cell(r, "remittance_reference").slice(0, 120) || null,
      payoutCreatedOn: payoutAt && !Number.isNaN(new Date(payoutAt).getTime()) ? new Date(payoutAt).toISOString().slice(0, 10) : null,
      transactionId: cell(r, "transaction_id").slice(0, 120) || null,
      adjustmentId: cell(r, "adjustment_id").slice(0, 120) || null,
      subscription: cell(r, "subscription_id") !== "",
      products: cell(r, "product_name_list").slice(0, 200),
      productIds: cell(r, "product_id_list").slice(0, 200),
      paymentMethod: cell(r, "payment_method").toLowerCase().slice(0, 40),
      movedAt: movedAt.toISOString(),
      gross: amount("total_gross_in_balance_currency"),
      tax: amount("tax_in_balance_currency"),
      net: amount("balance_movement_in_balance_currency"),
      line: i + 2,
      periodStart: cell(r, "payout_period_starts_at") || null,
    } satisfies Row;
  });
}


/** One raw event per payout, plus one per row not paid out yet. */
function groupRows(rows: Row[]): RawEventInput[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const id = r.reference ? `payout:${r.reference}` : `movement:${r.adjustmentId ?? r.transactionId ?? `${r.type}:${r.movedAt}`}`;
    groups.set(id, [...(groups.get(id) ?? []), r]);
  }
  return [...groups].map(([externalId, rs]) => {
    const payload: Group = { version: 1, reference: rs[0]!.reference, rows: rs.map(({ line: _line, periodStart: _p, ...r }) => r) };
    return { source: SOURCE, externalId, payload };
  });
}

export const API_BASE = "https://api.paddle.com";
export const SANDBOX_API_BASE = "https://sandbox-api.paddle.com";
const DAY_MS = 86_400_000;
/** How far back each report reaches: two payout periods and a little more. */
const REACH_DAYS = 70;
/** Paddle's reports lag by about a day, so asking more often adds nothing. */
const MIN_HOURS_BETWEEN = 12;
const POLLS = 5;

const Credentials = z.object({ apiKey: z.string().min(1) });
const FeedSettings = z.object({ currency: z.string().regex(/^[A-Z]{3}$/).optional(), sandbox: z.boolean().optional() });
const Cursor = z.object({
  /** When the last report that was read had been asked for. */
  since: z.iso.datetime().optional(),
  /** A report asked for and not ready yet. */
  report: z.object({ id: z.string().min(1).max(100), from: z.iso.datetime(), askedAt: z.iso.datetime() }).optional(),
});

export interface PaddleDeps {
  fetch: typeof fetch;
  now?: () => Date;
  /** Waits between checks on a report being built. */
  wait?: (ms: number) => Promise<void>;
}

export function createPaddleAdapter(deps: PaddleDeps): Adapter {
  const now = deps.now ?? (() => new Date());
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  async function call<T>(base: string, key: string, path: string, body?: unknown): Promise<T> {
    const res = await deps.fetch(`${base}${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${key}`, "paddle-version": "1", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 401) throw new NeedsReauthError("Paddle didn't accept this key.");
    if (res.status === 403) throw new AdapterInputError("This key can't make reports. Give it Read and Write access to Reports.");
    if (!res.ok) throw new Error(`Paddle answered ${res.status}. Try again later.`);
    return ((await res.json()) as { data: T }).data;
  }

  /** The report's rows, or null while Paddle is still building it. Throws when it failed or expired. */
  async function download(base: string, key: string, id: string, currency: string): Promise<Row[] | null> {
    const report = await call<{ status: string }>(base, key, `/reports/${encodeURIComponent(id)}`);
    if (report.status === "pending") return null;
    if (report.status !== "ready") throw new ReportGone();
    const { url } = await call<{ url: string }>(base, key, `/reports/${encodeURIComponent(id)}/download-url`);
    const u = new URL(url);
    if (u.protocol !== "https:" || !/(^|\.)paddle\.com$/.test(u.hostname)) throw new Error("Paddle sent a download address that isn't its own.");
    const res = await deps.fetch(u.toString());
    if (!res.ok) throw new Error(`Paddle's report didn't download (${res.status}). Try again later.`);
    return readReport({ name: "payout_reconciliation.csv", text: await res.text() }, currency);
  }

  return {
    key: SOURCE,
    displayName: "Paddle",
    docsPage: "paddle",
    capabilities: ["payments", "refunds", "fees", "payouts"],
    setup: {
      kind: "reseller",
      description: "Connect an API key and Paddle's payouts come in on their own, or bring in its payout reconciliation report.",
      requiredEnv: [],
      keyFields: [
        {
          name: "apiKey", label: "API key", secret: true,
          hint: "In Paddle, open Developer Tools, then Authentication, and create an API key. Give it Read and Write access to Reports and nothing else, then paste it here.",
        },
      ],
    },
    storeReports: {
      kind: "reseller",
      asks: [],
      description: "Import Paddle's payout reconciliation report: each sale, the tax Paddle paid, its fees and every payout.",
      howToDownload:
        "In Paddle, open Reports and create a Payout reconciliation report, filtered by the payout's remittance reference or by a date range. " +
        "Download the CSV when it's ready and bring it in. A report can hold several payouts.",
      fileTypes: [".csv", ".zip"],
    },

    async connect() {
      throw new AdapterInputError("Paddle connects with an API key. Enter it on Money sources, or import its payout reconciliation report.");
    },

    async connectWithKeys(values: Record<string, string>, business: BusinessContext) {
      const apiKey = (values.apiKey ?? "").trim();
      if (!/^[A-Za-z0-9_]{30,200}$/.test(apiKey)) throw new AdapterInputError("Paste the whole API key. New keys start with pdl_live_apikey_.");
      const sandbox = apiKey.includes("_sdbx_");
      // A test call: the key can read reports.
      await call(sandbox ? SANDBOX_API_BASE : API_BASE, apiKey, "/reports?per_page=1");
      return {
        credentials: { apiKey },
        externalAccountRef: `key:${createHash("sha256").update(apiKey).digest("hex").slice(0, 24)}`,
        displayName: sandbox ? "Paddle (sandbox data)" : "Paddle",
        settings: { currency: business.currency, sandbox },
      };
    },

    async sync(connection: Connection, cursor: unknown) {
      const creds = Credentials.safeParse(connection.credentials);
      // A connection made by uploading reports has no key; there is nothing to fetch.
      if (!creds.success) return { events: [], nextCursor: cursor };
      const settings = FeedSettings.safeParse(connection.settings);
      const currency = settings.success ? settings.data.currency : undefined;
      if (!currency) throw new AdapterInputError("This connection doesn't say which currency the books are in. Connect it again.");
      const base = settings.success && settings.data.sandbox ? SANDBOX_API_BASE : API_BASE;
      const key = creds.data.apiKey;
      const parsed = Cursor.safeParse(cursor);
      const c = parsed.success ? parsed.data : {};
      const t = now();

      let pending = c.report;
      // A report asked for long ago has expired or failed without saying so.
      if (pending && t.getTime() - new Date(pending.askedAt).getTime() > 2 * DAY_MS) pending = undefined;
      if (!pending) {
        if (c.since && t.getTime() - new Date(c.since).getTime() < MIN_HOURS_BETWEEN * 3_600_000) return { events: [], nextCursor: c };
        const first = Date.UTC(t.getUTCFullYear(), 0, 1) - REACH_DAYS * DAY_MS;
        const from = new Date(c.since ? new Date(c.since).getTime() - REACH_DAYS * DAY_MS : first).toISOString();
        const made = await call<{ id: string }>(base, key, "/reports", {
          type: "payout_reconciliation", filters: [{ name: "balance_movement_date", operator: "gte", value: from }],
        });
        pending = { id: made.id, from, askedAt: t.toISOString() };
      }

      let rows: Row[] | null = null;
      try {
        for (let i = 0; i < POLLS && rows === null; i++) {
          if (i > 0) await wait(2000);
          rows = await download(base, key, pending.id, currency);
        }
      } catch (e) {
        if (!(e instanceof ReportGone)) throw e;
        // Ask again next time.
        return { events: [], nextCursor: { since: c.since } };
      }
      if (rows === null) return { events: [], nextCursor: { since: c.since, report: pending } };

      // A payout whose period began before the report's reach may be missing rows; an earlier report had all of it.
      const from = new Date(pending.from).getTime();
      const whole = rows.filter((r) => !r.reference || (r.periodStart != null && new Date(r.periodStart).getTime() >= from));
      return { events: groupRows(whole), nextCursor: { since: pending.askedAt } };
    },

    async disconnect() {
      // The key lives in Paddle; the owner revokes it there. The stored copy is deleted.
    },

    async parseFiles(files: UploadedFile[], _connection: Connection, business: BusinessContext): Promise<RawEventInput[]> {
      const rows = files.flatMap((f) => readReport(f, business.currency));
      if (rows.length === 0) throw new AdapterInputError("The report has no rows. Check its filter covers a payout.");
      return groupRows(rows);
    },

    normalize(raw: RawEvent) {
      const g = Group.safeParse(raw.payload);
      if (!g.success) throw new AdapterInputError("This Paddle report couldn't be read", z.treeifyError(g.error));
      return normalizeGroup(g.data);
    },
  };
}

class ReportGone extends Error {}

export const paddleAdapter = createPaddleAdapter({ fetch: (...a) => fetch(...a) });
