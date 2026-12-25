import { can } from "@/core/roles";
import { ledger, pool } from "@/lib/db";
import { pushPublicKey } from "@/lib/push";
import { requireMembership, keptRead, canExport } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { IntentLink as Link } from "@/components/IntentLink";
import { SettingToggle } from "@/components/settings/SettingToggle";
import { emailConfigured } from "@/lib/email";
import { NotificationsForm } from "./NotificationsForm";
import { saveSummaryPrefs } from "./actions";

// Notifications on this device: new things in the Inbox, and a year-end
// package finished building. Each member chooses for themselves.
export default async function Notifications({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const key = pushPublicKey();
  const email: string = (await pool.query("SELECT email FROM auth.users WHERE id = $1", [m.actor.userId])).rows[0]?.email ?? "your email";
  const { prefs, devices } = await keptRead(m, "/settings/notifications#1", [await params], async (db) => ({
    prefs: (await db.query("SELECT inbox, year_end, weekly_summary, period_reminders FROM notification_prefs WHERE business_id = $1 AND user_id = $2", [businessId, m.actor.userId])).rows[0],
    devices: (await db.query("SELECT endpoint, device FROM push_subscriptions ORDER BY created_at")).rows as { endpoint: string; device: string }[],
  }));
  return (
    <>
      <PageHeader title="Notifications"
        description="A short note on your phone or computer when something needs you. Notifications never show amounts, clients or vendors, since they can appear on a lock screen." />
      {key ? (
        <NotificationsForm businessId={businessId} publicKey={key} devices={devices}
          topics={{ inbox: can(m.role, "reviewInbox"), yearEnd: canExport(m) }}
          prefs={{ inbox: prefs?.inbox ?? true, yearEnd: prefs?.year_end ?? true }} />
      ) : (
        <section className="card">
          <p>Notifications aren&apos;t set up on this copy of two pans.</p>
          <p className="hint">Whoever runs it adds <code>VAPID_PUBLIC_KEY</code> and <code>VAPID_PRIVATE_KEY</code> (run <code>node scripts/vapid-keys.mjs</code> to make them). They&apos;re free and need no account.</p>
        </section>
      )}
      {can(m.role, "viewReports") && (
        <section className="card" id="summaries">
          <h2>Summaries and reminders</h2>
          <p className="hint">
            {emailConfigured()
              ? `Sent to ${email} after the morning sync, with the numbers. Devices with notifications on get a short note without them.`
              : "Email isn't set up on this copy of two pans, so these arrive as a short note on devices with notifications on."}
            {" "}You can always read <Link href={`/b/${businessId}/reports/week`}>last week&apos;s summary</Link> here.
          </p>
          <form action={saveSummaryPrefs.bind(null, businessId)} className="setting-autosave">
            <div className="setting-toggles">
              <SettingToggle name="weekly" label="My week, every Monday" defaultChecked={prefs?.weekly_summary ?? false}
                hint="What came in, went out and was kept last week, against the week before, and what's waiting in the Inbox." />
              <SettingToggle name="periods" label="When a period has ended" defaultChecked={prefs?.period_reminders ?? false}
                hint="An estimate period, a sales tax filing period or the year. It says where the numbers are; due dates are for your preparer or state to confirm." />
            </div>
            <button type="submit" className="toggles-save">Save</button>
          </form>
        </section>
      )}
    </>
  );
}
