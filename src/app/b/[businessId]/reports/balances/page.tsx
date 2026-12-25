import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { liabilityBalances } from "@/core/liabilities";
import { owedAt } from "@/core/invoices";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { atOnce } from "@/core/ahead";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

// Money the business holds for someone else, as of the end of a day: unspent
// gift cards, unused packages, and other liability categories such as sales
// tax collected. A balance sheet line for the preparer.
export default async function Balances({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ asOf?: string }>;
}) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const q = await searchParams;
  const { b, end, today, receivable } = await keptRead(m, "/reports/balances#1", [await params, await searchParams], async (db) => {
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string;
    const today = DateTime.now().setZone(tz).toISODate()!;
    const end = q.asOf && ISO.test(q.asOf) && DateTime.fromISO(q.asOf).isValid ? q.asOf : today;
    const after = DateTime.fromISO(end).plus({ days: 1 }).toISODate()!;
    const [issued, b] = await atOnce(db, [
      () => db.query("SELECT 1 FROM invoices WHERE business_id = $1 AND issued_at IS NOT NULL LIMIT 1", [businessId]),
      () => liabilityBalances(db, businessId, after),
    ]);
    return { b, end, today, receivable: issued.rows[0] ? await owedAt(db, businessId, after) : null };
  });
  const money = (v: number) => formatMoney(v, b.currency);
  const label = DateTime.fromISO(end).toFormat("LLL d, yyyy");
  const yearEnd = `${Number(today.slice(0, 4)) - 1}-12-31`;
  const packages = b.packages.items.filter((p) => p.balanceMinor !== 0);
  const otherTotal = b.other.reduce((t, c) => t + c.balanceMinor, 0);
  const total = b.giftCards.totalMinor + b.packages.totalMinor + otherTotal + b.paidAheadMinor;

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader title="Balances owed" description="Money you're holding for clients or others: gift cards, unused packages and amounts collected for someone else." />
      <h2 className="print-only">As of the end of {label}</h2>
      <form className="filter-row no-print" method="get">
        <label htmlFor="asOf">As of the end of</label>
        <input id="asOf" name="asOf" type="date" defaultValue={end} max={today} />
        <button type="submit">Show</button>
        {end !== yearEnd && <Link href={`?asOf=${yearEnd}`}>Last year end</Link>}
      </form>

      <section className="card">
        <h2>Gift cards</h2>
        <div className="table-wrap">
        <table>
          <tbody>
            {b.tracking === "per_card" && b.giftCards.cards.filter((c) => c.balanceMinor !== 0).map((c) => (
              <tr key={c.giftCardId ?? "none"}><td>{c.reference}</td><td className="num">{money(c.balanceMinor)}</td></tr>
            ))}
            <tr className="sum"><td>Unspent gift cards</td><td className="num">{money(b.giftCards.totalMinor)}</td></tr>
          </tbody>
        </table>
        </div>
      </section>

      <section className="card">
        <h2>Packages and memberships</h2>
        <div className="table-wrap">
        <table>
          <thead><tr><th>Client and package</th><th className="num">Sessions left</th><th className="num">Owed</th></tr></thead>
          <tbody>
            {packages.length === 0 && <tr><td colSpan={3} className="hint">Nothing owed on packages as of {label}.</td></tr>}
            {packages.map((p) => (
              <tr key={p.id}>
                <td><Link href={`/b/${businessId}/packages/${p.id}`}>{p.client ?? "No client"}</Link><div className="hint">{p.name}</div></td>
                <td className="num">{p.sessionsTotal - p.sessionsUsed} of {p.sessionsTotal}</td>
                <td className="num">{money(p.balanceMinor)}</td>
              </tr>
            ))}
            <tr className="sum"><td colSpan={2}>Unused packages</td><td className="num">{money(b.packages.totalMinor)}</td></tr>
          </tbody>
        </table>
        </div>
      </section>

      {b.other.length > 0 && (
        <section className="card">
          <h2>Held for others</h2>
          <div className="table-wrap">
          <table>
            <thead><tr><th>Category</th><th className="num">In</th><th className="num">Paid out</th><th className="num">Owed</th></tr></thead>
            <tbody>
              {b.other.map((c) => (
                <tr key={c.categoryId}><td>{c.name}</td><td className="num">{money(c.inMinor)}</td><td className="num">{money(c.outMinor)}</td><td className="num">{money(c.balanceMinor)}</td></tr>
              ))}
              <tr className="sum"><td colSpan={3}>Held for others</td><td className="num">{money(otherTotal)}</td></tr>
            </tbody>
          </table>
          </div>
        </section>
      )}

      {b.paidAheadMinor !== 0 && (
        <section className="card">
          <h2>Paid ahead by subscribers</h2>
          <div className="table-wrap">
          <table>
            <tbody>
              <tr><td>Subscriptions paid for several months at once, not yet counted as income</td><td className="num">{money(b.paidAheadMinor)}</td></tr>
            </tbody>
          </table>
          </div>
          <p className="hint">On an accrual basis these count a month at a time on the profit and loss.</p>
        </section>
      )}

      <section className="card">
        <div className="table-wrap">
        <table>
          <tbody>
            <tr className="sum net"><td>Total owed as of {label}</td><td className="num">{money(total)}</td></tr>
          </tbody>
        </table>
        </div>
        <p className="hint">
          two pans never writes off unused gift cards or packages on its own. When they can count as income, and whether any have to be
          reported to the state, is a question for your preparer. Record one as expired from its gift card or package page.
        </p>
      </section>

      {receivable !== null && (
        <section className="card">
          <h2>Owed to you</h2>
          <div className="table-wrap">
          <table>
            <tbody>
              <tr className="sum"><td>Unpaid on invoices issued by {label}</td><td className="num">{money(receivable)}</td></tr>
            </tbody>
          </table>
          </div>
          <p className="hint">The other way round: money clients owe the business. <Link href={`/b/${businessId}/invoices`}>See who owes what</Link>.</p>
        </section>
      )}
    </>
  );
}
