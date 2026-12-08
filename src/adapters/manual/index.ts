// Manual entry adapter: payments, refunds and expenses typed into the app's
// own forms. The form posts to the app; the app authenticates the user and
// hands the body to handleWebhook(), which validates it and returns one raw
// event. From there it goes through the same pipeline as any other source.
//
// external_id = the entry id the form generated when it opened, so a
// double-tapped Save is one record. Editing an entry re-submits the same
// entry id with new content: a new raw event version, re-normalized.

import { z } from "zod";
import type { Adapter, Connection, InboundRequest, RawEvent, RawEventInput } from "@/core/adapter";
import { AdapterInputError } from "@/core/adapter";
import { CanonicalRecord, LineKind, PackageDetails, Tender, minor, positiveMinor } from "@/core/canonical";
import { maskDigits } from "@/core/mask";

const SOURCE = "manual";
const name = z.string().trim().min(1).max(120).transform(maskDigits);
// Either an existing record picked in the form ("db:<uuid>") or a new one.
const dbRef = z.string().regex(/^db:[0-9a-f-]{36}$/);
const newParty = z.strictObject({ name, email: z.email().optional(), phone: z.string().regex(/^[0-9+(). -]{7,20}$/).optional() });

const PaymentEntry = z.strictObject({
  entryType: z.literal("payment"),
  entryId: z.uuid(),
  occurredAt: z.iso.datetime({ offset: true }),
  client: newParty.optional(),
  clientRef: dbRef.optional(),
  lines: z
    .array(
      z.strictObject({
        kind: LineKind,
        amountMinor: minor,
        practitionerRef: dbRef.optional(),
        categoryId: z.uuid().optional(),
        taxable: z.boolean().optional(),
        salesTaxRateId: z.uuid().optional(),
        // Gift card sale: a new card by its short reference, or one already on file.
        giftCard: z.strictObject({ reference: z.string().trim().min(1).max(30) }).optional(),
        giftCardRef: dbRef.optional(),
        package: PackageDetails.optional(),
      }),
    )
    .min(1)
    .max(50),
  tenders: z
    .array(
      z.strictObject({
        tender: Tender,
        amountMinor: positiveMinor,
        cardBrand: z.string().regex(/^[a-z_]{2,20}$/).optional(),
        cardLastFour: z.string().regex(/^\d{4}$/).optional(),
        giftCardRef: dbRef.optional(),
      }),
    )
    .min(1)
    .max(5),
});

const RefundEntry = z.strictObject({
  entryType: z.literal("refund"),
  entryId: z.uuid(),
  // The payment being refunded: the entry id of a payment typed into the app,
  // or any payment in the ledger picked in the form ("db:<uuid>").
  paymentEntryId: z.uuid().optional(),
  paymentRef: dbRef.optional(),
  occurredAt: z.iso.datetime({ offset: true }),
  tender: Tender,
  lines: z.array(z.strictObject({ paymentLineKey: z.string().min(1), amountMinor: minor })).min(1),
}).refine((r) => Boolean(r.paymentEntryId) !== Boolean(r.paymentRef), "name the payment by entry id or by reference, not both");

const ExpenseEntry = z.strictObject({
  entryType: z.literal("expense"),
  entryId: z.uuid(),
  incurredOn: z.iso.date(),
  vendor: newParty.optional(),
  vendorRef: dbRef.optional(),
  paymentAccountId: z.uuid().optional(),
  memo: z.string().trim().max(140).transform(maskDigits).optional(),
  lines: z
    .array(
      z.strictObject({
        categoryId: z.uuid().optional(),
        amountMinor: positiveMinor,
        businessUseBps: z.number().int().min(0).max(10000).optional(),
      }),
    )
    .min(1)
    .max(20),
});

// A practitioner or vendor added by name (Practitioners screen), or a client
// added for an invoice. How practitioners are paid and whether a W-9 is on
// file are business settings, set separately.
const PartyEntry = z.strictObject({
  entryType: z.literal("party"),
  entryId: z.uuid(),
  partyType: z.enum(["practitioner", "vendor", "client"]),
  party: newParty,
});

export const ManualEntry = z.discriminatedUnion("entryType", [PaymentEntry, RefundEntry, ExpenseEntry, PartyEntry]);
export type ManualEntry = z.infer<typeof ManualEntry>;

/** Line keys are positions, 1-based, so the form and refunds can refer to them. */
const lineKey = (i: number) => String(i + 1);

function toRecords(entry: ManualEntry): CanonicalRecord[] {
  switch (entry.entryType) {
    case "payment": {
      const records: CanonicalRecord[] = [];
      let partyRef = entry.clientRef;
      if (entry.client && !partyRef) {
        partyRef = `${entry.entryId}:client`;
        records.push({
          type: "party", externalId: partyRef, partyType: "client",
          displayName: entry.client.name, email: entry.client.email, phone: entry.client.phone,
          is1099Contractor: false,
        });
      }
      const grossMinor = entry.lines.reduce((s, l) => s + l.amountMinor, 0);
      // A gift card sold here is a record of its own, so later payments can name it.
      const cardRefs = entry.lines.map((l, i) => {
        if (l.giftCardRef) return l.giftCardRef;
        if (!l.giftCard) return undefined;
        const ref = `${entry.entryId}:gift_card:${lineKey(i)}`;
        records.push({ type: "gift_card", externalId: ref, reference: l.giftCard.reference, partyRef });
        return ref;
      });
      records.push({
        type: "payment",
        externalId: entry.entryId,
        occurredAt: new Date(entry.occurredAt).toISOString(),
        partyRef,
        status: "completed",
        grossMinor,
        lines: entry.lines.map((l, i) => ({
          key: lineKey(i), kind: l.kind, amountMinor: l.amountMinor, quantity: 1,
          practitionerRef: l.practitionerRef, categoryId: l.categoryId,
          taxable: l.taxable, salesTaxRateId: l.salesTaxRateId,
          giftCardRef: cardRefs[i], package: l.package,
        })),
        tenders: entry.tenders.map((t, i) => ({ key: lineKey(i), ...t })),
      });
      return records;
    }
    case "refund":
      return [
        {
          type: "refund",
          externalId: entry.entryId,
          paymentRef: (entry.paymentRef ?? entry.paymentEntryId)!,
          occurredAt: new Date(entry.occurredAt).toISOString(),
          amountMinor: entry.lines.reduce((s, l) => s + l.amountMinor, 0),
          tender: entry.tender,
          lines: entry.lines.map((l, i) => ({ key: lineKey(i), paymentLineKey: l.paymentLineKey, amountMinor: l.amountMinor })),
        },
      ];
    case "party":
      return [{
        type: "party", externalId: entry.entryId, partyType: entry.partyType,
        displayName: entry.party.name, email: entry.party.email, phone: entry.party.phone, is1099Contractor: false,
      }];
    case "expense": {
      const records: CanonicalRecord[] = [];
      let vendorRef = entry.vendorRef;
      if (entry.vendor && !vendorRef) {
        vendorRef = `${entry.entryId}:vendor`;
        records.push({
          type: "party", externalId: vendorRef, partyType: "vendor",
          displayName: entry.vendor.name, email: entry.vendor.email, phone: entry.vendor.phone,
          is1099Contractor: false,
        });
      }
      records.push({
        type: "expense",
        externalId: entry.entryId,
        incurredOn: entry.incurredOn,
        vendorRef,
        paymentAccountId: entry.paymentAccountId,
        amountMinor: entry.lines.reduce((s, l) => s + l.amountMinor, 0),
        memo: entry.memo,
        lines: entry.lines.map((l, i) => ({
          key: lineKey(i), categoryId: l.categoryId, amountMinor: l.amountMinor,
          businessUseBps: l.businessUseBps ?? 10000,
        })),
      });
      return records;
    }
  }
}

export const manualAdapter: Adapter = {
  key: "manual",
  displayName: "Manual entry",
  capabilities: ["payments", "refunds", "expenses", "gift_cards"],

  async connect() {
    return {}; // built in; nothing to authorize
  },
  async sync() {
    return { events: [], nextCursor: null }; // nothing to pull
  },

  async handleWebhook(request: InboundRequest, _connection: Connection): Promise<RawEventInput[]> {
    if (!request.authenticatedUserId) {
      throw new AdapterInputError("Manual entries must come from an authenticated user");
    }
    const parsed = ManualEntry.safeParse(request.body);
    if (!parsed.success) throw new AdapterInputError("Invalid entry", z.treeifyError(parsed.error));
    // Check the canonical shape now (totals, tenders), so the user sees
    // errors in the form rather than after saving.
    for (const r of toRecords(parsed.data)) {
      const check = CanonicalRecord.safeParse(r);
      if (!check.success) throw new AdapterInputError("Entry does not balance", z.treeifyError(check.error));
    }
    return [{ source: SOURCE, externalId: parsed.data.entryId, payload: parsed.data }];
  },

  normalize(raw: RawEvent): CanonicalRecord[] {
    return toRecords(ManualEntry.parse(raw.payload));
  },

  async disconnect() {},
};
