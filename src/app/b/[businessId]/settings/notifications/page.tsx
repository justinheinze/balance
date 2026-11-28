import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { pushPublicKey } from "@/lib/push";
import { requireMembership } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { NotificationsForm } from "./NotificationsForm";

// Notifications on this device: new things in the Inbox, and a year-end
// package finished building. Each member chooses for themselves.
export default async function Notifications({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const key = pushPublicKey();
  const { prefs, devices } = await ledger.tx(m.actor, async (db) => ({
    prefs: (await db.query("SELECT inbox, year_end FROM notification_prefs WHERE business_id = $1 AND user_id = $2", [businessId, m.actor.userId])).rows[0],
    devices: (await db.query("SELECT endpoint, device FROM push_subscriptions ORDER BY created_at")).rows as { endpoint: string; device: string }[],
  }));
  return (
    <>
      <PageHeader title="Notifications"
        description="A short note on your phone or computer when something needs you. Notifications never show amounts, clients or vendors, since they can appear on a lock screen." />
      {key ? (
        <NotificationsForm businessId={businessId} publicKey={key} devices={devices}
          topics={{ inbox: can(m.role, "reviewInbox"), yearEnd: can(m.role, "exportData") }}
          prefs={{ inbox: prefs?.inbox ?? true, yearEnd: prefs?.year_end ?? true }} />
      ) : (
        <section className="card">
          <p>Notifications aren&apos;t set up on this copy of balance.</p>
          <p className="hint">Whoever runs it adds <code>VAPID_PUBLIC_KEY</code> and <code>VAPID_PRIVATE_KEY</code> (run <code>node scripts/vapid-keys.mjs</code> to make them). They&apos;re free and need no account.</p>
        </section>
      )}
    </>
  );
}
