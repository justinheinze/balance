import { pool } from "@/lib/db";
import { listPasskeys } from "@/lib/passkeys";
import { requireMembership } from "@/lib/session";
import { signInMethods } from "@/lib/signin-methods";
import { PageHeader } from "@/components/ui";
import { deletePasskey } from "./actions";
import { AddPasskey } from "./PasskeyForms";

const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

// How you sign in: passkeys you've added, and whether a Google account is
// linked. It's about you, not the business, so every member sees it.
export default async function SignInSettings({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const userId = m.actor.userId;
  const [passkeys, user, google] = await Promise.all([
    listPasskeys(userId),
    pool.query("SELECT email FROM auth.users WHERE id = $1", [userId]).then((r) => r.rows[0]),
    pool.query("SELECT 1 FROM auth.accounts WHERE user_id = $1 AND provider = 'google' LIMIT 1", [userId]).then((r) => r.rowCount! > 0),
  ]);
  const methods = signInMethods();
  return (
    <>
      <PageHeader title="Sign-in and passkeys"
        description={`How you sign in as ${user?.email ?? "you"}. This is about you, so it applies to every business you belong to here.`} />
      <section className="card">
        <h2>Passkeys</h2>
        <p className="hint">
          A passkey lets you sign in with Face ID, Touch ID, Windows Hello or your phone, with no email to wait for and nothing to type.
          It can&apos;t be phished or reused on another site. Add one on each device you use, or let iCloud Keychain, Google Password
          Manager or your password manager carry it to your other devices.
        </p>
        {passkeys.length > 0 && (
          <ul className="plain">
            {passkeys.map((p) => (
              <li key={p.id} style={{ justifyContent: "space-between" }}>
                <div>
                  <strong>{p.name}</strong>
                  <div className="hint">
                    Added {day(p.createdAt)}{p.lastUsedAt ? `, last used ${day(p.lastUsedAt)}` : ", not used yet"}
                    {p.backedUp ? ". Synced to your other devices" : ""}
                  </div>
                </div>
                <form action={deletePasskey.bind(null, businessId, p.id)}>
                  <button className="danger" type="submit">Remove</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <AddPasskey businessId={businessId} />
      </section>
      <section className="card">
        <h2>Other ways in</h2>
        <ul className="plain">
          {methods.google && <li>Google: {google ? "linked. Continue with Google signs you in." : `continue with Google using ${user?.email ?? "your address"} to link it.`}</li>}
          {methods.email && <li>A link emailed to {user?.email ?? "your address"}{methods.emailInLogs ? " (on this copy, it's printed in the server's log instead)" : ""}.</li>}
        </ul>
        <p className="hint">Removing a passkey here doesn&apos;t remove it from your device; you can delete it there in your passwords settings.</p>
      </section>
    </>
  );
}
