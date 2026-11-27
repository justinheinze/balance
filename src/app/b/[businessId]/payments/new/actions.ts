"use server";
import { DateTime } from "luxon";
import { manualAdapter } from "@/adapters/manual";
import { AdapterInputError } from "@/core/adapter";
import { manualConnection } from "@/core/ledger";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

export interface PaymentSubmission {
  entryId: string;
  occurredLocal: string; // "2026-11-26T19:10", in the business's time zone
  clientId?: string;
  newClientName?: string;
  lines: { kind: string; amountMinor: number; practitionerId?: string; categoryId?: string }[];
  tenders: { tender: string; amountMinor: number; cardLastFour?: string }[];
}

export type SubmitResult = { ok: true } | { ok: false; error: string };

export async function recordPayment(businessId: string, s: PaymentSubmission): Promise<SubmitResult> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordPayment")) return { ok: false, error: "Your role can't record payments." };
  try {
    const tz = await ledger.tx(m.actor, async (db) => (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone);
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
      })),
      tenders: s.tenders.map((t) => ({ tender: t.tender, amountMinor: t.amountMinor, ...(t.cardLastFour ? { cardLastFour: t.cardLastFour } : {}) })),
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
  if (text.includes("discount")) return "Discounts are entered as a reduction; other lines can't be negative.";
  return e.message;
}
