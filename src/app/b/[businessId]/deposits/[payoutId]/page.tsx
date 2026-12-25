import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { depositDetail } from "@/core/reconcile";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { confirmMatch, removeMatch } from "../../bank/actions";
import { BackLink, PageHeader } from "@/components/ui";

const KINDS = { payment: "Payment", fee: "Fee", refund: "Refund" };

export default async function Deposit({ params }: { params: Promise<{ businessId: string; payoutId: string }> }) {
  const { businessId, payoutId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") || !/^[0-9a-f-]{36}$/.test(payoutId)) notFound();
  const d = await keptRead(m, "/deposits/[payoutId]#1", [await params], (db) => depositDetail(db, businessId, payoutId));
  if (!d) notFound();
  const money = (v: number) => formatMoney(v, d.currency);
  const day = (iso: string) => DateTime.fromISO(iso).toFormat("LLL d");
  const diff = d.linkedNetMinor - d.netMinor;
  const canMatch = can(m.role, "recordExpense");
  const compare: [string, number, number][] = [
    ["Payments", d.reported.grossMinor, d.linked.paymentsMinor],
    ["Fees", 0 - d.reported.feesMinor, 0 - d.linked.feesMinor],
    ["Refunds", 0 - d.reported.refundsMinor, 0 - d.linked.refundsMinor],
  ];

  return (
    <>
      <BackLink href={`/b/${businessId}/deposits`}>Deposits</BackLink>
      <PageHeader
        title={`Deposit of ${money(d.netMinor)}`}
        description={<>Arrived {DateTime.fromISO(d.arrivalOn).toFormat("LLLL d, yyyy")} · {d.reference}{d.account && ` · to ${d.account}`}</>}
      />

      <section className="card">
        <h2>Does it add up?</h2>
        <p className="hint">What the processor reported, next to the payments, fees and refunds linked to this deposit here.</p>
        {d.linkedCount === 0 ? (
          <p className="notice">No payments are linked to this deposit yet. Import the payments export that covers it, with its deposit ID column chosen.</p>
        ) : diff === 0 ? (
          <p className="notice ok" role="status">Yes. The payments, fees and refunds linked to this deposit come to exactly {money(d.netMinor)}.</p>
        ) : (
          <p className="error" role="alert">
            Off by {money(Math.abs(diff))}. The linked items come to {money(d.linkedNetMinor)}, and the processor reported {money(d.netMinor)}.
            A payment, fee or refund is probably missing from what has been imported.
          </p>
        )}
        <table>
          <thead><tr><th /><th className="num">Reported</th><th className="num">Linked</th></tr></thead>
          <tbody>
            {compare.map(([label, reported, linked]) => (
              <tr key={label}>
                <td>{label}</td>
                <td className="num">{money(reported)}</td>
                <td className="num">{reported === linked ? money(linked) : <strong>{money(linked)}</strong>}</td>
              </tr>
            ))}
            <tr className="sum"><td>Deposited</td><td className="num">{money(d.netMinor)}</td><td className="num">{money(d.linkedNetMinor)}</td></tr>
          </tbody>
        </table>
      </section>

      <section className="card">
        <h2>At the bank</h2>
        {d.bank ? (
          <>
            <p>Matched to “{d.bank.description}” on {day(d.bank.postedOn)} in {d.bank.account}.</p>
            {canMatch && <form action={removeMatch.bind(null, businessId, d.bank.id)}><button className="link" type="submit">Undo match</button></form>}
          </>
        ) : d.candidates.length === 0 ? (
          <p className="hint">
            No unmatched bank line for {money(d.netMinor)} within a few days of the arrival date.{" "}
            <Link href={`/b/${businessId}/import`}>Import the statement</Link> that covers it.
          </p>
        ) : (
          <>
            <p className="hint">{d.candidates.length === 1 ? "This bank line is" : "These bank lines are"} the same amount and close in date:</p>
            <table>
              <tbody>
                {d.candidates.map((c) => (
                  <tr key={c.id}>
                    <td>{day(c.postedOn)}</td>
                    <td>{c.description}<div className="hint">{c.account}</div></td>
                    {canMatch && (
                      <td className="num">
                        <form action={confirmMatch.bind(null, businessId, c.id, "deposit", d.id)}><button className="link" type="submit">Match</button></form>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="card">
        <h2>What it covers</h2>
        <table>
          <tbody>
            {d.items.length === 0 && <tr><td className="hint">Nothing linked yet.</td></tr>}
            {d.items.map((i, n) => (
              <tr key={n}><td>{day(i.date)}</td><td>{i.description}</td><td>{KINDS[i.type]}</td><td className="num">{money(i.amountMinor)}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
