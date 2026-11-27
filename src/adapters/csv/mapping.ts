// A saved column mapping for one kind of CSV export. Stored on the CSV
// connection's settings, so every file uploaded through that connection is
// read the same way, and fixing the mapping + replaying fixes past imports.

import { z } from "zod";
import { LINE_KINDS, Tender } from "@/core/canonical";

const column = z.string().min(1);
const base = {
  dateFormat: z.enum(["YYYY-MM-DD", "MM/DD/YYYY", "DD/MM/YYYY", "M/D/YYYY", "D/M/YYYY"]),
  decimalSeparator: z.enum([".", ","]).default("."),
};

export const PaymentsMapping = z.object({
  target: z.literal("payments"),
  ...base,
  columns: z.object({
    id: column.optional(),
    date: column,
    time: column.optional(),
    client: column.optional(),
    // One column per line kind present in the export. Discounts may be
    // exported as positive or negative; they are always stored negative.
    lines: z.partialRecord(z.enum(LINE_KINDS), column).refine((l) => Object.keys(l).length > 0, "map at least one amount column"),
    gross: column.optional(), // if mapped, must equal the sum of the line columns
    fee: column.optional(),
    tender: column.optional(),
    cardLastFour: column.optional(),
    payoutId: column.optional(),
  }),
  tenderValues: z.record(z.string(), Tender).default({}),
  defaultTender: Tender.default("card"),
});

export const PayoutsMapping = z.object({
  target: z.literal("payouts"),
  ...base,
  destinationAccountId: z.uuid().optional(),
  columns: z.object({
    id: column,
    date: column,
    gross: column,
    fees: column,
    refunds: column.optional(),
    net: column,
  }),
});

export const BankMapping = z.object({
  target: z.literal("bank_transactions"),
  ...base,
  accountId: z.uuid(),
  columns: z.union([
    z.object({ id: column.optional(), date: column, description: column, amount: column }),
    z.object({ id: column.optional(), date: column, description: column, debit: column, credit: column }),
  ]),
  // Some banks export money out as positive numbers in a single column.
  amountSign: z.enum(["positive_is_money_in", "positive_is_money_out"]).default("positive_is_money_in"),
});

export const CsvMapping = z.discriminatedUnion("target", [PaymentsMapping, PayoutsMapping, BankMapping]);
export type CsvMapping = z.input<typeof CsvMapping>;
export type ParsedMapping = z.output<typeof CsvMapping>;

/** Every column name the mapping reads, for checking a file's header row. */
export function mappedColumns(m: ParsedMapping): string[] {
  const cols: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") cols.push(v);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(m.columns);
  return [...new Set(cols)];
}

/** Columns whose values are dates, times or amounts (never masked). */
export function structuredColumns(m: ParsedMapping): Set<string> {
  const c = m.columns as Record<string, unknown>;
  const free = new Set(["client", "description"]);
  const out = new Set<string>();
  for (const [k, v] of Object.entries(c)) {
    if (free.has(k)) continue;
    if (typeof v === "string") out.add(v);
    else if (v && typeof v === "object") Object.values(v as Record<string, string>).forEach((x) => out.add(x));
  }
  return out;
}
