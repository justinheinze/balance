// Money is integer minor units (cents for USD) plus a currency code.
// Amounts are plain JS integers: safe up to about 90 trillion dollars, and
// checked with Number.isSafeInteger wherever they are created. No floats are
// ever used to compute money; decimal strings are parsed digit by digit.

const MINOR_DIGITS: Record<string, number> = { JPY: 0, KRW: 0, BHD: 3, KWD: 3 };

export function minorDigits(currency: string): number {
  return MINOR_DIGITS[currency] ?? 2;
}

export class MoneyParseError extends Error {}

/**
 * Parses a human or export-formatted amount into minor units.
 * Accepts "1234.5", "$1,234.56", "-12.00", "-$12", "(12.00)", "12.00-", "USD 5".
 * Comma decimals ("12,50") only when decimalSeparator is ",", which the CSV
 * column mapper asks for, because "1,250" is otherwise ambiguous.
 */
export function parseAmount(
  input: string,
  currency: string,
  opts: { decimalSeparator?: "." | "," } = {},
): number {
  const dec = opts.decimalSeparator ?? ".";
  const symbols = /^[A-Za-z$\u20AC\u00A3\u00A5]+|[A-Za-z$\u20AC\u00A3\u00A5]+$/g;
  let s = input.replace(/\s+/g, "");
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  s = s.replace(symbols, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  s = s.replace(symbols, "");

  const shape =
    dec === "."
      ? /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$|^\.(\d+)$/
      : /^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$|^,(\d+)$/;
  const m = shape.exec(s);
  if (!m) throw new MoneyParseError(`Not an amount: ${JSON.stringify(input)}`);
  const frac = m[1] ?? m[2] ?? "";
  const whole = (m[2] !== undefined ? "0" : s.split(dec)[0]!).replace(/[.,]/g, "");

  const digits = minorDigits(currency);
  if (frac.length > digits && /[1-9]/.test(frac.slice(digits))) {
    // Never round money silently.
    throw new MoneyParseError(`More than ${digits} decimal places: ${JSON.stringify(input)}`);
  }
  const value = Number(whole + frac.slice(0, digits).padEnd(digits, "0"));
  if (!Number.isSafeInteger(value)) throw new MoneyParseError(`Amount too large: ${input}`);
  return negative && value !== 0 ? -value : value;
}

/** Formats minor units for display, e.g. 123456 USD -> "$1,234.56". */
export function formatMoney(minor: number, currency: string, locale = "en-US"): string {
  const digits = minorDigits(currency);
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(minor / 10 ** digits);
}

export function sum(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    total += v;
    if (!Number.isSafeInteger(total)) throw new RangeError("Money total overflow");
  }
  return total;
}

/**
 * Splits `target` across parts in proportion to `weights`, in whole minor
 * units, so the parts always add up to exactly `target` (largest remainder,
 * ties to the earlier part). Integer arithmetic only. Weights may be
 * negative (a discount line) but must not sum to zero.
 */
export function allocate(weights: number[], target: number): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  if (weights.length === 0) return [];
  if (total === 0) throw new Error("can't allocate across weights that sum to zero");
  const T = BigInt(total);
  const sign = T < 0n ? -1n : 1n;
  const parts = weights.map((w, i) => {
    const num = BigInt(w) * BigInt(target) * sign;
    const den = T * sign; // positive
    let q = num / den;
    let r = num % den;
    if (r < 0n) { q -= 1n; r += den; } // floor toward minus infinity
    return { i, q, r };
  });
  let short = BigInt(target) - parts.reduce((s, p) => s + p.q, 0n);
  const order = [...parts].sort((a, b) => (b.r > a.r ? 1 : b.r < a.r ? -1 : a.i - b.i));
  for (const p of order) {
    if (short <= 0n) break;
    p.q += 1n;
    short -= 1n;
  }
  return parts.map((p) => Number(p.q));
}
