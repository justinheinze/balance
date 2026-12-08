// One store month as ledger records.
//
// For each product: one payment for the month's sales (what customers paid,
// including the tax the store collected), a refund for its returns, a fee for
// the store's commission and a fee for the tax the store kept to pay itself.
// One payout for the deposit lists them all.
//
// Splitting tax from commission: the reports give what customers paid (C)
// and what the business earned (P), but not the tax. With the commission
// rate r, the price before tax is P / (1 - r), so tax = C - P / (1 - r) and
// commission = P / (1 - r) - P. When a row's customer paid in another
// currency than the business is paid in, C isn't comparable, so the price is
// taken as P / (1 - r) and no tax is split out.
//
// Converting: every amount in a currency is multiplied by that currency's
// proceeds / owed from the payments file, so each region's earnings convert
// to exactly the proceeds the store paid. Whatever is left between the
// earnings and the deposit (tax the store withheld, an adjustment, or cents
// of rounding) becomes one more fee, so the payout always ties to the bank.
//
// Integer arithmetic only: products of amounts go through BigInt.

import type { CanonicalRecord, FeeDraft, PaymentDraft, PayoutDraft, RefundDraft } from "@/core/canonical";
import type { Side, StoreMonth } from "./reports";

/** round(a × b / c), halves away from zero. */
export function mulDiv(a: number, b: number, c: number): number {
  if (c === 0) throw new Error("division by zero");
  const n = BigInt(a) * BigInt(b);
  const d = BigInt(c);
  const neg = (n < 0n) !== (d < 0n);
  const [an, ad] = [n < 0n ? -n : n, d < 0n ? -d : d];
  const q = (an * 2n + ad) / (ad * 2n);
  return Number(neg ? -q : q);
}

interface Usd { gross: number; tax: number; partner: number }

/** Customer price, store tax and earnings of one side, in local minor units. */
function split(s: Side, bps: number): Usd {
  const keep = 10_000 - bps;
  const pretaxSame = mulDiv(s.partnerSameCurrency, 10_000, keep);
  const pretaxOther = mulDiv(s.partnerOtherCurrency, 10_000, keep);
  // A lower rate than the one given (a subscriber's second year) can make the
  // price before tax come out above what the customer paid: no tax then.
  const sign = s.partnerSameCurrency < 0 || s.customer < 0 ? -1 : 1;
  const tax = sign * Math.max(0, sign * (s.customer - pretaxSame));
  const gross = (sign * s.customer >= sign * pretaxSame ? s.customer : pretaxSame) + pretaxOther;
  return { gross, tax, partner: s.partnerSameCurrency + s.partnerOtherCurrency };
}

const at = (date: string) => `${date}T12:00:00Z`;

export function normalizeStoreMonth(m: StoreMonth, label: string): CanonicalRecord[] {
  const key = m.periodEnd;
  const rate = new Map(m.currencies.map((c) => [c.currency, c]));
  const convert = (cur: string, v: number) => {
    const c = rate.get(cur)!;
    return c.owed === 0 ? (c.earned === 0 ? v : mulDiv(v, c.proceeds, c.earned)) : mulDiv(v, c.proceeds, c.owed);
  };
  const deposit = m.currencies.reduce((t, c) => t + c.proceeds, 0);
  const reviews: string[] = [];

  const items = m.products.map((p) => {
    const sum = (side: "sales" | "returns") =>
      p.byCurrency.reduce<Usd>((t, b) => {
        const s = split(b[side], m.commissionBps);
        return { gross: t.gross + convert(b.currency, s.gross), tax: t.tax + convert(b.currency, s.tax), partner: t.partner + convert(b.currency, s.partner) };
      }, { gross: 0, tax: 0, partner: 0 });
    const s = sum("sales");
    const r = sum("returns"); // negative amounts
    return { p, s, r: { gross: -r.gross, tax: -r.tax, partner: -r.partner } };
  });
  if (m.products.some((p) => p.byCurrency.some((b) => b.sales.partnerOtherCurrency !== 0 || b.returns.partnerOtherCurrency !== 0)))
    reviews.push("Some customers paid in a currency other than the one the store paid out in, so the tax on those sales couldn't be split from the commission.");

  const payments: PaymentDraft[] = [];
  const refunds: RefundDraft[] = [];
  const fees: FeeDraft[] = [];
  for (const { p, s } of items) {
    if (s.gross <= 0) continue;
    const lines: PaymentDraft["lines"] = [{ key: "sale", kind: p.kind, amountMinor: s.gross - s.tax, quantity: 1, ...(p.termMonths ? { termMonths: p.termMonths } : {}) }];
    if (s.tax > 0) lines.push({ key: "store_tax", kind: "store_tax", amountMinor: s.tax, quantity: 1 });
    payments.push({
      type: "payment", externalId: `${key}:sales:${p.id}`, occurredAt: at(m.periodEnd), status: "completed", soldForYou: true,
      product: { key: p.id, title: p.title, ...(p.app ? { app: { key: p.app.id, title: p.app.title } } : {}) },
      grossMinor: s.gross, lines, tenders: [{ key: "store", tender: "other", amountMinor: s.gross }], payoutRef: `${key}:deposit`,
    });
  }
  const largest = [...payments].sort((a, b) => b.grossMinor - a.grossMinor)[0];

  for (const { p, s, r } of items) {
    const own = payments.find((x) => x.externalId === `${key}:sales:${p.id}`);
    const target = own ?? largest;
    if (r.gross > 0) {
      if (!target) reviews.push(`${r.gross} in returns of ${p.title} had no sale this month to go against; they're in the deposit total only.`);
      else {
        const taxLine = target.lines.find((l) => l.kind === "store_tax")?.amountMinor ?? 0;
        const taxBack = Math.min(r.tax, taxLine);
        const lines: RefundDraft["lines"] = [];
        if (r.gross - taxBack !== 0) lines.push({ key: "sale", paymentLineKey: "sale", amountMinor: r.gross - taxBack });
        if (taxBack !== 0) lines.push({ key: "store_tax", paymentLineKey: "store_tax", amountMinor: taxBack });
        refunds.push({
          type: "refund", externalId: `${key}:returns:${p.id}`, paymentRef: target.externalId, occurredAt: at(m.periodEnd),
          amountMinor: r.gross, tender: "other", lines,
          review: own ? undefined : `Returns of ${p.title}, which had no sales this month`.slice(0, 200),
        });
      }
    }
    const ref = target?.externalId;
    const commission = (s.gross - s.tax - s.partner) - (r.gross - r.tax - r.partner);
    const storeTax = s.tax - r.tax;
    if (commission !== 0)
      fees.push({ type: "fee", externalId: `${key}:commission:${p.id}`, occurredAt: at(m.periodEnd), paymentRef: ref, payoutRef: `${key}:deposit`, kind: "store_commission", amountMinor: commission });
    if (storeTax !== 0)
      fees.push({ type: "fee", externalId: `${key}:store_tax:${p.id}`, occurredAt: at(m.periodEnd), paymentRef: ref, payoutRef: `${key}:deposit`, kind: "store_tax", amountMinor: storeTax });
  }

  // What the store kept or added beyond the commission: withheld tax,
  // adjustments, or cents of rounding from converting product by product.
  const earned = items.reduce((t, { s, r }) => t + s.partner - r.partner, 0);
  const rest = earned - deposit;
  const adjusted = m.currencies.some((c) => c.owed !== c.earned);
  if (rest !== 0) {
    const roundingOnly = !adjusted && Math.abs(rest) <= m.products.length * 2;
    const biggest = fees.filter((f) => f.kind === "store_commission").sort((a, b) => b.amountMinor - a.amountMinor)[0];
    if (roundingOnly && biggest && biggest.amountMinor + rest !== 0) biggest.amountMinor += rest;
    else {
      fees.push({ type: "fee", externalId: `${key}:adjustments`, occurredAt: at(m.periodEnd), payoutRef: `${key}:deposit`, kind: "store_commission", amountMinor: rest });
      if (!roundingOnly)
        reviews.push(`${label} kept ${rest > 0 ? "" : "back "}an extra amount this month beyond its commission (tax withheld or an adjustment). Check the month on its payments page and ask your preparer where it belongs.`);
    }
  }
  if (m.depositEstimated) reviews.push(`Downloaded from ${label} before the deposit, so its date is a guess. Match it to the bank line when it arrives.`);
  else if (!m.hasPayments) reviews.push("Brought in without the payments file, so the deposit is the month's earnings. Check it against the bank.");

  const gross = payments.reduce((t, p) => t + p.grossMinor, 0);
  // Every product's returns, including any with no sale to go against.
  const refunded = items.reduce((t, { r }) => t + Math.max(0, r.gross), 0);
  const feeTotal = fees.reduce((t, f) => t + f.amountMinor, 0);
  const payout: PayoutDraft = {
    type: "payout", externalId: `${key}:deposit`, arrivalOn: m.depositOn, status: "paid", soldForYou: true,
    grossMinor: gross, feesMinor: feeTotal, refundsMinor: refunded, netMinor: gross - feeTotal - refunded,
    itemRefs: { payments: payments.map((p) => p.externalId), refunds: refunds.map((r) => r.externalId), fees: fees.map((f) => f.externalId) },
    review: reviews.length ? reviews.join(" ").slice(0, 200) : undefined,
  };
  return [...payments, ...refunds, ...fees, payout];
}
