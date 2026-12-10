// What the marketplace uploads (Poshmark, eBay, Etsy) have in common: each
// report is read into one raw event per order, per charge that isn't part of
// an order, and per payout, so a report that overlaps one brought in before
// adds nothing twice. normalizeMarketEvent() turns them into the ledger's
// records.
//
// A sale counts on the day the marketplace credits it to the seller's
// balance (the order date), not when the money reaches the bank. The fees
// are read from the report, never worked out from a rate. Sales tax the
// marketplace collected and paid is never the seller's income: it's a
// store_tax line cleared by a store_tax fee. Buyer details are never kept.

import Papa from "papaparse";
import { DateTime } from "luxon";
import { z } from "zod";
import {
  AdapterInputError, type Adapter, type BusinessContext, type Connection, type ConnectOptions, type ConnectResult, type FinishConnectResult,
  type RawEvent, type RawEventInput, type SourceSetup, type UploadedFile,
} from "@/core/adapter";
import type { CanonicalRecord, FeeDraft, PaymentDraft, PayoutDraft, RefundDraft } from "@/core/canonical";
import { parseAmount } from "@/core/money";

const int = z.number().int();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const FeeKind = z.enum(["marketplace", "shipping_label"]);

const Fee = z.object({ kind: FeeKind, label: z.string().min(1).max(80), amount: int });
export type MarketFee = z.infer<typeof Fee>;

export const MarketOrder = z.object({
  version: z.literal(1),
  kind: z.literal("order"),
  id: z.string().min(1).max(160),
  on: day,
  title: z.string().min(1).max(200).optional(),
  sku: z.string().min(1).max(80).optional(),
  /** What the buyer paid for the item and for shipping, and the sales tax the marketplace collected. Minor units, zero or more. */
  itemMinor: int.min(0),
  shippingMinor: int.min(0),
  taxMinor: int.min(0),
  /** Fees the marketplace took for this order. Positive = taken, negative = given back. */
  fees: z.array(Fee),
  payout: z.string().min(1).max(120).optional(),
}).refine((o) => o.itemMinor + o.shippingMinor + o.taxMinor > 0, { message: "an order has an amount" });
export type MarketOrder = z.infer<typeof MarketOrder>;

export const MarketRefund = z.object({
  version: z.literal(1),
  kind: z.literal("refund"),
  id: z.string().min(1).max(160),
  order: z.string().min(1).max(160),
  on: day,
  /** Money given back to the buyer, sales tax included. */
  amountMinor: int.min(1),
  /** Of that, sales tax the marketplace gave back. */
  taxMinor: int.min(0).default(0),
  /** Fees given back (negative) or charged (positive) with the refund. */
  fees: z.array(Fee).default([]),
  payout: z.string().min(1).max(120).optional(),
});
export type MarketRefund = z.infer<typeof MarketRefund>;

export const MarketCharge = z.object({
  version: z.literal(1),
  kind: z.literal("charge"),
  id: z.string().min(1).max(160),
  on: day,
  fee: Fee,
  payout: z.string().min(1).max(120).optional(),
});
export type MarketCharge = z.infer<typeof MarketCharge>;

export const MarketPayout = z.object({
  version: z.literal(1),
  kind: z.literal("payout"),
  id: z.string().min(1).max(160),
  on: day,
  amountMinor: int.min(1),
});
export type MarketPayout = z.infer<typeof MarketPayout>;

/** Royalties paid for a period (books, audiobooks, print-on-demand designs). They count on the day they're paid. */
export const MarketRoyalty = z.object({
  version: z.literal(1),
  kind: z.literal("royalty"),
  id: z.string().min(1).max(160),
  on: day,
  /** What was paid for, such as "eBook royalties, Oct 2026, Amazon.de". No buyer details exist in these reports. */
  title: z.string().min(1).max(200),
  amountMinor: int.min(1),
  /** Tax the platform withheld before paying, in the payout currency, for the preparer. */
  withheldMinor: int.min(0).default(0),
  payout: z.string().min(1).max(120).optional(),
});
export type MarketRoyalty = z.infer<typeof MarketRoyalty>;

export const MarketEvent = z.discriminatedUnion("kind", [MarketOrder, MarketRefund, MarketCharge, MarketPayout, MarketRoyalty]);
export type MarketEvent = z.infer<typeof MarketEvent>;

/** Raw events in the order the ledger needs them: orders before their refunds, payouts last. */
export function eventOrder(a: MarketEvent, b: MarketEvent): number {
  const rank = { order: 0, royalty: 0, refund: 1, charge: 2, payout: 3 } as const;
  return rank[a.kind] - rank[b.kind] || a.on.localeCompare(b.on) || a.id.localeCompare(b.id);
}

export const externalIdOf = (e: MarketEvent) => `${e.kind}:${e.id}`;

/** Lowercase letters and digits only, so "Order ID" and "order_id" match. */
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface Table {
  header: string[];
  /** The column names as the file writes them. */
  labels: string[];
  rows: string[][];
  /** The line number of a row in the file, for messages. */
  lineOf(i: number): number;
  /** The index of the first column whose name matches one of `names` (normalized). -1 if none. */
  col(...names: string[]): number;
}

/**
 * Reads a CSV that may have a few lines of notes above its header: the header
 * is the first row that has every one of `needed` (normalized names).
 */
export function readTable(file: UploadedFile, needed: string[], notThis: string): Table {
  const parsed = Papa.parse<string[]>(file.text.replace(/^﻿/, ""), { skipEmptyLines: "greedy" });
  const all = parsed.data;
  const at = all.findIndex((r) => {
    const h = r.map(norm);
    return needed.every((n) => h.includes(n));
  });
  if (at < 0 || at > 30) throw new AdapterInputError(`${file.name} ${notThis}`);
  const header = all[at]!.map(norm);
  return {
    header,
    labels: all[at]!.map((h) => h.trim()),
    rows: all.slice(at + 1),
    lineOf: (i) => at + i + 2,
    col: (...names) => names.map((n) => header.indexOf(norm(n))).find((i) => i >= 0) ?? -1,
  };
}

/** A cell, trimmed; "" for a column that isn't there. */
export const cell = (row: string[], i: number) => (i < 0 ? "" : (row[i] ?? "").trim());

/** An amount in minor units; blank, "--" and "N/A" are zero. */
export function money(file: UploadedFile, t: Table, i: number, raw: string, currency: string): number {
  const s = raw.replace(/^US\s*/i, "").trim();
  if (!s || /^(-+|n\/?a)$/i.test(s)) return 0;
  try {
    return parseAmount(s.replace(/,/g, ""), currency);
  } catch {
    throw new AdapterInputError(`${file.name}, line ${t.lineOf(i)}: "${raw}" isn't an amount.`);
  }
}

const DATE_FORMATS = ["yyyy-MM-dd", "M/d/yyyy", "M/d/yy", "LLL d, yyyy", "LLLL d, yyyy", "d LLL yyyy", "MMM d, yyyy h:mm:ss a", "LLL-dd-yy"];

/** A date in any of the forms these reports use, as YYYY-MM-DD. Times and zones after the date are dropped. */
export function dateOf(file: UploadedFile, t: Table, i: number, raw: string): string {
  const s = raw.trim();
  // A spreadsheet date stored as Excel's day number (1 = Jan 1, 1900, with its leap-year quirk).
  if (/^\d{5}(\.\d+)?$/.test(s)) return DateTime.fromISO("1899-12-30", { zone: "utc" }).plus({ days: Math.floor(Number(s)) }).toISODate()!;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (iso) return iso[1]!;
  const head = s.replace(/\s+(\d{1,2}:\d{2}.*)$/, "").replace(/\s+[A-Z]{2,4}$/, "");
  for (const f of DATE_FORMATS) {
    const d = DateTime.fromFormat(head, f, { zone: "utc", locale: "en-US" });
    if (d.isValid) return d.toISODate()!;
  }
  throw new AdapterInputError(`${file.name}, line ${t.lineOf(i)}: "${raw}" isn't a date this can read.`);
}

export function sameCurrency(file: UploadedFile, found: string, businessCurrency: string) {
  const c = found.trim().toUpperCase();
  if (c && c !== businessCurrency)
    throw new AdapterInputError(`${file.name} is in ${c}, but this business keeps its books in ${businessCurrency}. Bring in a report in ${businessCurrency}.`);
}

/** Short and free of anything that looks like an account number, for titles kept on a sale. */
export function clip(s: string, max: number): string | undefined {
  const v = s.replace(/\s+/g, " ").trim().replace(/\d{8,}/g, "…").slice(0, max).trim();
  return v || undefined;
}

const noon = (d: string) => `${d}T12:00:00Z`;

/** The ledger's records for one raw event. */
export function normalizeMarketEvent(e: MarketEvent): CanonicalRecord[] {
  const payoutRef = "payout" in e && e.payout ? `payout:${e.payout}` : undefined;
  const fee = (id: string, f: z.infer<typeof Fee>, paymentRef?: string): FeeDraft => ({
    type: "fee", externalId: id, occurredAt: noon(e.on), paymentRef, payoutRef, kind: f.kind, amountMinor: f.amount,
  });

  if (e.kind === "order") {
    const lines: PaymentDraft["lines"] = [];
    if (e.itemMinor > 0 || (e.shippingMinor === 0 && e.taxMinor === 0)) lines.push({ key: "item", kind: "product", amountMinor: e.itemMinor, quantity: 1 });
    if (e.shippingMinor > 0) lines.push({ key: "shipping", kind: "shipping", amountMinor: e.shippingMinor, quantity: 1 });
    if (e.taxMinor > 0) lines.push({ key: "tax", kind: "store_tax", amountMinor: e.taxMinor, quantity: 1 });
    const gross = e.itemMinor + e.shippingMinor + e.taxMinor;
    const id = `order:${e.id}`;
    const payment: PaymentDraft = {
      type: "payment", externalId: id, occurredAt: noon(e.on), status: "completed", grossMinor: gross, lines,
      tenders: [{ key: "marketplace", tender: "other", amountMinor: gross }],
      payoutRef, listing: e.title ? { title: e.title, ...(e.sku ? { sku: e.sku } : {}) } : undefined,
    };
    const fees = e.fees.filter((f) => f.amount !== 0).map((f, n) => fee(`${id}:fee:${n}`, f, id));
    if (e.taxMinor > 0) fees.push({ type: "fee", externalId: `${id}:tax`, occurredAt: noon(e.on), paymentRef: id, payoutRef, kind: "store_tax", amountMinor: e.taxMinor });
    return [payment, ...fees];
  }

  if (e.kind === "refund") {
    const orderRef = `order:${e.order}`;
    const id = `refund:${e.id}`;
    const tax = Math.min(e.taxMinor, e.amountMinor);
    const rest = e.amountMinor - tax;
    // The rest goes against the item first, then shipping; the ledger checks it fits the sale.
    const lines: RefundDraft["lines"] = [];
    if (rest > 0) lines.push({ key: "item", paymentLineKey: "item", amountMinor: rest });
    if (tax > 0) lines.push({ key: "tax", paymentLineKey: "tax", amountMinor: tax });
    const refund: RefundDraft = { type: "refund", externalId: id, paymentRef: orderRef, occurredAt: noon(e.on), amountMinor: e.amountMinor, tender: "other", lines };
    const fees: FeeDraft[] = e.fees.filter((f) => f.amount !== 0).map((f, n) => fee(`${id}:fee:${n}`, f, orderRef));
    if (tax > 0) fees.push({ type: "fee", externalId: `${id}:tax`, occurredAt: noon(e.on), paymentRef: orderRef, payoutRef, kind: "store_tax", amountMinor: -tax });
    return [refund, ...fees];
  }

  if (e.kind === "royalty") {
    const withheld = e.withheldMinor > 0 ? ` Tax withheld before paying: ${(e.withheldMinor / 100).toFixed(2)}. Your preparer may count it.` : "";
    const royalty: PaymentDraft = {
      type: "payment", externalId: `royalty:${e.id}`, occurredAt: noon(e.on), status: "completed", grossMinor: e.amountMinor,
      lines: [{ key: "royalty", kind: "royalty", amountMinor: e.amountMinor, quantity: 1 }],
      tenders: [{ key: "marketplace", tender: "other", amountMinor: e.amountMinor }],
      payoutRef, listing: { title: e.title }, review: withheld ? `${e.title}.${withheld}`.slice(0, 200) : undefined,
    };
    return [royalty];
  }
  if (e.kind === "charge") return e.fee.amount === 0 ? [] : [fee(`charge:${e.id}`, e.fee)];

  const payout: PayoutDraft = {
    type: "payout", externalId: `payout:${e.id}`, arrivalOn: e.on, status: "paid",
    grossMinor: e.amountMinor, feesMinor: 0, refundsMinor: 0, netMinor: e.amountMinor,
  };
  return [payout];
}

/**
 * A marketplace's own API, read with the owner's own app there: the owner
 * enters its keys, signs in, and each sync reads the same events the reports
 * give.
 */
export interface MarketFeed {
  setup: SourceSetup & { kind: "marketplace"; signIn: true };
  connect(business: BusinessContext, options?: ConnectOptions): Promise<ConnectResult>;
  finishConnect(params: Record<string, string>, pending: unknown, business: BusinessContext): Promise<FinishConnectResult>;
  sync(connection: Connection, cursor: unknown): Promise<{ events: MarketEvent[]; nextCursor: unknown; credentials?: unknown }>;
}

const DAY_MS = 86_400_000;

/**
 * Where a sync starts: a little before the last one ended (records can still
 * change for a few days, as a payout is assigned), but never on or before the
 * last day already brought in from the reports, so nothing comes in twice.
 * The first sync starts at the beginning of the books year.
 */
export function feedStart(settings: Record<string, unknown>, since: string | undefined, now: Date, lookbackDays: number): Date {
  const through = typeof settings.uploadedThrough === "string" && /^\d{4}-\d{2}-\d{2}$/.test(settings.uploadedThrough)
    ? new Date(Date.parse(`${settings.uploadedThrough}T00:00:00Z`) + DAY_MS) : undefined;
  const last = since ? new Date(Date.parse(since) - lookbackDays * DAY_MS) : undefined;
  const yearAgo = new Date(now.getTime() - 60 * DAY_MS);
  const first = last ?? new Date(Date.UTC(yearAgo.getUTCFullYear(), 0, 1));
  return through && through > first ? through : first;
}

/** A marketplace adapter around one report reader, and the marketplace's API when it has one. */
export function marketplaceAdapter(o: {
  key: string;
  label: string;
  description: string;
  howToDownload: string;
  read(file: UploadedFile, currency: string): MarketEvent[];
  fileTypes?: readonly string[];
  feed?: MarketFeed;
  /** The page under docs/sources/ for this marketplace. */
  docsPage?: string;
}): Adapter {
  const toRaw = (events: MarketEvent[]): RawEventInput[] => {
    const byId = new Map<string, MarketEvent>();
    for (const e of events) byId.set(externalIdOf(e), MarketEvent.parse(e));
    return [...byId.values()].sort(eventOrder).map((e) => ({ source: o.key, externalId: externalIdOf(e), payload: e }));
  };
  const feed = o.feed;
  return {
    key: o.key,
    displayName: o.label,
    docsPage: o.docsPage,
    capabilities: ["payments", "refunds", "fees", "payouts"],
    storeReports: { kind: "marketplace", asks: [], description: o.description, howToDownload: o.howToDownload, fileTypes: o.fileTypes ?? [".csv"] },
    ...(feed ? { setup: feed.setup, finishConnect: feed.finishConnect } : {}),
    async connect(business: BusinessContext, options?: ConnectOptions) {
      if (feed) return feed.connect(business, options);
      throw new AdapterInputError(`${o.label} is brought in from its reports, on the Store reports page.`);
    },
    async sync(connection: Connection, cursor: unknown) {
      if (!feed || connection.credentials === undefined || connection.credentials === null) return { events: [], nextCursor: cursor ?? null };
      const r = await feed.sync(connection, cursor);
      return { events: toRaw(r.events), nextCursor: r.nextCursor, ...(r.credentials !== undefined ? { credentials: r.credentials } : {}) };
    },
    async disconnect() {
      // Nothing is connected: the reports are files the owner brings in.
    },
    async parseFiles(files: UploadedFile[], _connection: Connection, business: BusinessContext): Promise<RawEventInput[]> {
      const raw = toRaw(files.flatMap((f) => o.read(f, business.currency)));
      if (raw.length === 0) throw new AdapterInputError(`There are no sales, fees or payouts in ${files.length === 1 ? "that file" : "those files"}.`);
      return raw;
    },
    normalize(raw: RawEvent) {
      const parsed = MarketEvent.safeParse(raw.payload);
      if (!parsed.success) throw new AdapterInputError(`This ${o.label} record couldn't be read`, z.treeifyError(parsed.error));
      return normalizeMarketEvent(parsed.data);
    },
  };
}
