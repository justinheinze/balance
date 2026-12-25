import { IntentLink as Link } from "@/components/IntentLink";
import { BrandMark } from "@/components/ui";
import { signOut } from "@/lib/auth";
import { pool } from "@/lib/db";
import { onlyOwnerOf } from "@/lib/leaving";
import { homeFor, myBusinesses, requireUserId } from "@/lib/session";
import { deleteMyAccount, signOutEverywhere } from "./actions";

export const metadata = { title: "Your account" };

// The signed-in person, apart from any business: signing out, signing out
// everywhere, and deleting the account. It has to be reachable with no
// business at all, which is what someone has left after deleting their only one.
export default async function Account({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const userId = await requireUserId();
  const [email, businesses, mine] = await Promise.all([
    pool.query("SELECT email FROM auth.users WHERE id = $1", [userId]).then((r) => (r.rows[0]?.email as string | undefined) ?? ""),
    myBusinesses(userId),
    onlyOwnerOf(userId),
  ]);
  return (
    <main className="signin picker">
      <div className="brand standalone"><BrandMark />two pans</div>
      <h1>Your account</h1>
      {q.gone && <p className="notice ok" role="status">The business and everything in it was deleted.</p>}
      <section className="card">
        <p>Signed in as <strong>{email}</strong>.</p>
        {businesses.length > 0 ? (
          <ul className="plain">
            {businesses.map((b) => <li key={b.businessId}><Link href={homeFor(b)}>{b.name}</Link></li>)}
          </ul>
        ) : (
          <p className="hint">You don&apos;t belong to a business here.</p>
        )}
        <p><Link href="/onboarding">Set up {businesses.length > 0 ? "another" : "a"} business</Link></p>
        <div className="field-row">
          <form action={async () => { "use server"; await signOut({ redirectTo: "/signin" }); }}><button type="submit">Sign out</button></form>
          <form action={signOutEverywhere}><button type="submit">Sign out everywhere</button></form>
        </div>
        <p className="hint">
          Sign out everywhere ends your sign-in on every phone and computer, this one included, within a minute.
          Use it if a device was lost. Assistants you connected stay connected; remove those under Settings, then AI.
        </p>
      </section>
      <section className="card" id="delete">
        <h2>Delete your account</h2>
        <p>
          Removes your email, name, passkeys and linked sign-ins, ends your access to every business, and disconnects your assistants.
          It can&apos;t be undone. What you entered in businesses that still exist stays in their books, without your name.
        </p>
        {mine.length > 0 ? (
          <>
            <p className="notice">
              You are the only owner of {mine.length === 1 ? "this business" : "these businesses"}. Delete {mine.length === 1 ? "it" : "each"} under its Settings, then Your data,
              or make someone else an owner under Members, before deleting your account.
            </p>
            <ul className="plain">
              {mine.map((b) => <li key={b.businessId}><Link href={`/b/${b.businessId}/settings/data`}>{b.name}</Link></li>)}
            </ul>
          </>
        ) : (
          <details open={Boolean(q.problem)}>
            <summary>Delete my account</summary>
            {q.problem === "email" && <p className="error" role="alert">That isn&apos;t the email you&apos;re signed in with. Nothing was deleted.</p>}
            {q.problem === "owner" && <p className="error" role="alert">You still own a business on your own. Delete it or add another owner first.</p>}
            <form action={deleteMyAccount}>
              <label>
                Type your email to confirm
                <input name="email" type="email" autoComplete="off" required placeholder={email} />
              </label>
              <button className="danger" type="submit">Delete my account for good</button>
            </form>
          </details>
        )}
      </section>
    </main>
  );
}
