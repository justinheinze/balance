"use server";
import { DateTime } from "luxon";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { adjustBalance, redeemSessions, voidRedemption } from "@/core/liabilities";
import { MoneyParseError, parseAmount } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, whyNot } from "@/lib/session";

const UUID = /^[0-9a-f-]{36}$/;

/** Why a database refusal happened, in words for the person at the desk. */
function friendly(e: unknown): string {
  const m = e instanceof Error ? e.message : "";
  if (/no sessions left|session(s)? (is|are) left|between 1 and 100/.test(m)) return m;
  if (/row-level security|permission denied/.test(m)) return "Your role can't do that.";
  if (/Pick a date|Enter an amount|expired balance/.test(m)) return m;
  return "That couldn't be saved. Try again.";
}

function back(path: string, key: "error" | "saved", value: string): never {
  redirect(`${path}?${key}=${encodeURIComponent(value)}`);
}

/** Marks sessions used from a package. Today's use gets the current time; an earlier one is dated at noon. */
export async function recordSessionUse(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const packageId = String(form.get("packageId") ?? "");
  const returnTo = String(form.get("returnTo") ?? "") === "list" ? `/b/${businessId}/packages` : `/b/${businessId}/packages/${packageId}`;
  if (!can(m.role, "useSessions") || !UUID.test(packageId)) back(returnTo, "error", whyNot(m, "Your role can't use sessions."));
  const sessions = Number(form.get("sessions") ?? 1);
  const practitionerId = String(form.get("practitionerId") ?? "");
  let error: string | null = null;
  try {
    await ledger.tx(m.actor, async (db) => {
      const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string;
      const now = DateTime.now().setZone(tz);
      const typed = String(form.get("date") ?? "");
      const day = typed ? DateTime.fromISO(typed, { zone: tz }) : now;
      if (!day.isValid || day.startOf("day") > now) throw new Error("Pick a date");
      const when = day.hasSame(now, "day") ? now : day.set({ hour: 12 });
      await redeemSessions(db, businessId, {
        packageId, occurredAt: when.toISO()!, sessions, practitionerId: UUID.test(practitionerId) ? practitionerId : null,
      });
    });
  } catch (e) {
    error = friendly(e);
  }
  revalidatePath(`/b/${businessId}`, "layout");
  if (error) back(returnTo, "error", error);
  back(returnTo, "saved", sessions === 1 ? "Session used." : `${sessions} sessions used.`);
}

/** Undoes a session used by mistake. Owner or bookkeeper. */
export async function undoSession(businessId: string, packageId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const path = `/b/${businessId}/packages/${packageId}`;
  const id = String(form.get("id") ?? "");
  if (!can(m.role, "adjustBalances") || !UUID.test(id)) back(path, "error", "Only an owner or bookkeeper can undo a session.");
  let error: string | null = null;
  try {
    await ledger.tx(m.actor, (db) => voidRedemption(db, businessId, id, "Undone"));
  } catch (e) {
    error = friendly(e);
  }
  revalidatePath(`/b/${businessId}`, "layout");
  if (error) back(path, "error", error);
  back(path, "saved", "Session undone.");
}

/**
 * Corrects a gift card or package balance, or records part of one as expired.
 * The amount typed is what's no longer owed (expired) or the change (correction).
 * The app never does this on its own.
 */
export async function adjust(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const kind = form.get("kind") === "package" ? "package" : "gift_card";
  const targetId = String(form.get("targetId") ?? "");
  const path = kind === "package" && UUID.test(targetId) ? `/b/${businessId}/packages/${targetId}` : `/b/${businessId}/gift-cards`;
  if (!can(m.role, "adjustBalances")) back(path, "error", "Only an owner or bookkeeper can change a balance.");
  const reason = form.get("reason") === "expired" ? "expired" : "correction";
  const direction = form.get("direction") === "up" ? 1 : -1;
  let error: string | null = null;
  try {
    const amount = Math.abs(parseAmount(String(form.get("amount") ?? "").trim(), String(form.get("currency") ?? "USD")));
    const amountMinor = reason === "expired" ? -amount : direction * amount;
    await ledger.tx(m.actor, (db) => adjustBalance(db, businessId, {
      kind, reason, occurredOn: String(form.get("date") ?? ""), amountMinor,
      giftCardId: kind === "gift_card" && UUID.test(targetId) ? targetId : null,
      packageId: kind === "package" && UUID.test(targetId) ? targetId : null,
      note: String(form.get("note") ?? ""),
    }));
  } catch (e) {
    error = e instanceof MoneyParseError ? "Enter an amount like 25.00." : friendly(e);
  }
  revalidatePath(`/b/${businessId}`, "layout");
  if (error) back(path, "error", error);
  back(path, "saved", reason === "expired" ? "Recorded as expired." : "Balance corrected.");
}
