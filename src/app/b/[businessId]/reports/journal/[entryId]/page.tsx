import { notFound } from "next/navigation";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { postedEntries } from "@/core/journal";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { reportPage } from "@/lib/reports";
import { keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { voidEntry } from "../actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAVED: Record<string, string> = { posted: "Entry posted.", voided: "Entry voided. It no longer counts." };

// One journal entry posted by hand: its lines, who posted it, and Void.
export default async function EntryPage({ params, searchParams }: {
  params: Promise<{ businessId: string; entryId: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const { businessId, entryId } = await params;
  const q = await searchParams;
  if (!UUID.test(entryId)) notFound();
  const { m, ctx } = await reportPage(businessId, {});
  const entry = (await keptRead(m, "/reports/journal/entry#1", [businessId, entryId], (db) => postedEntries(db, businessId, { id: entryId })))[0];
  if (!entry) notFound();
  const money = (v: number) => (v === 0 ? "" : formatMoney(v, ctx.currency));
  const day = (d: string) => DateTime.fromISO(d).toFormat("LLL d, yyyy");
  const total = entry.lines.reduce((t, l) => t + l.debitMinor, 0);
  const base = `/b/${businessId}/reports`;

  return (
    <>
      <BackLink href={`${base}/journal?period=${entry.date.slice(0, 7)}&show=posted`}>Journal</BackLink>
      <PageHeader title={entry.memo} description={`${entry.opening ? "Opening balances" : "Journal entry"} · ${day(entry.date)}`} />
      {q.saved && SAVED[q.saved] && <p className="notice ok" role="status">{SAVED[q.saved]}</p>}
      {q.error && <p className="error" role="alert">{q.error}</p>}
      {entry.voided && (
        <p className="notice">
          Voided on {day(entry.voided.on)}{entry.voided.by ? ` by ${entry.voided.by}` : ""}{entry.voided.reason ? `: ${entry.voided.reason}` : "."} It no longer counts in any report.
        </p>
      )}
      <section className="card">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
            <tbody>
              {entry.lines.map((l, i) => (
                <tr key={i} className={entry.voided ? "voided" : undefined}>
                  <td>
                    {entry.voided ? l.name : <Link href={`${base}/ledger?account=${encodeURIComponent(l.account)}&period=${entry.date.slice(0, 7)}`}>{l.name}</Link>}
                    {l.note && <div className="hint">{l.note}</div>}
                  </td>
                  <td className="num">{money(l.debitMinor)}</td>
                  <td className="num">{money(l.creditMinor)}</td>
                </tr>
              ))}
              <tr className="sum"><td>Total</td><td className="num">{formatMoney(total, ctx.currency)}</td><td className="num">{formatMoney(total, ctx.currency)}</td></tr>
            </tbody>
          </table>
        </div>
        <p className="hint">Posted on {day(entry.postedOn)}{entry.postedBy ? ` by ${entry.postedBy}` : ""}.</p>
      </section>
      {!entry.voided && can(m.role, "postJournal") && (
        <section className="card">
          <details>
            <summary>Void this entry</summary>
            <p className="hint">A posted entry can&apos;t be edited. Voiding keeps it in the journal, struck through, and takes it out of every report. Post a new one to replace it.</p>
            <form action={voidEntry.bind(null, businessId, entry.id)}>
              <label htmlFor="reason">Why (optional)</label>
              <input id="reason" name="reason" maxLength={140} autoComplete="off" />
              <div className="submit-bar"><button className="danger" type="submit">Void entry</button></div>
            </form>
          </details>
        </section>
      )}
    </>
  );
}
