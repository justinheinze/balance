import { IntentLink as Link } from "@/components/IntentLink";
import { PageHeader } from "@/components/ui";
import { can } from "@/core/roles";
import { requireMembership, canExport } from "@/lib/session";
import { deleteThisBusiness } from "./actions";

// Your data: taking it with you, and deleting it. Every member sees this
// screen; deleting the business is for an owner. It works the same when the
// business is read-only until it's paid for, so nobody's books are held hostage.
export default async function YourData({ params, searchParams }: {
  params: Promise<{ businessId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  const base = `/b/${businessId}`;
  const owner = m.realRole === "owner";
  return (
    <>
      <PageHeader title="Your data" description="The books belong to the business. Take a copy whenever you like, and delete them when you're done." />
      <section className="card">
        <h2>Download the books</h2>
        {canExport(m) ? (
          <p>
            <Link href={`${base}/export`}>Export</Link> has every record as spreadsheet files, and the year-end package with the reports and receipts for a tax year.
            Nothing is held back, and it works whether or not the business is being paid for.
          </p>
        ) : (
          <p>An owner or the accountant can download every record under Export.</p>
        )}
      </section>
      <section className="card">
        <h2>Your account</h2>
        <p>Sign out everywhere, or delete your own account, on <Link href="/account">Your account</Link>. That is about you, not this business.</p>
      </section>
      {owner && (
        <section className="card" id="delete">
          <h2>Delete this business</h2>
          <p>
            Deletes {m.name} and everything in it: every record, receipt and report, the connections to your bank and other sources, and every member&apos;s access.
            {m.billing ? " Its subscription is ended first, so nothing more is charged." : ""} It can&apos;t be undone and nothing is kept, so download the books first if you may need them.
          </p>
          <details open={Boolean(q.problem)}>
            <summary>Delete {m.name}</summary>
            {q.problem === "name" && <p className="error" role="alert">That isn&apos;t the business&apos;s name. Nothing was deleted.</p>}
            {q.problem === "billing" && <p className="error" role="alert">The subscription couldn&apos;t be ended just now, so nothing was deleted. Try again in a minute.</p>}
            <form action={deleteThisBusiness.bind(null, businessId)}>
              <label>
                Type the business&apos;s name to confirm
                <input name="name" autoComplete="off" required placeholder={m.name} />
              </label>
              <button className="danger" type="submit">Delete this business for good</button>
            </form>
          </details>
        </section>
      )}
    </>
  );
}
