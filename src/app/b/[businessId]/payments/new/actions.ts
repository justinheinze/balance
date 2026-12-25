"use server";
import { DateTime } from "luxon";
import { manualAdapter } from "@/adapters/manual";
import { AdapterInputError } from "@/core/adapter";
import { manualConnection } from "@/core/ledger";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

export interface PaymentSubmission {
  entryId: string;
  occurredLocal: string; // "2026-11-26T19:10", in the business's time zone
  clientId?: string;
  newClientName?: string;
  lines: {
    kind: string; amountMinor: number; practitionerId?: string; categoryId?: string; taxable?: boolean; salesTaxRateId?: string;
    /** Gift card sale: the reference written on a new card, or a card on file. */
    giftCardReference?: string; giftCardId?: string;
    /** Package sale: what was bought. */
    package?: { name: string; sessions: number; kind: "package" | "membership" };
  }[];
  tenders: { tender: string; amountMinor: number; cardLastFour?: string; giftCardId?: string }[];
}

export type SubmitResult = { ok: true } | { ok: false; error: string };

export async function recordPayment(businessId: string, s: PaymentSubmission): Promise<SubmitResult> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordPayment")) return { ok: false, error: whyNot(m, "Your role can't record payments.") };
  try {
    // What the form needs from the books before it can be saved, asked in one trip.
    const [business, rates] = await ledger.ask(m.actor, [
      { text: "SELECT time_zone FROM businesses WHERE id = $1", values: [businessId] },
      { text: "SELECT id FROM sales_tax_rates WHERE business_id = $1 AND archived_at IS NULL", values: [businessId] },
    ]);
    const tz = business!.rows[0].time_zone as string;
    const rateIds = new Set(rates!.rows.map((r) => r.id as string));
    if (s.lines.some((l) => l.salesTaxRateId && !rateIds.has(l.salesTaxRateId))) return { ok: false, error: "That sales tax rate was removed. Reload and pick another." };
    if (s.lines.some((l) => l.kind === "room_rent" && !l.practitionerId))
      return { ok: false, error: "Pick who paid the rent." };
    if (s.lines.some((l) => l.kind === "package_sale" && l.package) && !s.clientId && !s.newClientName?.trim())
      return { ok: false, error: "Pick the client the package is for, so their sessions can be used later." };
    const when = DateTime.fromISO(s.occurredLocal, { zone: tz });
    if (!when.isValid) return { ok: false, error: "Pick a date and time." };
    const body = {
      entryType: "payment",
      entryId: s.entryId,
      occurredAt: when.toISO(),
      ...(s.clientId ? { clientRef: `db:${s.clientId}` } : {}),
      ...(!s.clientId && s.newClientName?.trim() ? { client: { name: s.newClientName.trim() } } : {}),
      lines: s.lines.map((l) => ({
        kind: l.kind,
        amountMinor: l.amountMinor,
        ...(l.practitionerId ? { practitionerRef: `db:${l.practitionerId}` } : {}),
        ...(l.categoryId ? { categoryId: l.categoryId } : {}),
        ...(typeof l.taxable === "boolean" ? { taxable: l.taxable } : {}),
        ...(l.salesTaxRateId ? { salesTaxRateId: l.salesTaxRateId } : {}),
        ...(l.kind === "gift_card_sale" && l.giftCardId ? { giftCardRef: `db:${l.giftCardId}` } : {}),
        ...(l.kind === "gift_card_sale" && !l.giftCardId && l.giftCardReference?.trim() ? { giftCard: { reference: l.giftCardReference.trim() } } : {}),
        ...(l.kind === "package_sale" && l.package ? { package: l.package } : {}),
      })),
      tenders: s.tenders.map((t) => ({
        tender: t.tender, amountMinor: t.amountMinor,
        ...(t.cardLastFour ? { cardLastFour: t.cardLastFour } : {}),
        ...(t.tender === "gift_card" && t.giftCardId ? { giftCardRef: `db:${t.giftCardId}` } : {}),
      })),
    };
    const conn = manualConnection(businessId);
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: m.actor.userId }, conn);
    const res = await ledger.ingest(m.actor, manualAdapter, conn, inputs);
    if (res.failed.length) return { ok: false, error: res.failed[0]!.error };
    return { ok: true };
  } catch (e) {
    if (e instanceof AdapterInputError) return { ok: false, error: friendly(e) };
    throw e;
  }
}

function friendly(e: AdapterInputError): string {
  const text = JSON.stringify(e.details ?? "");
  if (text.includes("tenders total")) return "The payment methods don't add up to the total.";
  if (text.includes("card number")) return "Use a short gift card reference, like GC-0142, not the card number.";
  if (text.includes("sales tax rate")) return "A sales tax rate can only go on a taxable line or a sales tax line.";
  if (text.includes("discount")) return "Discounts are entered as a reduction; other lines can't be negative.";
  return e.message;
}
