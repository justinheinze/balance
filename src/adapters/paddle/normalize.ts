// Paddle balance movements as ledger records.
//
// Per row, in the balance currency, gross − tax − fees = what it added to the
// payout (the net). So the fees on a row are gross − tax − net, whatever
// they were called (Paddle's fee, FX, a retained or chargeback fee).
//
//   sale       a payment for the gross: the sale itself, and the tax Paddle
//              added as a store_tax line. A reseller fee for Paddle's fees,
//              and a store_tax fee for the tax Paddle kept to pay.
//   refund,    a refund of the sale and its tax, a store_tax fee given back,
//   credit,    and a reseller fee for anything Paddle kept.
//   chargeback
//   anything   one reseller fee for what it took (negative when it gave
//   else       back), with a note to look at it.
//
// A payout (rows sharing a remittance reference) lists them all; its date is
// a guess, since Paddle creates a payout on the 1st and sends it by the 15th.

import { z } from "zod";
import type { CanonicalRecord, FeeDraft, PaymentDraft, PayoutDraft, RefundDraft, Tender } from "@/core/canonical";
import { AdapterInputError } from "@/core/adapter";

const int = z.number().int();
export const RowSchema = z.object({
  type: z.string().min(1).max(40),
  direction: z.enum(["in", "out"]),
  reference: z.string().max(120).nullable(),
  payoutCreatedOn: z.iso.date().nullable(),
  transactionId: z.string().max(120).nullable(),
  adjustmentId: z.string().max(120).nullable(),
  subscription: z.boolean(),
  products: z.string().max(200),
  // Reports read before product ids were kept have none.
  productIds: z.string().max(200).optional(),
  paymentMethod: z.string().max(40),
  movedAt: z.iso.datetime({ offset: true }),
  gross: int,
  tax: int,
  net: int,
});
export type Row = z.infer<typeof RowSchema> & { line?: number; periodStart?: string | null };

export const Group = z.object({ version: z.literal(1), reference: z.string().nullable(), rows: z.array(RowSchema).min(1) });
export type Group = z.infer<typeof Group>;

const PAYOUT_DAYS = 14;
const REVERSALS = new Set(["refund", "credit", "chargeback"]);

const tenderOf = (method: string): Tender =>
  ["card", "apple_pay", "google_pay", "samsung_pay", "south_korea_local_card"].includes(method) ? "card"
    : method === "wire_transfer" ? "transfer" : "other";

export function normalizeGroup(g: Group): CanonicalRecord[] {
  const out: CanonicalRecord[] = [];
  const payoutRef = g.reference ? `payout:${g.reference}` : undefined;
  const items = { payments: [] as string[], refunds: [] as string[], fees: [] as string[] };
  const reviews = new Set<string>();
  let gross = 0;
  let refunded = 0;
  let net = 0;

  g.rows.forEach((r, i) => {
    const s = r.direction === "out" ? -1 : 1;
    const gr = s * Math.abs(r.gross);
    const tax = s * Math.abs(r.tax);
    const n = r.type === "rebate" || r.type === "swift_fee" ? r.net : s * Math.abs(r.net);
    const fees = gr - tax - n;
    net += n;
    const fee = (externalId: string, kind: FeeDraft["kind"], amountMinor: number, paymentRef?: string) => {
      if (amountMinor === 0) return;
      out.push({ type: "fee", externalId, occurredAt: r.movedAt, paymentRef, payoutRef, kind, amountMinor });
      items.fees.push(externalId);
    };

    if (r.type === "sale" && r.direction === "in") {
      if (!r.transactionId) throw new AdapterInputError("A sale in the report has no transaction id.");
      if (gr <= 0) return;
      const lines: PaymentDraft["lines"] = [{ key: "sale", kind: r.subscription ? "subscription" : "digital_sale", amountMinor: gr - tax, quantity: 1 }];
      if (tax > 0) lines.push({ key: "store_tax", kind: "store_tax", amountMinor: tax, quantity: 1 });
      out.push({
        type: "payment", externalId: r.transactionId, occurredAt: r.movedAt, status: "completed", soldForYou: true, grossMinor: gr, lines,
        ...(r.productIds ? { product: { key: r.productIds, title: r.products || r.productIds } } : {}),
        tenders: [{ key: "paid", tender: tenderOf(r.paymentMethod), amountMinor: gr }], payoutRef,
      } satisfies PaymentDraft);
      items.payments.push(r.transactionId);
      gross += gr;
      fee(`${r.transactionId}:fee`, "reseller", fees, r.transactionId);
      fee(`${r.transactionId}:tax`, "store_tax", tax, r.transactionId);
      return;
    }

    const id = r.adjustmentId ?? `${r.transactionId ?? g.reference ?? "paddle"}:${r.type}:${i}`;
    if (REVERSALS.has(r.type) && r.direction === "out" && r.transactionId && gr < 0) {
      const lines: RefundDraft["lines"] = [];
      if (-gr + tax !== 0) lines.push({ key: "sale", paymentLineKey: "sale", amountMinor: -gr + tax });
      if (tax !== 0) lines.push({ key: "store_tax", paymentLineKey: "store_tax", amountMinor: -tax });
      out.push({
        type: "refund", externalId: id, paymentRef: r.transactionId, occurredAt: r.movedAt, amountMinor: -gr,
        tender: tenderOf(r.paymentMethod), lines,
        review: r.type === "chargeback" ? "A chargeback: the customer disputed this sale with their bank." : undefined,
      } satisfies RefundDraft);
      items.refunds.push(id);
      refunded += -gr;
      fee(`${id}:fee`, "reseller", fees, r.transactionId);
      fee(`${id}:tax`, "store_tax", tax, r.transactionId);
      return;
    }

    // A rebate, a wire fee, a chargeback warning or its reversal: what it took.
    if (n !== 0) {
      fee(`${id}:other`, "reseller", -n, r.transactionId ?? undefined);
      reviews.add(`Paddle's report has a ${r.type.replace(/_/g, " ")}, recorded as a fee. Ask your preparer if it belongs elsewhere.`);
    }
  });

  if (g.reference) {
    const created = g.rows.find((r) => r.payoutCreatedOn)?.payoutCreatedOn;
    if (!created) throw new AdapterInputError(`Payout ${g.reference} has no payout date in the report.`);
    const fees = gross - refunded - net;
    if (fees < 0) throw new AdapterInputError(`Payout ${g.reference} paid out more than its sales, so it can't be split into fees.`);
    const arrival = new Date(`${created}T12:00:00Z`);
    arrival.setUTCDate(arrival.getUTCDate() + PAYOUT_DAYS);
    out.push({
      type: "payout", externalId: `payout:${g.reference}`, arrivalOn: arrival.toISOString().slice(0, 10), status: "paid", soldForYou: true,
      grossMinor: gross, feesMinor: fees, refundsMinor: refunded, netMinor: net, itemRefs: items,
      review: [...reviews, "Paddle pays by the 15th, so this date is a guess; match it to the bank line."].join(" ").slice(0, 200),
    } satisfies PayoutDraft);
  }
  return out;
}
