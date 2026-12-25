import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { listDeposits } from "@/core/reconcile";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { DayList, Money, PageHeader } from "@/components/ui";

/** How many deposits a phone shows before "Show older". */
const PHONE_FIRST = 40;

export default async function Deposits({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ older?: string }> }) {
  const { businessId } = await params;
  const older = (await searchParams).older === "1";
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const { deposits, currency } = await keptRead(m, "/deposits#1", [await params, await searchParams], async (db) => ({
    deposits: await listDeposits(db, businessId),
    currency: (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0].currency as string,
  }));
  const money = (v: number) => formatMoney(v, currency);
  // Phones: one row a deposit. A deposit that adds up and is at the bank says nothing more.
  const phone = older ? deposits : deposits.slice(0, PHONE_FIRST);
  const rows = phone.map((d) => {
    const diff = d.linkedNetMinor - d.netMinor;
    const flag = d.linkedCount > 0 && diff !== 0 ? `Off by ${money(Math.abs(diff))}` : !d.bankTransactionId ? "Not at the bank yet" : undefined;
    return {
      key: d.id,
      href: `/b/${businessId}/deposits/${d.id}`,
      title: DateTime.fromISO(d.arrivalOn).toFormat("LLL d, yyyy"),
      sub: d.linkedCount === 0 ? "No payments linked" : flag ? null : "Adds up, at the bank",
      flag,
      right: <Money amount={d.netMinor} currency={currency} />,
    };
  });
  return (
    <>
      <PageHeader
        title="Deposits"
        description="Each deposit from a card processor or store, checked two ways: do the payments, fees and refunds it covers add up to the amount deposited, and has it been found on a bank statement?"
      />
      <DayList
        groups={rows.length ? [{ key: "all", rows }] : []}
        empty="No deposits yet."
        foot={deposits.length > phone.length && <Link className="day-more" href="?older=1">Show older</Link>}
      />
      <div className="card wide-shell-only">
        <table>
          <thead><tr><th>Arrived</th><th>Adds up?</th><th>At the bank?</th><th className="num">Deposited</th></tr></thead>
          <tbody>
            {deposits.length === 0 && (
              <tr><td colSpan={4} className="hint">No deposits yet. <Link href={`/b/${businessId}/import`}>Import a deposit report</Link></td></tr>
            )}
            {deposits.map((d) => {
              const diff = d.linkedNetMinor - d.netMinor;
              return (
                <tr key={d.id}>
                  <td className="nowrap"><Link href={`/b/${businessId}/deposits/${d.id}`}>{DateTime.fromISO(d.arrivalOn).toFormat("LLL d, yyyy")}</Link><div className="hint">{d.reference}</div></td>
                  <td>{d.linkedCount === 0 ? <span className="badge">No payments linked</span> : diff === 0 ? <span className="badge ok">Yes</span> : <span className="badge warn">Off by {money(Math.abs(diff))}</span>}</td>
                  <td>{d.bankTransactionId ? <span className="badge ok">Matched</span> : <span className="badge">Not yet</span>}</td>
                  <td className="num">{money(d.netMinor)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {deposits.length === 200 && <p className="hint">Showing the 200 most recent.</p>}
      </div>
    </>
  );
}
