"use server";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { revalidatePath } from "next/cache";
import { manualAdapter } from "@/adapters/manual";
import { AdapterInputError } from "@/core/adapter";
import { TENDERS } from "@/core/canonical";
import { manualConnection } from "@/core/ledger";
import { MoneyParseError, formatMoney, parseAmount } from "@/core/money";
import { paymentDetail } from "@/core/payments";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

export interface RefundState {
  error?: string;
  message?: string;
  /** New for each form shown, so a double-tapped Save is one refund. */
  entryId: string;
}

/** Records a refund against chosen lines of a payment, through the manual entry adapter. */
export async function recordRefund(businessId: string, paymentId: string, prev: RefundState, form: FormData): Promise<RefundState> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "recordExpense")) return { ...prev, error: whyNot(m, "Your role can't record refunds.") };
  const fail = (error: string): RefundState => ({ ...prev, message: undefined, error });
  try {
    const { p, tz } = await ledger.tx(m.actor, async (db) => ({
      p: await paymentDetail(db, businessId, paymentId),
      tz: (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string,
    }));
    if (!p || p.voided) return fail("This payment can't be refunded.");
    const lines = [];
    for (const l of p.lines) {
      const typed = String(form.get(`line.${l.key}`) ?? "").trim();
      if (!typed) continue;
      const amount = Math.abs(parseAmount(typed, p.currency));
      if (amount === 0) continue;
      const left = Math.abs(l.amountMinor) - Math.abs(l.refundedMinor);
      if (l.amountMinor < 0) return fail("A discount can't be refunded. Refund the lines it applied to.");
      if (amount > left) return fail(`Only ${formatMoney(left, p.currency)} is left to refund on that line.`);
      lines.push({ paymentLineKey: l.key, amountMinor: amount });
    }
    if (lines.length === 0) return fail("Enter the amount to refund on at least one line.");
    const tender = String(form.get("tender") ?? "");
    if (!(TENDERS as readonly string[]).includes(tender)) return fail("Choose how the refund was given.");
    const day = DateTime.fromISO(String(form.get("date") ?? ""), { zone: tz });
    const now = DateTime.now().setZone(tz);
    if (!day.isValid || day > now) return fail("Pick the date the refund was given.");
    if (day.toISODate()! < p.date) return fail("A refund can't be dated before the payment.");
    // Today's refunds get the current time; earlier ones are dated at noon.
    const when = day.hasSame(now, "day") ? now : day.set({ hour: 12 });

    const body = { entryType: "refund", entryId: prev.entryId, paymentRef: `db:${paymentId}`, occurredAt: when.toISO(), tender, lines };
    const conn = manualConnection(businessId);
    const inputs = await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: m.actor.userId }, conn);
    const res = await ledger.ingest(m.actor, manualAdapter, conn, inputs);
    if (res.failed.length) return fail("The refund couldn't be saved. Check the amounts and try again.");
    revalidatePath(`/b/${businessId}`, "layout");
    const total = lines.reduce((t, l) => t + l.amountMinor, 0);
    return { entryId: randomUUID(), message: `Refund of ${formatMoney(total, p.currency)} recorded.` };
  } catch (e) {
    if (e instanceof AdapterInputError || e instanceof MoneyParseError) return fail(e instanceof MoneyParseError ? "Enter refund amounts like 25.00." : e.message);
    throw e;
  }
}
