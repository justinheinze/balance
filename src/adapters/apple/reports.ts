// Reading the App Store's monthly financial reports.
//
// One fiscal month comes as:
//   - one or more financial report files (tab-separated .txt, one per region
//     or one for all regions): a row per product, country and price, with
//     Quantity (negative for returns), Extended Partner Share (what the
//     business earns, in the region's currency), Customer Price (per unit,
//     including any tax the store collected) and Customer Currency;
//   - the payments file (financial_report.csv from Payments and Financial
//     Reports): a row per region with what the store owes in the region's
//     currency, the exchange rate it used, and the proceeds in the bank
//     account's currency. Proceeds add up to the deposit.
//
// Everything here is parsing. Amounts stay in each currency's minor units;
// normalize.ts converts and splits them.

import Papa from "papaparse";
import { DateTime } from "luxon";
import { z } from "zod";
import { AdapterInputError, type UploadedFile } from "@/core/adapter";
import { parseAmount } from "@/core/money";

const MAX_ROWS = 50_000;
const currency = z.string().regex(/^[A-Z]{3}$/);
const minor = z.number().int().refine(Number.isSafeInteger);

/** Sales or returns of one product in one currency, summed over the month's rows. */
export const Side = z.object({
  units: z.number().int(),
  /** Customer price × quantity, for rows whose customer paid in the partner share currency. */
  customer: minor,
  /** Partner share of those same rows. */
  partnerSameCurrency: minor,
  /** Partner share of rows whose customer paid in another currency (no tax split possible). */
  partnerOtherCurrency: minor,
});
export type Side = z.infer<typeof Side>;

export const ProductKind = z.enum(["digital_sale", "in_app_purchase", "subscription"]);

export const StoreMonth = z.object({
  version: z.literal(1),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  depositOn: z.iso.date(),
  depositCurrency: currency,
  commissionBps: z.number().int().min(0).max(5000),
  /** True when the payments file came with the reports. */
  hasPayments: z.boolean(),
  /** True when the month came from the automatic feed, before the deposit: depositOn is a guess. */
  depositEstimated: z.boolean().optional(),
  products: z.array(z.object({
    id: z.string().min(1).max(120),
    title: z.string().min(1).max(200),
    kind: ProductKind,
    /** The app an in-app purchase or subscription belongs to, when a sales summary named it. */
    app: z.object({ id: z.string().min(1).max(120), title: z.string().min(1).max(200) }).optional(),
    /** A subscription's length in months, when a sales summary gave it and it's more than one. */
    termMonths: z.number().int().min(2).max(60).optional(),
    byCurrency: z.array(z.object({ currency, sales: Side, returns: Side })).min(1),
  })),
  /** Per currency: what the store owes (local), and the proceeds it paid (deposit currency). */
  currencies: z.array(z.object({
    currency,
    earned: minor,
    owed: minor,
    proceeds: minor,
  })),
});
export type StoreMonth = z.infer<typeof StoreMonth>;

/** Lowercase letters and digits only, so "Extended Partner Share" and "extended_partner_share" match. */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function amount(value: string, cur: string, what: string): number {
  const v = value.trim();
  if (v === "") return 0;
  try {
    return parseAmount(v, cur);
  } catch {
    throw new AdapterInputError(`${what} "${v}" isn't an amount`);
  }
}

function date(value: string): string {
  const d = DateTime.fromFormat(value.trim(), "MM/dd/yyyy");
  if (!d.isValid) throw new AdapterInputError(`Date "${value}" isn't MM/DD/YYYY`);
  return d.toISODate()!;
}

/** The kind of sale, from the store's product type code. */
export function kindOf(productType: string): z.infer<typeof ProductKind> {
  const t = productType.trim().toUpperCase();
  if (t.startsWith("IAY") || t.startsWith("IAC")) return "subscription";
  if (t.startsWith("IA") || t.startsWith("FI")) return "in_app_purchase";
  return "digital_sale";
}

export interface ReportRow {
  start: string;
  end: string;
  productId: string;
  title: string;
  kind: z.infer<typeof ProductKind>;
  quantity: number;
  partner: number; // extended, partner currency minor units
  partnerCurrency: string;
  customer: number; // price × quantity, customer currency minor units
  customerCurrency: string;
}

export function isReportFile(text: string): boolean {
  const head = norm(text.slice(0, 2000));
  return head.includes("vendoridentifier") && head.includes("partnersharecurrency");
}

export function isPaymentsFile(text: string): boolean {
  const head = norm(text.slice(0, 2000));
  return head.includes("exchangerate") && head.includes("proceeds");
}

/** A Sales and Trends summary: it names the app each in-app purchase belongs to. */
export function isSalesSummary(text: string): boolean {
  const head = norm(text.slice(0, 2000));
  return head.includes("parentidentifier") && head.includes("sku") && !head.includes("vendoridentifier");
}

export type Parents = Map<string, { id: string; title: string }>;

/** For each in-app purchase or subscription in a sales summary: the app it belongs to. */
export function readParents(file: UploadedFile): Parents {
  const lines = file.text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const at = lines.findIndex((l) => norm(l).includes("parentidentifier"));
  const out: Parents = new Map();
  if (at < 0) return out;
  const header = lines[at]!.split("\t").map(norm);
  const [sku, title, parent] = [header.indexOf("sku"), header.indexOf("title"), header.indexOf("parentidentifier")];
  if (sku < 0 || parent < 0) return out;
  const rows = lines.slice(at + 1).map((l) => l.split("\t")).filter((r) => (r[sku] ?? "").trim());
  const titles = new Map(rows.map((r) => [r[sku]!.trim(), (title < 0 ? "" : r[title] ?? "").trim()]));
  for (const r of rows) {
    const [id, of] = [r[sku]!.trim().slice(0, 120), (r[parent] ?? "").trim().slice(0, 120)];
    if (of && of !== id) out.set(id, { id: of, title: (titles.get(of) || of).slice(0, 200) });
  }
  return out;
}

/** "1 Year" is 12, "6 Months" is 6; a month or less, or anything else, is undefined. */
function monthsOf(period: string): number | undefined {
  const m = period.trim().match(/^(\d+)\s*(year|month)s?$/i);
  if (!m) return undefined;
  const n = Number(m[1]) * (m[2]!.toLowerCase() === "year" ? 12 : 1);
  return n >= 2 && n <= 60 ? n : undefined;
}

/** For each subscription in a sales summary that runs longer than a month: its length in months. */
export function readTerms(file: UploadedFile): Map<string, number> {
  const lines = file.text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const at = lines.findIndex((l) => norm(l).includes("parentidentifier"));
  const out = new Map<string, number>();
  if (at < 0) return out;
  const header = lines[at]!.split("\t").map(norm);
  const [sku, period] = [header.indexOf("sku"), header.indexOf("period")];
  if (sku < 0 || period < 0) return out;
  for (const l of lines.slice(at + 1)) {
    const r = l.split("\t");
    const n = monthsOf(r[period] ?? "");
    if ((r[sku] ?? "").trim() && n) out.set(r[sku]!.trim().slice(0, 120), n);
  }
  return out;
}

/** A sales summary cut down to what readParents and readTerms need, small enough to keep. */
export function compactSummary(text: string): string {
  const file = { name: "summary", text };
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => norm(l).includes("parentidentifier"));
  if (at < 0) return "";
  const header = lines[at]!.split("\t").map(norm);
  const [sku, title] = [header.indexOf("sku"), header.indexOf("title")];
  const titles = new Map<string, string>();
  for (const l of lines.slice(at + 1)) {
    const r = l.split("\t");
    if ((r[sku] ?? "").trim()) titles.set(r[sku]!.trim(), (title < 0 ? "" : r[title] ?? "").trim());
  }
  const parents = readParents(file);
  const terms = readTerms(file);
  const out = ["SKU\tTitle\tParent Identifier\tPeriod"];
  for (const [id, t] of [...titles].sort()) out.push(`${id}\t${t}\t${parents.get(id)?.id ?? ""}\t${terms.has(id) ? `${terms.get(id)} Months` : ""}`);
  return out.join("\n");
}

/** Rows of one financial report file. */
export function readReport(file: UploadedFile): ReportRow[] {
  const lines = file.text.replace(/^﻿/, "").split(/\r?\n/);
  const at = lines.findIndex((l) => norm(l).includes("vendoridentifier"));
  if (at < 0) throw new AdapterInputError(`${file.name} isn't a financial report: it has no Vendor Identifier column.`);
  const header = lines[at]!.split("\t").map(norm);
  const col = (name: string, required = true) => {
    const i = header.indexOf(name);
    if (i < 0 && required) throw new AdapterInputError(`${file.name} has no "${name}" column.`);
    return i;
  };
  const c = {
    start: col("startdate"), end: col("enddate"), id: col("vendoridentifier"), qty: col("quantity"),
    share: col("partnershare"), ext: col("extendedpartnershare", false), shareCur: col("partnersharecurrency"),
    price: col("customerprice"), priceCur: col("customercurrency"), title: col("title"), type: col("producttypeidentifier"),
  };
  const rows: ReportRow[] = [];
  for (let n = at + 1; n < lines.length; n++) {
    const line = lines[n]!;
    if (line.trim() === "") continue;
    const cells = line.split("\t");
    // Footer rows: Total_Rows, Total_Amount, Total_Units, or a country summary.
    if (/^total/i.test(cells[0]!.trim()) || cells.length < header.length - 2) continue;
    const at = (i: number) => (i >= 0 ? (cells[i] ?? "").trim() : "");
    const quantity = Number(at(c.qty));
    if (!Number.isInteger(quantity)) throw new AdapterInputError(`${file.name}, line ${n + 1}: quantity "${at(c.qty)}" isn't a whole number`);
    const partnerCurrency = at(c.shareCur).toUpperCase();
    const customerCurrency = at(c.priceCur).toUpperCase();
    if (!currency.safeParse(partnerCurrency).success || !currency.safeParse(customerCurrency).success)
      throw new AdapterInputError(`${file.name}, line ${n + 1}: currency codes are missing`);
    const partner = c.ext >= 0 && at(c.ext) !== ""
      ? amount(at(c.ext), partnerCurrency, "Extended Partner Share")
      : amount(at(c.share), partnerCurrency, "Partner Share") * quantity;
    const id = at(c.id);
    if (!id) throw new AdapterInputError(`${file.name}, line ${n + 1}: no Vendor Identifier`);
    rows.push({
      start: date(at(c.start)), end: date(at(c.end)), productId: id.slice(0, 120), title: (at(c.title) || id).slice(0, 200),
      kind: kindOf(at(c.type)), quantity, partner, partnerCurrency,
      customer: amount(at(c.price), customerCurrency, "Customer Price") * quantity, customerCurrency,
    });
    if (rows.length > MAX_ROWS) throw new AdapterInputError(`${file.name} has more than ${MAX_ROWS} rows.`);
  }
  return rows;
}

export interface PaymentsRow {
  currency: string;
  earned: number;
  owed: number;
  proceeds: number;
  bankCurrency: string;
}

/** Region rows of the payments file. */
export function readPayments(file: UploadedFile): PaymentsRow[] {
  const parsed = Papa.parse<string[]>(file.text.replace(/^﻿/, ""), { skipEmptyLines: true });
  const table = parsed.data;
  const at = table.findIndex((r) => r.some((cell) => norm(cell) === "exchangerate"));
  if (at < 0) throw new AdapterInputError(`${file.name} isn't a payments file: it has no Exchange Rate column.`);
  const header = table[at]!.map(norm);
  const col = (...names: string[]) => {
    const i = header.findIndex((h) => names.includes(h));
    if (i < 0) throw new AdapterInputError(`${file.name} has no "${names[0]}" column.`);
    return i;
  };
  const c = {
    region: col("countryorregioncurrency", "regioncurrency", "region"),
    earned: col("earned"), owed: col("totalowed"), proceeds: col("proceeds"), bank: col("bankaccountcurrency"),
  };
  const out: PaymentsRow[] = [];
  for (const r of table.slice(at + 1)) {
    const cur = /\(([A-Z]{3})\)\s*$/.exec((r[c.region] ?? "").trim())?.[1];
    if (!cur) continue; // totals and the "paid to" line
    const bankCurrency = (r[c.bank] ?? "").trim().toUpperCase();
    if (!currency.safeParse(bankCurrency).success) throw new AdapterInputError(`${file.name}: no bank account currency for ${cur}`);
    out.push({
      currency: cur,
      earned: amount(r[c.earned] ?? "", cur, "Earned"),
      owed: amount(r[c.owed] ?? "", cur, "Total Owed"),
      proceeds: amount(r[c.proceeds] ?? "", bankCurrency, "Proceeds"),
      bankCurrency,
    });
  }
  if (out.length === 0) throw new AdapterInputError(`${file.name} lists no regions.`);
  return out;
}

const emptySide = (): Side => ({ units: 0, customer: 0, partnerSameCurrency: 0, partnerOtherCurrency: 0 });

/** Puts one month's files together. Refuses files from different months or a deposit in another currency. */
export function buildMonth(
  files: UploadedFile[],
  opts: { businessCurrency: string; commissionBps: number; depositOn: string; depositEstimated?: boolean },
): StoreMonth {
  const reports = files.filter((f) => isReportFile(f.text));
  const summaries = files.filter((f) => !isReportFile(f.text) && isSalesSummary(f.text));
  const payments = files.filter((f) => !isReportFile(f.text) && !summaries.includes(f) && isPaymentsFile(f.text));
  const unknown = files.filter((f) => !reports.includes(f) && !payments.includes(f) && !summaries.includes(f));
  if (unknown.length) throw new AdapterInputError(`${unknown.map((f) => f.name).join(", ")} isn't a financial report or the payments file.`);
  if (reports.length === 0) throw new AdapterInputError("Add the month's financial report files too, not only the payments file.");
  if (payments.length > 1) throw new AdapterInputError("Add one payments file per month.");

  const rows = reports.flatMap(readReport);
  if (rows.length === 0) throw new AdapterInputError("The financial reports have no sales in them.");
  const periods = new Set(rows.map((r) => `${r.start}..${r.end}`));
  if (periods.size > 1) throw new AdapterInputError("These reports cover more than one month. Bring in one month at a time.");
  const [periodStart, periodEnd] = [...periods][0]!.split("..") as [string, string];

  const products = new Map<string, StoreMonth["products"][number]>();
  for (const r of rows) {
    let p = products.get(r.productId);
    if (!p) products.set(r.productId, (p = { id: r.productId, title: r.title, kind: r.kind, byCurrency: [] }));
    let b = p.byCurrency.find((x) => x.currency === r.partnerCurrency);
    if (!b) p.byCurrency.push((b = { currency: r.partnerCurrency, sales: emptySide(), returns: emptySide() }));
    const side = r.quantity < 0 || r.partner < 0 ? b.returns : b.sales;
    side.units += r.quantity;
    if (r.customerCurrency === r.partnerCurrency) {
      side.customer += r.customer;
      side.partnerSameCurrency += r.partner;
    } else side.partnerOtherCurrency += r.partner;
  }

  // An in-app purchase goes under its app when a sales summary came along.
  for (const f of summaries) {
    for (const [id, app] of readParents(f)) {
      const p = products.get(id);
      if (p && !p.app) p.app = app;
    }
    for (const [id, months] of readTerms(f)) {
      const p = products.get(id);
      if (p && p.kind === "subscription") p.termMonths = months;
    }
  }

  const earnedByCurrency = new Map<string, number>();
  for (const r of rows) earnedByCurrency.set(r.partnerCurrency, (earnedByCurrency.get(r.partnerCurrency) ?? 0) + r.partner);

  let currencies: StoreMonth["currencies"];
  if (payments.length) {
    const regions = readPayments(payments[0]!);
    const bank = new Set(regions.map((r) => r.bankCurrency));
    if (bank.size > 1 || !bank.has(opts.businessCurrency))
      throw new AdapterInputError(`The store paid in ${[...bank].join(", ")}, but this business keeps its books in ${opts.businessCurrency}.`);
    const byCur = new Map<string, StoreMonth["currencies"][number]>();
    for (const r of regions) {
      const c = byCur.get(r.currency) ?? { currency: r.currency, earned: 0, owed: 0, proceeds: 0 };
      c.earned += r.earned;
      c.owed += r.owed;
      c.proceeds += r.proceeds;
      byCur.set(r.currency, c);
    }
    for (const cur of earnedByCurrency.keys())
      if (!byCur.has(cur)) throw new AdapterInputError(`The reports have sales in ${cur}, but the payments file doesn't. Check both are for the same month.`);
    currencies = [...byCur.values()];
  } else {
    const foreign = [...earnedByCurrency.keys()].filter((c) => c !== opts.businessCurrency);
    if (foreign.length)
      throw new AdapterInputError(`Some sales are in ${foreign.join(", ")}. Add the month's payments file, which has the exchange rates the store used.`);
    currencies = [...earnedByCurrency].map(([cur, v]) => ({ currency: cur, earned: v, owed: v, proceeds: v }));
  }

  return StoreMonth.parse({
    version: 1, periodStart, periodEnd, depositOn: opts.depositOn, depositCurrency: opts.businessCurrency,
    commissionBps: opts.commissionBps, hasPayments: payments.length > 0,
    ...(opts.depositEstimated ? { depositEstimated: true } : {}),
    products: [...products.values()].sort((a, b) => a.id.localeCompare(b.id)),
    currencies: currencies.sort((a, b) => a.currency.localeCompare(b.currency)),
  });
}
