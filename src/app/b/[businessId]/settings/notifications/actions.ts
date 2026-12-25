"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { notifyMember, pushPublicKey } from "@/lib/push";
import { requireMembership, canExport } from "@/lib/session";

const Subscription = z.object({
  endpoint: z.string().url().startsWith("https://").max(1000),
  keys: z.object({ p256dh: z.string().min(40).max(200), auth: z.string().min(10).max(100) }),
});

export type Result = { ok: true } | { ok: false; error: string };

/** This device allowed notifications: save it for the signed-in member, and start telling them about this business. */
export async function turnOn(businessId: string, sub: unknown, device: string): Promise<Result> {
  const m = await requireMembership(businessId);
  if (!pushPublicKey()) return { ok: false, error: "Notifications aren't set up on this copy of two pans." };
  const s = Subscription.safeParse(sub);
  if (!s.success) return { ok: false, error: "This browser gave an address two pans can't use. Try again, or use another browser." };
  await ledger.tx(m.actor, async (db) => {
    await db.query("SELECT app.save_push_subscription($1, $2, $3, $4)", [s.data.endpoint, s.data.keys.p256dh, s.data.keys.auth, device.slice(0, 60)]);
    await db.query("INSERT INTO notification_prefs (business_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [businessId, m.actor.userId]);
  });
  return { ok: true };
}

/** This device turned notifications off (or the person did): forget it. */
export async function turnOffDevice(businessId: string, endpoint: string): Promise<Result> {
  const m = await requireMembership(businessId);
  await ledger.tx(m.actor, (db) => db.query("DELETE FROM push_subscriptions WHERE endpoint = $1", [endpoint]));
  return { ok: true };
}

export async function savePrefs(businessId: string, prefs: { inbox: boolean; yearEnd: boolean }): Promise<Result> {
  const m = await requireMembership(businessId);
  await ledger.tx(m.actor, (db) => db.query(
    `INSERT INTO notification_prefs (business_id, user_id, inbox, year_end) VALUES ($1, $2, $3, $4)
     ON CONFLICT (business_id, user_id) DO UPDATE SET inbox = EXCLUDED.inbox, year_end = EXCLUDED.year_end, updated_at = now()`,
    [businessId, m.actor.userId, prefs.inbox && can(m.role, "reviewInbox"), prefs.yearEnd && canExport(m)],
  ));
  return { ok: true };
}

export async function sendTest(businessId: string): Promise<Result> {
  const m = await requireMembership(businessId);
  const sent = await notifyMember(m.actor, { title: "two pans", body: "Notifications are on for this device.", url: `/b/${businessId}/settings/notifications`, tag: "test" });
  return sent ? { ok: true } : { ok: false, error: "No device took it. Turn notifications on again on this device." };
}

/** The weekly summary and period reminders, for the signed-in member in this business. */
export async function saveSummaryPrefs(businessId: string, form: FormData): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) return;
  const weekly = form.get("weekly") === "on";
  const periods = form.get("periods") === "on";
  await ledger.tx(m.actor, (db) => db.query(
    `INSERT INTO notification_prefs (business_id, user_id, weekly_summary, period_reminders) VALUES ($1, $2, $3, $4)
     ON CONFLICT (business_id, user_id) DO UPDATE SET weekly_summary = EXCLUDED.weekly_summary, period_reminders = EXCLUDED.period_reminders, updated_at = now()`,
    [businessId, m.actor.userId, weekly, periods],
  ));
  revalidatePath(`/b/${businessId}/settings/notifications`);
}
