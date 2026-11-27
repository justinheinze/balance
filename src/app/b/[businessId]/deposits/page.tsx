import Link from "next/link";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { listDeposits } from "@/core/reconcile";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

export default async function Deposits({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const { deposits, currency } = await ledger.tx(m.actor, async (db) => ({
    deposits: await listDeposits(db, businessId),
    currency: (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0].currency as string,
  }));
  const money = (v: number) => formatMoney(v, currency);
  return (
    <>
      <h1>Deposits</h1>
      <p className="hint">
        Each deposit from a card processor, checked two ways: do the payments, fees and refunds it covers add up to the
        amount deposited, and has it been found on a bank statement?
      </p>
      <div className="card">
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
                  <td><Link href={`/b/${businessId}/deposits/${d.id}`}>{DateTime.fromISO(d.arrivalOn).toFormat("LLL d, yyyy")}</Link><div className="hint">{d.reference}</div></td>
                  <td>{d.linkedCount === 0 ? <span className="hint">No payments linked</span> : diff === 0 ? "Yes" : <strong>Off by {money(Math.abs(diff))}</strong>}</td>
                  <td>{d.bankTransactionId ? "Matched" : <span className="hint">Not yet</span>}</td>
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
