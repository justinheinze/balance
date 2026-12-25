import { INVOICE_VIEWS } from "@/lib/kept";
import { randomUUID } from "node:crypto";
import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { formatQuantity, invoiceDetail, paymentCandidates } from "@/core/invoices";
import { formatMoney } from "@/core/money";
import { formatRate } from "@/core/sales-tax";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { appOrigin } from "@/lib/feeds";
import { businessToday } from "@/lib/invoices";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import {
  issueDraft, linkExistingPayment, recordPaymentOnInvoice, sendInvoice, undoWriteOff, unlinkInvoicePayment, voidOne, writeOffInvoice,
} from "../actions";
import { CopyLink } from "./CopyLink";
import { StatusBadge } from "../StatusBadge";

const TENDERS: [string, string][] = [["transfer", "Bank transfer"], ["check", "Check"], ["card", "Card"], ["cash", "Cash"], ["other", "Other"]];
const TENDER_LABEL = Object.fromEntries([...TENDERS, ["gift_card", "Gift card"]]);

export default async function Invoice({ params, searchParams }: { params: Promise<{ businessId: string; invoiceId: string }>; searchParams: Promise<{ problem?: string; done?: string }> }) {
  const { businessId, invoiceId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports") || !/^[0-9a-f-]{36}$/.test(invoiceId)) notFound();
  const today = await keptCall(m, "businessToday", [], () => businessToday(m.actor));
  const data = await keptRead(m, "/invoices/[invoiceId]#1", [await params, await searchParams], async (db) => {
    const d = await invoiceDetail(db, businessId, invoiceId, today);
    if (!d) return null;
    return { d, candidates: d.owedMinor > 0 ? await paymentCandidates(db, businessId, invoiceId, today) : [] };
  }, [INVOICE_VIEWS]);
  if (!data) notFound();
  const { d, candidates } = data;
  const base = `/b/${businessId}`;
  const money = (v: number) => formatMoney(v, d.currency);
  const day = (iso: string) => DateTime.fromISO(iso).toFormat("LLL d, yyyy");
  const edit = can(m.role, "manageInvoices") && !d.voided;
  const link = `${await appOrigin()}/i/${d.linkKey}`;
  const plain = (minor: number) => (minor / 100).toFixed(2);
  const sentLine = [
    d.sentAt && `Sent ${DateTime.fromISO(d.sentAt).setZone("UTC").toFormat("LLL d")}${d.sentTo ? ` to ${d.sentTo}` : ""}`,
    d.remindedAt && `reminded ${DateTime.fromISO(d.remindedAt).toFormat("LLL d")}`,
    d.viewedAt && `opened by the client ${DateTime.fromISO(d.viewedAt).toFormat("LLL d")}`,
  ].filter(Boolean).join(", ");

  return (
    <>
      <BackLink href={`${base}/invoices`}>Invoices</BackLink>
      <PageHeader
        title={`${d.number ?? "Draft invoice"} · ${d.client}`}
        description={<><StatusBadge status={d.status} daysLate={d.daysLate} /> {money(d.totalMinor)} · {d.issued ? `issued ${day(d.issuedOn)}, due ${day(d.dueOn)}` : `dated ${day(d.issuedOn)}, due ${day(d.dueOn)}`}</>}
      />
      {q.problem && <p className="error" role="alert">{q.problem.slice(0, 300)}</p>}
      {q.done && <p className="notice" role="status">{q.done.slice(0, 200)}</p>}
      {d.voided && <p className="error" role="status">Voided{d.voidReason && `: ${d.voidReason}`}. The client&apos;s link no longer opens it, and it isn&apos;t counted anywhere.</p>}

      {!d.issued && !d.voided && edit && (
        <section className="card">
          <p>This is a draft: it has no number yet and nobody else can see it.</p>
          <div className="form-actions">
            <form action={issueDraft.bind(null, businessId, d.id)}><button className="primary" type="submit">Issue invoice</button></form>
            <Link className="button" href={`${base}/invoices/${d.id}/edit`}>Change it</Link>
          </div>
        </section>
      )}

      <section className="card">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.description}{d.salesTax && l.taxable ? " *" : ""}<span className="hint block">{l.category ?? "No category yet"}</span></td>
                  <td className="num">{formatQuantity(l.quantityMilli)}</td>
                  <td className="num">{money(l.unitMinor)}</td>
                  <td className="num">{money(l.amountMinor)}</td>
                </tr>
              ))}
              {d.salesTax && <tr><td colSpan={3}>Subtotal</td><td className="num">{money(d.subtotalMinor)}</td></tr>}
              {d.salesTax && <tr><td colSpan={3}>{d.salesTax.name} ({formatRate(d.salesTax.milliPct)}) on taxable lines *</td><td className="num">{money(d.taxMinor)}</td></tr>}
              <tr className="sum"><td colSpan={3}>Total</td><td className="num">{money(d.totalMinor)}</td></tr>
              {d.paidMinor > 0 && <tr><td colSpan={3}>Paid</td><td className="num">{money(-d.paidMinor)}</td></tr>}
              {d.writtenOff && <tr><td colSpan={3}>Written off {day(d.writtenOff.on)}</td><td className="num">{money(-d.writtenOff.minor)}</td></tr>}
              {d.issued && !d.voided && <tr className="sum"><td colSpan={3}>Still owed</td><td className="num">{money(d.owedMinor)}</td></tr>}
            </tbody>
          </table>
        </div>
        {d.note && <p className="hint">Note to the client: {d.note}</p>}
        <p className="form-actions">
          <a className="button small" href={`${base}/invoices/${d.id}/pdf`}>Download PDF</a>
        </p>
      </section>

      {d.issued && !d.voided && (
        <section className="card" id="send">
          <h2>Send it</h2>
          {sentLine && <p className="hint">{sentLine}.</p>}
          <p className="hint">The client opens it through this link without signing in, and can download a PDF there.</p>
          <CopyLink url={link} />
          {edit && emailConfigured() && d.owedMinor > 0 && (
            <form action={sendInvoice.bind(null, businessId, d.id, Boolean(d.sentAt))} className="inline-form">
              <label htmlFor="to">{d.sentAt ? "Send a reminder to" : "Email it to"}</label>
              <div className="share-row">
                <input id="to" name="to" type="email" required defaultValue={d.sentTo ?? d.clientEmail ?? ""} placeholder="client@example.com" />
                <button type="submit">{d.sentAt ? "Send reminder" : "Send"}</button>
              </div>
            </form>
          )}
          {edit && !emailConfigured() && <p className="hint">Email isn&apos;t set up for this copy of two pans, so copy the link or send the PDF yourself.</p>}
        </section>
      )}

      {d.issued && !d.voided && (
        <section className="card" id="paid">
          <h2>Payments</h2>
          {d.payments.length === 0 ? <p className="hint">None yet.</p> : (
            <table>
              <tbody>
                {d.payments.map((p) => (
                  <tr key={p.linkId}>
                    <td><Link href={`${base}/payments/${p.paymentId}`}>{day(p.date)}</Link></td>
                    <td>{p.tender ? TENDER_LABEL[p.tender] ?? p.tender : ""}</td>
                    <td className="num">{money(p.amountMinor)}</td>
                    {edit && (
                      <td className="num">
                        <form action={unlinkInvoicePayment.bind(null, businessId, d.id, p.linkId)}><button className="small" type="submit" aria-label={`Unlink the ${day(p.date)} payment`}>Unlink</button></form>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {edit && d.owedMinor > 0 && (
            <>
              <h3>Record money received</h3>
              <form action={recordPaymentOnInvoice.bind(null, businessId, d.id)}>
                <input type="hidden" name="entryId" value={randomUUID()} />
                <div className="row wide">
                  <div><label htmlFor="amount">Amount</label><input id="amount" name="amount" inputMode="decimal" required defaultValue={plain(d.owedMinor)} /></div>
                  <div><label htmlFor="on">Received</label><input id="on" name="on" type="date" required defaultValue={today} max={today} min={d.issuedOn > today ? today : undefined} /></div>
                  <div>
                    <label htmlFor="tender">How</label>
                    <select id="tender" name="tender" defaultValue="transfer">{TENDERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                  </div>
                  <button type="submit">Record</button>
                </div>
              </form>
              <p className="hint">A deposit or part payment is fine: what&apos;s left stays owed. The payment is split across the lines and sales tax, and shows in Payments like any other.</p>
              {candidates.length > 0 && (
                <>
                  <h3>Or match a payment already in two pans</h3>
                  <p className="hint">For money that came in through a card processor, the bank or an import.</p>
                  <form action={linkExistingPayment.bind(null, businessId, d.id)} className="share-row">
                    <select name="paymentId" aria-label="Payment" required>
                      {candidates.map((c) => <option key={c.id} value={c.id}>{day(c.date)} · {money(c.amountMinor)} · {c.client ?? "no client"}</option>)}
                    </select>
                    <button type="submit">Match</button>
                  </form>
                </>
              )}
            </>
          )}
        </section>
      )}

      {edit && d.issued && d.writtenOff && (
        <section className="card">
          <p>Written off on {day(d.writtenOff.on)}{d.writtenOff.note ? `: ${d.writtenOff.note}` : ""}.</p>
          <form action={undoWriteOff.bind(null, businessId, d.id)}><button type="submit" className="small">Undo the write-off</button></form>
        </section>
      )}
      {edit && d.issued && !d.writtenOff && d.owedMinor > 0 && (
        <section className="card">
          <details>
            <summary>Won&apos;t be paid?</summary>
            <form action={writeOffInvoice.bind(null, businessId, d.id)}>
              <p className="hint">Writing it off takes the {money(d.owedMinor)} still owed out of money owed to you. On an accrual basis it&apos;s listed on the profit and loss that day; ask your preparer how to treat it.</p>
              <div className="row">
                <div><label htmlFor="wo-on">Decided on</label><input id="wo-on" name="on" type="date" required defaultValue={today} max={today} /></div>
                <div><label htmlFor="wo-note">Why (optional)</label><input id="wo-note" name="note" maxLength={300} /></div>
                <button type="submit" className="danger">Write off</button>
              </div>
            </form>
          </details>
        </section>
      )}
      {edit && d.payments.length === 0 && (
        <section className="card">
          <details>
            <summary>{d.issued ? "Issued by mistake, or needs changing?" : "Don't need this draft?"}</summary>
            <form action={voidOne.bind(null, businessId, d.id)}>
              <p className="hint">{d.issued ? "Voiding stops the client's link from opening it and takes it out of money owed. It stays on record, and its number isn't used again. To change it, void it and make a new one." : "Discarding removes it from your drafts. Nothing else changes."}</p>
              <label htmlFor="void-reason">Reason</label>
              <input id="void-reason" name="reason" maxLength={200} placeholder="e.g. Wrong amount" />
              <div className="submit-bar"><button className="danger" type="submit">{d.issued ? "Void this invoice" : "Discard draft"}</button></div>
            </form>
          </details>
        </section>
      )}
    </>
  );
}
