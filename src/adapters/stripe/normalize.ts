// Stripe balance movements and payouts as ledger records.
//
// A charge is a payment with its processing fee: one line for the sale, and
// a sales tax line when Stripe added tax to it (the business is the seller
// here, so the tax is its own to pay over). A refund goes against the charge's
// lines, with any fee change. Anything else
// that moved the balance (a dispute, a Stripe fee billed on its own, an
// adjustment) becomes one fee for what it took (negative when it gave back),
// with a note to look at it. A payout lists the movements it paid out; its
// fees are whatever is left between the charges, the refunds and the amount
// paid, so it always ties to the bank.

import { z } from "zod";
import type { CanonicalRecord, FeeDraft, LineKind, PaymentDraft, PayoutDraft, RefundDraft } from "@/core/canonical";
import { AdapterInputError } from "@/core/adapter";

const int = z.number().int();
export const Movement = z.object({
  id: z.string().min(1).max(255),
  type: z.string().min(1).max(60),
  amount: int,
  fee: int,
  net: int,
  currency: z.string().regex(/^[A-Z]{3}$/),
  created: int,
  sourceId: z.string().min(1).max(255),
  /** Refunds: the charge refunded. */
  chargeId: z.string().max(255).optional(),
  /** Charges: true when an invoice (a subscription) made the charge. */
  invoice: z.boolean().optional(),
  /** Sales tax inside this charge or refund, in the balance's currency, when Stripe added it. */
  tax: int.min(0).optional(),
  /** Charges: the product sold, when the key may read it. */
  product: z.object({ key: z.string().min(1).max(200), title: z.string().min(1).max(200) }).optional(),
  /** Charges: where the customer was ("US-TX", "DE"), when the key may read it. */
  region: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/).optional(),
  /** Charges: how many months an invoice paid for, when more than one. */
  termMonths: int.min(2).max(60).optional(),
  card: z.object({ brand: z.string().regex(/^[a-z_]{2,20}$/), last4: z.string().regex(/^\d{4}$/) }).optional(),
});
export type Movement = z.infer<typeof Movement>;

export const PayoutItem = z.object({ id: z.string(), type: z.string(), sourceId: z.string(), amount: int, fee: int, net: int });
export type PayoutItem = z.infer<typeof PayoutItem>;
export const Payout = z.object({
  id: z.string().min(1).max(255),
  amount: int,
  currency: z.string().regex(/^[A-Z]{3}$/),
  status: z.string(),
  automatic: z.boolean(),
  arrivalOn: z.iso.date(),
  items: z.array(PayoutItem),
});
export type Payout = z.infer<typeof Payout>;

const isCharge = (t: string) => t === "charge" || t === "payment";
const isRefund = (t: string) => t === "refund" || t === "payment_refund";
const at = (unix: number) => new Date(unix * 1000).toISOString();

/** What a charge sold: a digital sale or subscription for an app business, else a service. */
function saleKind(m: Movement, businessType?: string): LineKind {
  if (businessType === "software") return m.invoice ? "subscription" : "digital_sale";
  return "service";
}

function sameCurrency(cur: string, want: string) {
  if (cur !== want) throw new AdapterInputError(`This Stripe balance is in ${cur}, but the books are kept in ${want}.`);
}

export function normalizeMovement(m: Movement, currency: string, businessType?: string): CanonicalRecord[] {
  sameCurrency(m.currency, currency);
  if (isCharge(m.type)) {
    if (m.amount <= 0) return [];
    const tax = Math.min(m.tax ?? 0, m.amount - 1);
    // A sale whose place is known was read with its tax: none added means it wasn't taxed.
    const where = m.region ? { taxRegion: m.region } : {};
    const lines: PaymentDraft["lines"] = [{ key: "sale", kind: saleKind(m, businessType), amountMinor: m.amount - tax, quantity: 1, ...(tax > 0 ? { taxable: true } : m.region ? { taxable: false } : {}), ...where, ...(m.termMonths ? { termMonths: m.termMonths } : {}) }];
    if (tax > 0) lines.push({ key: "sales_tax", kind: "sales_tax", amountMinor: tax, quantity: 1, ...where });
    const payment: PaymentDraft = {
      type: "payment", externalId: m.sourceId, occurredAt: at(m.created), status: "completed", grossMinor: m.amount, lines,
      ...(m.product ? { product: m.product } : {}),
      tenders: [{ key: "card", tender: "card", amountMinor: m.amount, ...(m.card ? { cardBrand: m.card.brand, cardLastFour: m.card.last4 } : {}) }],
    };
    const out: CanonicalRecord[] = [payment];
    if (m.fee !== 0)
      out.push({ type: "fee", externalId: `fee:${m.sourceId}`, occurredAt: payment.occurredAt, paymentRef: m.sourceId, kind: "processor", amountMinor: m.fee } satisfies FeeDraft);
    return out;
  }
  if (isRefund(m.type)) {
    const amount = -m.amount;
    if (!m.chargeId) throw new AdapterInputError("This refund doesn't say which charge it was for.");
    const out: CanonicalRecord[] = [];
    if (amount > 0) {
      const tax = Math.min(m.tax ?? 0, amount - 1);
      const lines: RefundDraft["lines"] = [{ key: "sale", paymentLineKey: "sale", amountMinor: amount - tax }];
      if (tax > 0) lines.push({ key: "sales_tax", paymentLineKey: "sales_tax", amountMinor: tax });
      out.push({
        type: "refund", externalId: m.sourceId, paymentRef: m.chargeId, occurredAt: at(m.created), amountMinor: amount, tender: "card", lines,
      } satisfies RefundDraft);
    }
    if (m.fee !== 0)
      out.push({ type: "fee", externalId: `fee:${m.sourceId}`, occurredAt: at(m.created), paymentRef: m.chargeId, kind: "processor", amountMinor: m.fee } satisfies FeeDraft);
    return out;
  }
  // A dispute, a fee billed on its own, an adjustment: what it took from the balance.
  if (m.net === 0) return [];
  return [{ type: "fee", externalId: `fee:${m.id}`, occurredAt: at(m.created), kind: "processor", amountMinor: -m.net } satisfies FeeDraft];
}

const STATUS: Record<string, PayoutDraft["status"]> = { paid: "paid", in_transit: "in_transit", pending: "pending", failed: "failed", canceled: "failed" };

export function normalizePayout(p: Payout, currency: string): CanonicalRecord[] {
  sameCurrency(p.currency, currency);
  const charges = p.items.filter((i) => isCharge(i.type) && i.amount > 0);
  const refunds = p.items.filter((i) => isRefund(i.type));
  const others = p.items.filter((i) => !isCharge(i.type) && !isRefund(i.type) && i.net !== 0);
  const gross = charges.reduce((t, i) => t + i.amount, 0);
  const refunded = refunds.reduce((t, i) => t - i.amount, 0);
  const fees = gross - refunded - p.amount;
  const reviews: string[] = [];
  if (!p.automatic) reviews.push("A payout made by hand in Stripe doesn't list what it paid out. Check it against the bank.");
  if (others.length) reviews.push("This payout includes a dispute, an adjustment or a fee billed on its own, recorded as a fee. Ask your preparer if it belongs elsewhere.");
  if (fees < 0) throw new AdapterInputError("This payout paid out more than its charges, so it can't be split into fees. Bring it in by hand.");
  return [{
    type: "payout", externalId: p.id, arrivalOn: p.arrivalOn, status: STATUS[p.status] ?? "pending",
    grossMinor: p.automatic ? gross : p.amount, feesMinor: p.automatic ? fees : 0, refundsMinor: p.automatic ? refunded : 0, netMinor: p.amount,
    itemRefs: p.automatic
      ? {
          payments: charges.map((i) => i.sourceId),
          refunds: refunds.filter((i) => i.amount < 0).map((i) => i.sourceId),
          fees: [
            ...charges.filter((i) => i.fee !== 0).map((i) => `fee:${i.sourceId}`),
            ...refunds.filter((i) => i.fee !== 0).map((i) => `fee:${i.sourceId}`),
            ...others.map((i) => `fee:${i.id}`),
          ],
        }
      : undefined,
    review: reviews.length ? reviews.join(" ").slice(0, 200) : undefined,
  } satisfies PayoutDraft];
}
