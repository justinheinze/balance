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
