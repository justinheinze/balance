// Invoice arithmetic, with nothing server-side in it, so the invoice form
// can show the same totals the server will save.

export const INVOICE_LINE_KINDS = ["service", "product"] as const;
export type InvoiceLineKind = (typeof INVOICE_LINE_KINDS)[number];

/** Price times quantity, to the nearest cent (half up). Integer arithmetic only. */
export function lineAmount(quantityMilli: number, unitMinor: number): number {
  return Number((BigInt(quantityMilli) * BigInt(unitMinor) * 2n + 1000n) / 2000n);
}

/** Sales tax on the taxable part, at a rate in thousandths of a percent (8.25% = 8250), to the nearest cent. */
export function taxOn(taxableMinor: number, rateMilliPct: number): number {
  return Number((BigInt(taxableMinor) * BigInt(rateMilliPct) * 2n + 100000n) / 200000n);
}

export function totals(lines: { quantityMilli: number; unitMinor: number; taxable: boolean }[], rateMilliPct: number | null) {
  const amounts = lines.map((l) => lineAmount(l.quantityMilli, l.unitMinor));
  const subtotalMinor = amounts.reduce((s, a) => s + a, 0);
  const taxable = lines.reduce((s, l, i) => s + (l.taxable ? amounts[i]! : 0), 0);
  const taxMinor = rateMilliPct === null ? 0 : taxOn(taxable, rateMilliPct);
  return { amounts, subtotalMinor, taxMinor, totalMinor: subtotalMinor + taxMinor };
}

/** "1.5" or "2" as thousandths. Null when it isn't a quantity. */
export function parseQuantity(s: string): number | null {
  const m = /^\s*(\d{1,6})(?:\.(\d{1,3}))?\s*$/.exec(s);
  if (!m) return null;
  const v = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  return v > 0 ? v : null;
}

export function formatQuantity(milli: number): string {
  return String(Number((milli / 1000).toFixed(3)));
}

