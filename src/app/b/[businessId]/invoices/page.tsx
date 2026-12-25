import { INVOICE_VIEWS } from "@/lib/kept";
import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { listInvoices, moneyOwed, type InvoiceFilter } from "@/core/invoices";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { businessToday } from "@/lib/invoices";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { PageHeader, Stat } from "@/components/ui";
import { StatusBadge } from "./StatusBadge";
import { atOnce } from "@/core/ahead";

export const metadata = { title: "Invoices" };

const FILTERS: { key: InvoiceFilter; label: string }[] = [
  { key: "owed", label: "Owed" }, { key: "draft", label: "Drafts" }, { key: "paid", label: "Paid" }, { key: "all", label: "All" },
];

// Invoices and what clients owe on them: the total, how late, and who.
export default async function Invoices({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ show?: string; client?: string }> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const show = FILTERS.find((f) => f.key === q.show)?.key ?? "owed";
  const client = q.client && /^[0-9a-f-]{36}$/.test(q.client) ? q.client : undefined;
  const today = await keptCall(m, "businessToday", [], () => businessToday(m.actor));
  const { owed, list } = await keptRead(m, "/invoices#1", [await params, await searchParams], async (db) => {
    const [owed, list] = await atOnce(db, [() => moneyOwed(db, businessId, today), () => listInvoices(db, businessId, show, today, client)]);
    return { owed, list };
  }, [INVOICE_VIEWS]);
  const money = (v: number) => formatMoney(v, owed.currency);
  const base = `/b/${businessId}/invoices`;
  const day = (iso: string) => DateTime.fromISO(iso).toFormat("LLL d");
  const href = (f: InvoiceFilter) => `${base}?show=${f}${client ? `&client=${client}` : ""}`;
  const editable = can(m.role, "manageInvoices");

  return (
    <>
      <PageHeader title="Invoices"
        actions={editable ? <Link className="button primary" href={`${base}/new${client ? `?client=${client}` : ""}`}>New invoice</Link> : undefined} />

      <section className="kept" aria-label="Owed to you">
        <p className="today-label">Owed to you</p>
        <Stat amount={owed.totalMinor} currency={owed.currency} />
        <p className="today-sub">
          {owed.count === 0 ? "Nothing outstanding."
            : <>on {owed.count} {owed.count === 1 ? "invoice" : "invoices"}{owed.lateMinor > 0 ? <>, <strong>{money(owed.lateMinor)} late</strong></> : ", none late"}</>}
        </p>
      </section>

      {owed.count > 0 && (
        <section className="card">
          <h2>How late</h2>
          <table className="compare">
            <tbody>
              {owed.buckets.filter((b) => b.count > 0).map((b) => (
                <tr key={b.key}><th scope="row">{b.label}<span className="hint block">{b.count} {b.count === 1 ? "invoice" : "invoices"}</span></th><td className="num">{money(b.minor)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {owed.count > 0 && owed.byClient.length > 1 && (
        <section className="card">
              <h2>By client</h2>
              <table className="compare">
                <tbody>
                  {owed.byClient.map((c) => (
                    <tr key={c.partyId}>
                      <th scope="row"><Link href={`${base}?show=owed&client=${c.partyId}`}>{c.client}</Link>
                        {c.lateMinor > 0 && <span className="hint block">{money(c.lateMinor)} late, oldest {c.oldestDaysLate} days</span>}</th>
                      <td className="num">{money(c.owedMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
        </section>
      )}

      <nav className="compare-nav" aria-label="Which invoices">
        <span className="period-kinds">
          {FILTERS.map((f) => <Link key={f.key} href={href(f.key)} aria-current={f.key === show ? "page" : undefined}>{f.label}</Link>)}
        </span>
        {client && <Link href={`${base}?show=${show}`} className="hint">Every client</Link>}
      </nav>

      <section className="card">
        {list.length === 0 ? (
          <p className="empty">
            {show === "owed" ? "No invoice is waiting on payment." : show === "draft" ? "No drafts." : "No invoices here yet."}
            {editable && show !== "paid" && <> <Link href={`${base}/new`}>Make an invoice</Link>.</>}
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Invoice</th><th className="wide-only">Date</th><th>Due</th><th className="num">{show === "owed" ? "Owed" : "Total"}</th></tr></thead>
              <tbody>
                {list.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <Link href={`${base}/${i.id}`}>{i.number ?? "Draft"}</Link> · {i.client}
                      <span className="badge-line"><StatusBadge status={i.status} daysLate={i.daysLate} /></span>
                    </td>
                    <td className="nowrap wide-only">{day(i.issuedOn)}</td>
                    <td className="nowrap">{day(i.dueOn)}</td>
                    <td className="num">{money(show === "owed" ? i.owedMinor : i.totalMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {editable && <p className="hint"><Link href={`${base}/settings`}>Invoice settings</Link>: your details, how to pay, numbering and days to pay.</p>}
    </>
  );
}
