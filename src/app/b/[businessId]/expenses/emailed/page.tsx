import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { addressFor, mailboxKey, waitingReceipts } from "@/core/emailed-receipts";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { emailedReceiptsReady, inbound } from "@/lib/emailed-receipts";
import { files } from "@/lib/files";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { attachTo, makeAddress, notAReceipt, replaceAddress } from "./actions";

const short = (iso: string) => DateTime.fromISO(iso).toFormat("LLL d");
const KIND: Record<string, string> = { "application/pdf": "PDF", "text/plain": "Email", "image/jpeg": "Photo", "image/png": "Picture", "image/heic": "Photo", "image/webp": "Picture" };

// Receipts by email: the business's private address, and what has arrived at
// it and still needs an expense.
export default async function Emailed({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ filed?: string; problem?: string; replaced?: string }> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const editable = can(m.role, "recordExpense");
  const { key, waiting, currency, tz } = await keptRead(m, "/expenses/emailed#1", [await params, await searchParams], async (db) => {
    const b = (await db.query("SELECT currency, time_zone FROM businesses WHERE id = $1", [businessId])).rows[0];
    return { key: editable ? await mailboxKey(db, businessId, false) : null, waiting: await waitingReceipts(db, businessId), currency: b.currency as string, tz: b.time_zone as string };
  });
  const money = (v: number) => formatMoney(v, currency);
  const base = `/b/${businessId}`;
  const ready = emailedReceiptsReady();

  return (
    <>
      <BackLink href={`${base}/expenses`}>Expenses</BackLink>
      <PageHeader title="Receipts by email" description="Forward a receipt, or have a vendor send it straight here, and it waits on this page until it has an expense." />
      {q.filed && /^[0-9a-f-]{36}$/.test(q.filed) && <p className="notice ok" role="status">Receipt attached. <Link href={`${base}/expenses/${q.filed}`}>Open the expense</Link></p>}
      {q.replaced && <p className="notice ok" role="status">That&apos;s a new address. Mail to the old one no longer arrives.</p>}
      {q.problem && <p className="notice" role="alert">{q.problem.slice(0, 200)}</p>}

      {!ready ? (
        <section className="card">
          <h2>Not set up on this copy of two pans</h2>
          <p>{!inbound ? "Receiving email needs a mail service that can take mail in." : "Receiving email needs file storage for the receipts."} Whoever runs this copy can turn it on by following <strong>Receipts by email</strong> in the README. Until then, add receipts from the expense itself.</p>
          {!files && inbound && <p className="hint">Mail is set up, but there is nowhere to keep files yet.</p>}
        </section>
      ) : editable && (
        <section className="card">
          <h2>Your address</h2>
          {key ? (
            <>
              <p className="mailbox-address"><code>{addressFor(key, inbound!.domain)}</code></p>
              <p className="hint">Anyone with this address can put a file on this page, so share it only with vendors you want receipts from. A PDF or photo attached to the email is kept; an email with no attachment is kept as its text.</p>
              <form action={replaceAddress.bind(null, businessId)} className="add-row"><button type="submit">Get a new address</button></form>
            </>
          ) : (
            <>
              <p>This business doesn&apos;t have an address yet.</p>
              <form action={makeAddress.bind(null, businessId)}><button className="primary" type="submit">Get an address</button></form>
            </>
          )}
        </section>
      )}

      <section className="card">
        <h2>Waiting for an expense</h2>
        {waiting.length === 0 ? <p className="empty">{ready ? "Nothing waiting. Receipts you send to the address show up here within a minute or so." : "Nothing waiting."}</p> : (
          <ul className="plain-list emailed">
            {waiting.map((w) => {
              const g = w.guess;
              const read = [g.totalMinor !== null && money(g.totalMinor), g.on && short(g.on), g.vendor].filter(Boolean).join(", ");
              return (
                <li key={w.id}>
                  <div className="emailed-head">
                    <div className="grow">
                      <strong><a href={`${base}/expenses/emailed/${w.id}`} target="_blank" rel="noreferrer">{w.fileName ?? w.subject}</a></strong>
                      <span className="hint block">{KIND[w.contentType] ?? "File"} from {w.sender}, {DateTime.fromJSDate(w.receivedAt).setZone(tz).toFormat("LLL d, h:mm a")}{w.fileName ? `. "${w.subject}"` : ""}</span>
                      {read && <span className="hint block">Read off the email: {read}. Check it against the receipt.</span>}
                    </div>
                  </div>
                  {editable && (
                    <div className="emailed-actions">
                      {w.matches.map((x) => (
                        <form key={x.expenseId} action={attachTo.bind(null, businessId, w.id, x.expenseId)}>
                          <button type="submit" className={x === w.matches[0] ? "primary" : undefined}>Attach to {x.vendor ?? "the expense"}, {short(x.on)}, {money(x.amountMinor)}</button>
                        </form>
                      ))}
                      <Link className="button" href={`${base}/expenses/new?emailed=${w.id}`}>Record {w.matches.length ? "a new" : "the"} expense</Link>
                      <form action={notAReceipt.bind(null, businessId, w.id)}><button type="submit">Not a receipt</button></form>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {waiting.some((w) => w.matches.length > 0) && <p className="hint">An expense is offered when it has the same amount, a date within ten days and no receipt yet.</p>}
      </section>
    </>
  );
}
