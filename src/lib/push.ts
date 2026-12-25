import "server-only";
import { sendNotification } from "web-push";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { loadInbox } from "@/core/inbox";
import { can } from "@/core/roles";
import type { Actor } from "@/core/ledger";
import { ledger, pool } from "./db";
import { myBusinesses } from "./session";

// Notifications on the installed app, through Web Push: the browser's own
// push service (Apple, Google, Mozilla) delivers them, signed with this
// copy's VAPID key pair. No paid service and no account. Off when the keys
// aren't set (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, .env.example).
//
// A notification shows on a lock screen, so it says only what kind of thing
// is waiting, never an amount, a client or a vendor.

export function pushPublicKey(): string | null {
  const pub = process.env.VAPID_PUBLIC_KEY?.trim();
  return pub && process.env.VAPID_PRIVATE_KEY?.trim() ? pub : null;
}

function subject(): string {
  const s = process.env.VAPID_SUBJECT?.trim();
  if (s) return s;
  const app = process.env.APP_URL?.trim();
  return app?.startsWith("https://") ? app : "mailto:notifications@twopans.invalid";
}

export interface PushMessage {
  title: string;
  body: string;
  /** Where tapping it opens, a path on this site. */
  url: string;
  /** Replaces an earlier notification with the same tag instead of stacking. */
  tag: string;
}

/** Sends to every device the member turned notifications on. Returns how many took it. */
export async function notifyMember(actor: Actor, msg: PushMessage): Promise<number> {
  const pub = pushPublicKey();
  if (!pub) return 0;
  const subs = await ledger.tx(actor, async (db) => (await db.query("SELECT id, endpoint, p256dh, auth FROM push_subscriptions")).rows);
  let sent = 0;
  const gone: string[] = [];
  const ok: string[] = [];
  await Promise.all(subs.map(async (s) => {
    try {
      await sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(msg),
        { vapidDetails: { subject: subject(), publicKey: pub, privateKey: process.env.VAPID_PRIVATE_KEY!.trim() }, TTL: 24 * 3600, urgency: "normal", topic: msg.tag.slice(0, 32) },
      );
      sent++;
      ok.push(s.id);
    } catch (e) {
      // The device turned notifications off or the browser was reset: forget it.
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) gone.push(s.id);
    }
  }));
  if (gone.length || ok.length) {
    await ledger.tx(actor, async (db) => {
      if (gone.length) await db.query("DELETE FROM push_subscriptions WHERE id = ANY($1)", [gone]);
      if (ok.length) await db.query("UPDATE push_subscriptions SET last_sent_at = now() WHERE id = ANY($1)", [ok]);
    });
  }
  return sent;
}

/** How many things are in this business's Inbox, read as the member. */
async function inboxCount(actor: Actor): Promise<number> {
  return ledger.tx(actor, async (db) => {
    const p = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS} FROM business_profiles WHERE business_id = $1`, [actor.businessId])).rows[0];
    const { features } = planFor(p);
    return (await loadInbox(db, actor.businessId, { bank: features.bank, deposits: features.deposits })).items.length;
  });
}

/**
 * After the daily sync: tells each member who asked when their Inbox has
 * more in it than last time they were told. Runs as each member.
 */
export async function notifyInboxes(): Promise<{ checked: number; notified: number }> {
  if (!pushPublicKey()) return { checked: 0, notified: 0 };
  const { rows } = await pool.query("SELECT business_id, user_id FROM app.notifications_due()");
  let notified = 0;
  for (const r of rows) {
    const actor: Actor = { userId: r.user_id, businessId: r.business_id };
    try {
      const m = (await myBusinesses(actor.userId)).find((b) => b.businessId === actor.businessId);
      if (!m || !can(m.role, "reviewInbox")) continue;
      const count = await inboxCount(actor);
      const last = await ledger.tx(actor, async (db) => {
        const prev = (await db.query("SELECT last_inbox_count FROM notification_prefs WHERE business_id = $1 AND user_id = $2", [actor.businessId, actor.userId])).rows[0];
        await db.query("UPDATE notification_prefs SET last_inbox_count = $3 WHERE business_id = $1 AND user_id = $2", [actor.businessId, actor.userId, count]);
        return Number(prev?.last_inbox_count ?? 0);
      });
      if (count > last) {
        const sent = await notifyMember(actor, {
          title: m.name,
          body: count === 1 ? "1 thing to look at in your Inbox" : `${count} things to look at in your Inbox`,
          url: `/b/${actor.businessId}/inbox`,
          tag: `inbox-${actor.businessId}`,
        });
        if (sent) notified++;
      }
    } catch {
      // One member's trouble shouldn't stop the rest.
    }
  }
  return { checked: rows.length, notified };
}

/** A year-end package finished building: tell the member who asked, if they want to know. */
export async function notifyPackageReady(actor: Actor): Promise<void> {
  if (!pushPublicKey()) return;
  try {
    const wants = await ledger.tx(actor, async (db) => (await db.query(
      "SELECT 1 FROM notification_prefs WHERE business_id = $1 AND user_id = $2 AND year_end", [actor.businessId, actor.userId],
    )).rowCount);
    if (!wants) return;
    await notifyMember(actor, { title: "Year-end package ready", body: "It's ready to download or share with your preparer.", url: `/b/${actor.businessId}/export`, tag: `yearend-${actor.businessId}` });
  } catch {}
}
