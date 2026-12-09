// Canonical record drafts: what every adapter's normalize() returns, and what
// the ledger store writes. Defined once with zod and shared by adapters, the
// API and forms. Nothing here names a platform.
//
// References between records use the *external id* of the other record from
// the same source (e.g. a refund's paymentRef is the payment's externalId).
// The store resolves them to database ids.

import { z } from "zod";

export const minor = z.number().int().refine(Number.isSafeInteger, "amount out of range");
export const positiveMinor = minor.refine((v) => v > 0, "must be greater than zero");
const externalId = z.string().min(1).max(255);
const key = z.string().min(1).max(64);
const isoDate = z.iso.date(); // calendar date, YYYY-MM-DD
const isoInstant = z.iso.datetime({ offset: true }); // UTC instant
const uuid = z.uuid();
/**
 * A note from the adapter that a person should look at this record (for
 * example "partial refund split across lines by amount"). It goes to the
 * review inbox; the record is still written.
 */
const review = z.string().min(1).max(200).optional();

export const TENDERS = ["card", "cash", "check", "transfer", "gift_card", "other"] as const;
export const Tender = z.enum(TENDERS);
export type Tender = z.infer<typeof Tender>;

// gift_card_redemption and package_redemption exist in the database enum but
// are reserved: redemption is expressed by a gift_card tender (Phase 1) and a
// separate redemption record (Phase 3). The schema rejects them here.
export const LINE_KINDS = [
  "service", "product", "tip", "sales_tax", "discount", "gift_card_sale", "package_sale", "room_rent",
  // Apps and digital products: a one-time purchase (a paid app, a licence, a
  // download), an in-app purchase, or a subscription charge.
  "digital_sale", "in_app_purchase", "subscription",
  // Tax a store or reseller added to the price and paid itself. It is part of
  // what the customer paid, so it sits in the sale, and leaves with the
  // payout as a store_tax fee. Never the business's own sales tax.
  "store_tax",
  // Marketplace selling: shipping the buyer paid (income, beside the item),
  // and a royalty paid by a marketplace that sold the business's work itself.
  "shipping", "royalty",
] as const;
export const LineKind = z.enum(LINE_KINDS);
/** Digital sale kinds. */
export const DIGITAL_KINDS: readonly LineKind[] = ["digital_sale", "in_app_purchase", "subscription"];
/** Line kinds that can be marked taxable. */
export const TAXABLE_KINDS: readonly LineKind[] = ["service", "product", "discount", ...DIGITAL_KINDS];
export type LineKind = z.infer<typeof LineKind>;

export const PartyDraft = z.object({
  type: z.literal("party"),
  externalId,
  partyType: z.enum(["client", "vendor", "practitioner"]),
  displayName: z.string().trim().min(1).max(120),
  email: z.email().optional(),
  phone: z.string().regex(/^[0-9+(). -]{7,20}$/).optional(),
  is1099Contractor: z.boolean().default(false),
});

/** A gift card, by the reference the business or source uses. Never a full card number. */
export const GiftCardDraft = z.object({
  type: z.literal("gift_card"),
  externalId,
  // Spaces, dots and dashes don't hide a card number: "6011 0000 1234" is still refused.
  reference: z.string().trim().min(1).max(30).refine((r) => !/\d{8,}/.test(r.replace(/[\s.-]/g, "")), "use a short reference, not a card number"),
  partyRef: externalId.optional(),
});

/** What a package sale line sold: sessions or credits for the client. */
export const PackageDetails = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["package", "membership"]).default("package"),
  sessions: z.number().int().min(1).max(1000),
  expiresOn: isoDate.optional(),
});

export const PaymentLineDraft = z
  .object({
    key,
    kind: LineKind,
    amountMinor: minor,
    quantity: z.number().int().positive().default(1),
    practitionerRef: externalId.optional(),
    categoryId: uuid.optional(), // omitted = the business's default for this kind
    // Sales tax, as the source recorded it. Omitted = the source doesn't say.
    // taxable: whether a sale line (or a discount against one) was taxed.
    taxable: z.boolean().optional(),
    // A rate the business named: what a taxable line was taxed at, or what a
    // sales tax line collected. Only hand entries know the business's rates.
    salesTaxRateId: uuid.optional(),
    // Where the customer was, when the source says: a country code, with the
    // state or province where sales tax follows one ("US-TX", "CA-ON", "DE").
    taxRegion: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/).optional(),
    // How many months the line pays for, when it's more than one (a yearly
    // subscription is 12). Accrual reports count it a month at a time.
    termMonths: z.number().int().min(2).max(60).optional(),
    // Gift card sale lines: the card that was loaded.
    giftCardRef: externalId.optional(),
    // Package sale lines: what the client bought.
    package: PackageDetails.optional(),
  })
  .refine((l) => (l.kind === "discount") === (l.amountMinor < 0), {
    message: "discount lines are negative; all other lines are zero or positive",
  })
  .refine((l) => l.taxable === undefined || TAXABLE_KINDS.includes(l.kind), {
    message: "only sale lines (services, products, digital sales) and discounts can be marked taxable",
  })
  .refine((l) => l.salesTaxRateId === undefined || l.kind === "sales_tax" || (TAXABLE_KINDS.includes(l.kind) && l.taxable === true), {
    message: "a sales tax rate goes on a sales tax line or a taxable line",
  })
  .refine((l) => l.giftCardRef === undefined || l.kind === "gift_card_sale", { message: "only a gift card sale line names a gift card" })
  .refine((l) => l.package === undefined || l.kind === "package_sale", { message: "only a package sale line describes a package" });

export const TenderDraft = z.object({
  key,
  tender: Tender,
  amountMinor: positiveMinor,
  cardBrand: z.string().regex(/^[a-z_]{2,20}$/).optional(),
  cardLastFour: z.string().regex(/^\d{4}$/).optional(),
  // Gift card tenders: the card that paid.
  giftCardRef: externalId.optional(),
}).refine((t) => t.giftCardRef === undefined || t.tender === "gift_card", { message: "only a gift card tender names a gift card" });

export const PaymentDraft = z
  .object({
    type: z.literal("payment"),
    externalId,
    occurredAt: isoInstant,
    partyRef: externalId.optional(),
    status: z.enum(["pending", "completed", "failed"]).default("completed"),
    grossMinor: minor.refine((v) => v >= 0),
    lines: z.array(PaymentLineDraft).min(1),
    tenders: z.array(TenderDraft).min(1),
    // Set when the source says which payout settled this payment.
    payoutRef: externalId.optional(),
    // True when a store or reseller sold this on the business's behalf: it
    // collected the money and any tax and pays out the rest later. Reports
    // then count it on the payout date (cash basis) and leave it off the
    // sales tax report.
    soldForYou: z.boolean().optional(),
    // The product sold, as the source names it. A business's P&L by app reads
    // the app through the product, so a sale with no product is shared.
    // app: the product this one is sold inside (an in-app purchase's app), when
    // the source says. The purchase then joins that app instead of its own.
    product: z.object({
      key: z.string().min(1).max(200), title: z.string().min(1).max(200),
      app: z.object({ key: z.string().min(1).max(200), title: z.string().min(1).max(200) }).optional(),
    }).optional(),
    // What a marketplace sale was for: the listing's title and the seller's
    // own code for it, used to find the item that sold. Never buyer details.
    listing: z.object({ title: z.string().trim().min(1).max(200), sku: z.string().trim().min(1).max(80).optional() }).optional(),
    review,
  })
  .superRefine((p, ctx) => {
    const lines = p.lines.reduce((s, l) => s + l.amountMinor, 0);
    const tenders = p.tenders.reduce((s, t) => s + t.amountMinor, 0);
    if (lines !== p.grossMinor) ctx.addIssue({ code: "custom", message: `lines total ${lines}, gross is ${p.grossMinor}` });
    if (tenders !== p.grossMinor) ctx.addIssue({ code: "custom", message: `tenders total ${tenders}, gross is ${p.grossMinor}` });
    uniqueKeys(p.lines, "line", ctx);
    uniqueKeys(p.tenders, "tender", ctx);
  });

export const RefundDraft = z
  .object({
    type: z.literal("refund"),
    externalId,
    paymentRef: externalId,
    occurredAt: isoInstant,
    amountMinor: positiveMinor,
    tender: Tender,
    // Each reversed line names the original payment line by its key.
    lines: z.array(z.object({ key, paymentLineKey: key, amountMinor: minor.refine((v) => v !== 0) })).min(1),
    review,
  })
  .superRefine((r, ctx) => {
    const total = r.lines.reduce((s, l) => s + l.amountMinor, 0);
    if (total !== r.amountMinor) ctx.addIssue({ code: "custom", message: `refund lines total ${total}, refund is ${r.amountMinor}` });
    uniqueKeys(r.lines, "refund line", ctx);
  });

export const FEE_KINDS = ["processor", "store_commission", "reseller", "store_tax", "marketplace", "shipping_label"] as const;
export type FeeKind = (typeof FEE_KINDS)[number];

export const FeeDraft = z.object({
  type: z.literal("fee"),
  externalId,
  occurredAt: isoInstant,
  paymentRef: externalId.optional(),
  payoutRef: externalId.optional(),
  // Negative when the processor gives a fee back (for example on a refund).
  amountMinor: minor.refine((v) => v !== 0, "a fee can't be zero"),
  // What the fee is, which picks its default category: a processor's fee, a
  // store's commission, a reseller's fee, or tax a store or reseller kept to
  // pay itself (which clears the store_tax line of the sale), a marketplace's
  // fee, or a shipping label a marketplace bought and took out of the
  // payout. Omitted = processor.
  kind: z.enum(FEE_KINDS).optional(),
  categoryId: uuid.optional(),
});

export const PayoutDraft = z
  .object({
    type: z.literal("payout"),
    externalId,
    arrivalOn: isoDate,
    status: z.enum(["pending", "in_transit", "paid", "failed"]).default("paid"),
    grossMinor: minor,
    feesMinor: minor.refine((v) => v >= 0),
    refundsMinor: minor.refine((v) => v >= 0),
    netMinor: minor,
    destinationAccountId: uuid.optional(),
    // True for a store's or reseller's payout (see PaymentDraft.soldForYou).
    soldForYou: z.boolean().optional(),
    // Set when the source lists what a payout contains (external ids of
    // payments, refunds and fees from the same source). Records imported
    // later are linked as they arrive.
    itemRefs: z
      .object({
        payments: z.array(externalId).default([]),
        refunds: z.array(externalId).default([]),
        fees: z.array(externalId).default([]),
      })
      .optional(),
    review,
  })
  .refine((p) => p.netMinor === p.grossMinor - p.feesMinor - p.refundsMinor, {
    message: "net must equal gross minus fees minus refunds",
  });

export const ExpenseDraft = z
  .object({
    type: z.literal("expense"),
    externalId,
    incurredOn: isoDate,
    vendorRef: externalId.optional(),
    paymentAccountId: uuid.optional(),
    amountMinor: positiveMinor,
    memo: z.string().max(140).optional(),
    lines: z
      .array(
        z.object({
          key,
          categoryId: uuid.optional(),
          amountMinor: positiveMinor,
          businessUseBps: z.number().int().min(0).max(10000).default(10000),
        }),
      )
      .min(1),
  })
  .superRefine((e, ctx) => {
    const total = e.lines.reduce((s, l) => s + l.amountMinor, 0);
    if (total !== e.amountMinor) ctx.addIssue({ code: "custom", message: `expense lines total ${total}, expense is ${e.amountMinor}` });
    uniqueKeys(e.lines, "expense line", ctx);
  });

export const BankTransactionDraft = z.object({
  type: z.literal("bank_transaction"),
  externalId,
  accountId: uuid,
  postedOn: isoDate,
  amountMinor: minor.refine((v) => v !== 0), // + money in, - money out
  description: z
    .string()
    .min(1)
    .max(500)
    .refine((d) => !/\d{8,}/.test(d), "description contains an unmasked account-like number"),
  review,
});

export const CanonicalRecord = z.union([
  PartyDraft, GiftCardDraft, PaymentDraft, RefundDraft, FeeDraft, PayoutDraft, ExpenseDraft, BankTransactionDraft,
]);
export type CanonicalRecord = z.infer<typeof CanonicalRecord>;
export type PartyDraft = z.infer<typeof PartyDraft>;
export type GiftCardDraft = z.infer<typeof GiftCardDraft>;
export type PaymentDraft = z.infer<typeof PaymentDraft>;
export type RefundDraft = z.infer<typeof RefundDraft>;
export type FeeDraft = z.infer<typeof FeeDraft>;
export type PayoutDraft = z.infer<typeof PayoutDraft>;
export type ExpenseDraft = z.infer<typeof ExpenseDraft>;
export type BankTransactionDraft = z.infer<typeof BankTransactionDraft>;
export type CanonicalType = CanonicalRecord["type"];

function uniqueKeys(items: { key: string }[], what: string, ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  for (const { key } of items) {
    if (seen.has(key)) ctx.addIssue({ code: "custom", message: `duplicate ${what} key ${key}` });
    seen.add(key);
  }
}
