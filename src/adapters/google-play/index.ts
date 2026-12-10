// App store adapter (Google Play): one month at a time, from the month's
// earnings report (Play Console, Download reports, Financial).
//
// The report has a row for every charge, the tax Google collected and paid,
// its service fee, and the refunds of each, already converted to the
// currency Google pays out in. Their sum is the month's payout.
//
// parseFiles() adds the rows up by product and keeps only that (never the
// order ids, the buyer's country, state, postcode or device), one raw event
// per month, so bringing the same month in twice adds nothing. normalize()
// turns it into a payment per product, its refunds, Google's fee and the tax
// it kept, and the payout. Google pays around the 15th of the next month, so
// the payout's date is a guess until it is matched to its bank line.
//
// An in-app product or subscription goes under its app (the package it was
// sold in), named after the paid app when there is one.

import Papa from "papaparse";
import { DateTime } from "luxon";
import { z } from "zod";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput, UploadedFile } from "@/core/adapter";
import { AdapterInputError } from "@/core/adapter";
import type { CanonicalRecord, FeeDraft, PaymentDraft, PayoutDraft, RefundDraft } from "@/core/canonical";
import { parseAmount } from "@/core/money";

const KEY = "google_play";
const LABEL = "Google Play";
const MAX_ROWS = 500_000;
/** Google pays the month's earnings around the 15th of the month after. */
const PAYOUT_DAY = 15;

const int = z.number().int();
const Kind = z.enum(["digital_sale", "in_app_purchase", "subscription"]);
export const PlayMonth = z.object({
  version: z.literal(1),
  /** The month the earnings are for, YYYY-MM. */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  products: z.array(z.object({
    key: z.string().min(1).max(200),
    title: z.string().min(1).max(200),
    kind: Kind,
    /** The app the product is sold in, for anything but the paid app itself. */
    app: z.object({ key: z.string().min(1).max(200), title: z.string().min(1).max(200) }).optional(),
    // All in minor units of the payout currency, zero or more.
    charged: int.min(0),
    refunded: int.min(0),
    taxKept: int.min(0),
    taxBack: int.min(0),
    fee: int.min(0),
    feeBack: int.min(0),
  })),
  /** Rows that are none of the above (an adjustment, a chargeback fee), added up by type. Signed. */
  other: z.array(z.object({ type: z.string().min(1).max(60), amount: int })),
});
export type PlayMonth = z.infer<typeof PlayMonth>;

/** Lowercase letters and digits only, so "SKU ID" and "Sku Id" match. */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

interface Row {
  month: string;
  type: string;
  title: string;
  pkg: string;
  productType: string;
  sku: string;
  amount: number;
}

function kindOf(productType: string): z.infer<typeof Kind> {
  const t = norm(productType);
  if (t.includes("subscription")) return "subscription";
  if (t.includes("paidapp") || t === "0") return "digital_sale";
  return "in_app_purchase";
}

/** Rows of one earnings report, in the payout currency. */
function readEarnings(file: UploadedFile, businessCurrency: string): Row[] {
  const parsed = Papa.parse<string[]>(file.text.replace(/^﻿/, ""), { skipEmptyLines: true });
  const table = parsed.data;
  const header = (table[0] ?? []).map(norm);
  const col = (...names: string[]) => names.map((n) => header.indexOf(n)).find((i) => i >= 0) ?? -1;
  const c = {
    date: col("transactiondate"), type: col("transactiontype"), title: col("producttitle"), pkg: col("packageid", "productid"),
    productType: col("producttype"), sku: col("skuid"), currency: col("merchantcurrency"), amount: col("amountmerchantcurrency"),
  };
  if (c.type < 0 || c.amount < 0 || c.currency < 0 || c.date < 0)
    throw new AdapterInputError(`${file.name} isn't a ${LABEL} earnings report. In Play Console, open Download reports, then Financial, and download the month's earnings report.`);
  if (table.length - 1 > MAX_ROWS) throw new AdapterInputError(`${file.name} has too many rows to bring in at once.`);
  const rows: Row[] = [];
  for (let n = 1; n < table.length; n++) {
    const r = table[n]!;
    const at = (i: number) => (i < 0 ? "" : (r[i] ?? "").trim());
    const type = at(c.type);
    if (!type) continue;
    const currency = at(c.currency).toUpperCase();
    if (currency !== businessCurrency)
      throw new AdapterInputError(`${file.name} is paid out in ${currency || "another currency"}, but this business keeps its books in ${businessCurrency}.`);
    const day = DateTime.fromFormat(at(c.date), "LLL d, yyyy", { zone: "utc" });
    if (!day.isValid) throw new AdapterInputError(`${file.name}, line ${n + 1}: the date "${at(c.date)}" isn't like Nov 30, 2026.`);
    let amount: number;
    try {
      amount = parseAmount(at(c.amount), currency);
    } catch {
      throw new AdapterInputError(`${file.name}, line ${n + 1}: "${at(c.amount)}" isn't an amount.`);
    }
    rows.push({ month: day.toFormat("yyyy-MM"), type, title: at(c.title), pkg: at(c.pkg), productType: at(c.productType), sku: at(c.sku), amount });
  }
  return rows;
}

/** The month a file is for: the one most of its rows fall in (a few rows can carry the next month's date). */
function monthOf(rows: Row[]): string {
  const count = new Map<string, number>();
  for (const r of rows) count.set(r.month, (count.get(r.month) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
}

function buildMonth(month: string, rows: Row[], currency: string): PlayMonth {
  type P = PlayMonth["products"][number];
  const products = new Map<string, P>();
  const other = new Map<string, number>();
  // A paid app names its package; in-app products are filed under it.
  const appTitle = new Map<string, string>();
  for (const r of rows) if (r.pkg && kindOf(r.productType) === "digital_sale" && r.title) appTitle.set(r.pkg, r.title);

  for (const r of rows) {
    const t = norm(r.type);
    const what = t.startsWith("charge") ? (t.includes("refund") ? "refund" : "charge") : t.startsWith("tax") ? "tax" : t.startsWith("googlefee") ? "fee" : null;
    if (!what || !r.pkg) {
      other.set(r.type, (other.get(r.type) ?? 0) + r.amount);
      continue;
    }
    const kind = kindOf(r.productType);
    const key = (kind === "digital_sale" || !r.sku || r.sku === r.pkg ? r.pkg : `${r.pkg}:${r.sku}`).slice(0, 200);
    let p = products.get(key);
    if (!p) {
      p = { key, title: (r.title || r.sku || r.pkg).slice(0, 200), kind, charged: 0, refunded: 0, taxKept: 0, taxBack: 0, fee: 0, feeBack: 0 };
      if (key !== r.pkg) p.app = { key: r.pkg.slice(0, 200), title: (appTitle.get(r.pkg) ?? r.pkg).slice(0, 200) };
      products.set(key, p);
    }
    // By sign: a charge adds, its refund takes away; tax and fees are taken on a sale and given back on a refund.
    if (what === "charge" || what === "refund") {
      if (r.amount >= 0) p.charged += r.amount;
      else p.refunded += -r.amount;
    } else if (what === "tax") {
      if (r.amount <= 0) p.taxKept += -r.amount;
      else p.taxBack += r.amount;
    } else if (r.amount <= 0) p.fee += -r.amount;
    else p.feeBack += r.amount;
  }
  return PlayMonth.parse({
    version: 1, month, currency,
    products: [...products.values()].sort((a, b) => a.key.localeCompare(b.key)),
    other: [...other].filter(([, v]) => v !== 0).map(([type, amount]) => ({ type: type.slice(0, 60), amount })).sort((a, b) => a.type.localeCompare(b.type)),
  });
}

export function normalizePlayMonth(m: PlayMonth): CanonicalRecord[] {
  const end = DateTime.fromFormat(m.month, "yyyy-MM", { zone: "utc" }).endOf("month");
  const at = `${end.toISODate()}T12:00:00Z`;
  const deposit = `${m.month}:deposit`;
  const reviews: string[] = [];
  const payments: PaymentDraft[] = [];
  const refunds: RefundDraft[] = [];
  const fees: FeeDraft[] = [];

  for (const p of m.products) {
    if (p.charged <= 0) continue;
    const tax = Math.min(p.taxKept, p.charged - 1);
    const lines: PaymentDraft["lines"] = [{ key: "sale", kind: p.kind, amountMinor: p.charged - tax, quantity: 1 }];
    if (tax > 0) lines.push({ key: "store_tax", kind: "store_tax", amountMinor: tax, quantity: 1 });
    payments.push({
      type: "payment", externalId: `${m.month}:sales:${p.key}`, occurredAt: at, status: "completed", soldForYou: true,
      product: { key: p.key, title: p.title, ...(p.app ? { app: p.app } : {}) },
      grossMinor: p.charged, lines, tenders: [{ key: "store", tender: "other", amountMinor: p.charged }], payoutRef: deposit,
    });
  }
  const largest = [...payments].sort((a, b) => b.grossMinor - a.grossMinor)[0];
  let unplaced = 0;

  for (const p of m.products) {
    const own = payments.find((x) => x.externalId === `${m.month}:sales:${p.key}`);
    const target = own ?? largest;
    if (p.refunded > 0) {
      // A refund can't be more than the sale it goes against; the rest stays in the payout total.
      const amount = target ? Math.min(p.refunded, target.grossMinor - refunds.filter((r) => r.paymentRef === target.externalId).reduce((t, r) => t + r.amountMinor, 0)) : 0;
      if (amount > 0 && target) {
        const taxLine = target.lines.find((l) => l.kind === "store_tax")?.amountMinor ?? 0;
        const taxBack = Math.min(p.taxBack, taxLine, amount);
        const lines: RefundDraft["lines"] = [];
        if (amount - taxBack !== 0) lines.push({ key: "sale", paymentLineKey: "sale", amountMinor: amount - taxBack });
        if (taxBack !== 0) lines.push({ key: "store_tax", paymentLineKey: "store_tax", amountMinor: taxBack });
        refunds.push({
          type: "refund", externalId: `${m.month}:refunds:${p.key}`, paymentRef: target.externalId, occurredAt: at, amountMinor: amount, tender: "other", lines,
          review: own ? undefined : `Refunds of ${p.title}, which had no sales this month`.slice(0, 200),
        });
      }
      unplaced += p.refunded - amount;
    }
    const ref = target?.externalId;
    const fee = p.fee - p.feeBack;
    const storeTax = p.taxKept - p.taxBack;
    if (fee !== 0)
      fees.push({ type: "fee", externalId: `${m.month}:fee:${p.key}`, occurredAt: at, paymentRef: ref, payoutRef: deposit, kind: "store_commission", amountMinor: fee });
    if (storeTax !== 0)
      fees.push({ type: "fee", externalId: `${m.month}:store_tax:${p.key}`, occurredAt: at, paymentRef: ref, payoutRef: deposit, kind: "store_tax", amountMinor: storeTax });
  }

  // Adjustments, chargeback fees and refunds with no sale to go against: what they took from the payout.
  const otherTotal = m.other.reduce((t, o) => t + o.amount, 0);
  if (otherTotal !== 0 || unplaced !== 0) {
    fees.push({ type: "fee", externalId: `${m.month}:adjustments`, occurredAt: at, payoutRef: deposit, kind: "store_commission", amountMinor: unplaced - otherTotal });
    if (m.other.length) reviews.push(`${LABEL}'s report has ${m.other.map((o) => o.type.toLowerCase()).join(", ").slice(0, 80)}, recorded as a fee. Ask your preparer if it belongs elsewhere.`);
    if (unplaced !== 0) reviews.push("Some refunds had no sale this month to go against; they're in the fee total.");
  }
  reviews.push(`${LABEL} pays around the 15th, so this date is a guess. Match it to the bank line when it arrives.`);

  const gross = payments.reduce((t, p) => t + p.grossMinor, 0);
  const refunded = refunds.reduce((t, r) => t + r.amountMinor, 0);
  const feeTotal = fees.reduce((t, f) => t + f.amountMinor, 0);
  const payout: PayoutDraft = {
    type: "payout", externalId: deposit, arrivalOn: end.plus({ days: PAYOUT_DAY }).toISODate()!, status: "paid", soldForYou: true,
    grossMinor: gross, feesMinor: feeTotal, refundsMinor: refunded, netMinor: gross - feeTotal - refunded,
    itemRefs: { payments: payments.map((p) => p.externalId), refunds: refunds.map((r) => r.externalId), fees: fees.map((f) => f.externalId) },
    review: reviews.join(" ").slice(0, 200),
  };
  return [...payments, ...refunds, ...fees, payout];
}

export const googlePlayAdapter: Adapter = {
  key: KEY,
  displayName: LABEL,
  docsPage: "google-play",
  capabilities: ["payments", "refunds", "fees", "payouts"],
  storeReports: {
    kind: "app_store",
    asks: [],
    description: "Import each month's earnings report from Play Console: every sale, the tax and fee Google kept, and the payout.",
    howToDownload:
      "In Play Console, open Download reports, then Financial. Under Earnings reports, download the month (a .zip with one .csv). " +
      "Bring it in as it is. The report for a month is ready by about the 5th of the next one.",
    fileTypes: [".csv", ".zip"],
  },

  async connect() {
    throw new AdapterInputError(`${LABEL} is brought in from its monthly earnings report, on the Store reports page.`);
  },

  async sync() {
    return { events: [], nextCursor: null };
  },

  async disconnect() {
    // Nothing is connected: the reports are files the owner brings in.
  },

  async parseFiles(files: UploadedFile[], _connection: Connection, business: BusinessContext): Promise<RawEventInput[]> {
    const byMonth = new Map<string, Row[]>();
    for (const f of files) {
      const rows = readEarnings(f, business.currency);
      if (rows.length === 0) continue;
      const month = monthOf(rows);
      byMonth.set(month, [...(byMonth.get(month) ?? []), ...rows]);
    }
    if (byMonth.size === 0) throw new AdapterInputError("The earnings report has no rows in it.");
    return [...byMonth].sort((a, b) => a[0].localeCompare(b[0])).map(([month, rows]) => ({
      source: KEY, externalId: `month:${month}`, payload: buildMonth(month, rows, business.currency),
    }));
  },

  normalize(raw: RawEvent) {
    const parsed = PlayMonth.safeParse(raw.payload);
    if (!parsed.success) throw new AdapterInputError("This store month couldn't be read", z.treeifyError(parsed.error));
    return normalizePlayMonth(parsed.data);
  },
};
