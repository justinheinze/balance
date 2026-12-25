import { Fragment } from "react";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { Plus } from "lucide-react";
import { journal, postedEntries } from "@/core/journal";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { SOURCE_LABELS, sourceHref } from "@/lib/books";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { keptRead } from "@/lib/session";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

/** Entries on one screen. */
const PAGE = 100;

interface Shown {
  key: string; date: string; description: string; label: string; href: string | null; voided: boolean;
  lines: { name: string; debitMinor: number; creditMinor: number }[];
}

// The journal: every entry of the period as debits and credits. Most are read
// from the records (a payment, an expense, a deposit); the rest were posted by
// hand, and those can be listed on their own, voided ones included.
export default async function JournalPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<ReportSearch & { show?: string; page?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx, period, range } = await reportPage(businessId, q);
  const posted = q.show === "posted";
  const page = Math.max(1, Math.min(Number(q.page) || 1, 10_000));
  const data = await keptRead(m, "/reports/journal#1", [businessId, range, posted, page], async (db) => {
    let all: Shown[];
    let currency: string;
    if (posted) {
      currency = ctx.currency;
      all = (await postedEntries(db, businessId, range)).map((e) => ({
        key: e.id, date: e.date, description: e.memo, label: e.opening ? "Opening balances" : SOURCE_LABELS.journal,
        href: sourceHref(businessId, { type: "journal", id: e.id }), voided: Boolean(e.voided),
        lines: e.lines.map((l) => ({ name: l.name, debitMinor: l.debitMinor, creditMinor: l.creditMinor })),
      }));
    } else {
      const j = await journal(db, businessId, range);
      currency = j.currency;
      all = j.entries.map((e) => ({
        key: e.key, date: e.date, description: e.description, label: e.manual?.opening ? "Opening balances" : SOURCE_LABELS[e.source.type],
        href: sourceHref(businessId, e.source), voided: false,
        lines: e.lines.map((l) => ({ name: j.accounts.get(l.account)!.name, debitMinor: l.debitMinor, creditMinor: l.creditMinor })),
      }));
    }
    const live = all.filter((e) => !e.voided);
    return {
      currency, count: all.length, entries: all.slice((page - 1) * PAGE, page * PAGE),
      totalMinor: live.reduce((t, e) => t + e.lines.reduce((s, l) => s + l.debitMinor, 0), 0),
    };
  });
  const money = (v: number) => (v === 0 ? "" : formatMoney(v, data.currency));
  const base = `/b/${businessId}/reports`;
  const day = (d: string) => DateTime.fromISO(d).toFormat(period.kind === "month" ? "LLL d" : "LLL d, yyyy");
  const keep = posted ? "show=posted" : "";
  const here = (extra: string) => `?${period.query}${extra ? `&${extra}` : ""}`;
  const pages = Math.max(1, Math.ceil(data.count / PAGE));
  const first = data.count === 0 ? 0 : (page - 1) * PAGE + 1;

  return (
    <>
      <BackLink href={base}>Reports</BackLink>
      <PageHeader
        title="Journal"
        description="Every entry as debits and credits. Most are read from your payments, expenses and deposits; opening balances and adjustments are posted by hand."
        actions={can(m.role, "postJournal") && (
          <>
            <Link className="button" href={`${base}/journal/new?opening=1`}>Opening balances</Link>
            <Link className="button primary" href={`${base}/journal/new`}><Plus size={18} aria-hidden /> New journal entry</Link>
          </>
        )}
      />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} keep={keep} />
      <nav className="period-kinds no-print" aria-label="Which entries">
        <Link href={here("")} aria-current={posted ? undefined : "page"}>Every entry</Link>
        <Link href={here("show=posted")} aria-current={posted ? "page" : undefined}>Posted by hand</Link>
      </nav>

      <section className="card">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Entry and accounts</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
            <tbody>
              {data.entries.length === 0 && (
                <tr><td colSpan={4} className="hint">{posted ? `Nothing was posted by hand in ${period.label}.` : `No entries in ${period.label}.`}</td></tr>
              )}
              {data.entries.map((e) => (
                <Fragment key={e.key}>
                  <tr className={e.voided ? "voided" : undefined}>
                    <td className="nowrap">{day(e.date)}</td>
                    <td colSpan={3}>
                      {e.href ? <Link href={e.href}>{e.description}</Link> : e.description}
                      <span className="badge">{e.voided ? "Voided" : e.label}</span>
                    </td>
                  </tr>
                  {e.lines.map((l, i) => (
                    <tr key={i} className={e.voided ? "voided" : undefined}>
                      <td />
                      <td className={l.creditMinor > 0 ? "journal-credit" : undefined}>{l.name}</td>
                      <td className="num">{money(l.debitMinor)}</td>
                      <td className="num">{money(l.creditMinor)}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
              {data.count > 0 && pages === 1 && (
                <tr className="sum"><td colSpan={2}>Total for {period.label}</td><td className="num">{formatMoney(data.totalMinor, data.currency)}</td><td className="num">{formatMoney(data.totalMinor, data.currency)}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <nav className="month-nav no-print" aria-label="More entries">
            {page > 1 ? <Link href={here([keep, `page=${page - 1}`].filter(Boolean).join("&"))}>Earlier entries</Link> : <span />}
            <strong>{first}–{Math.min(page * PAGE, data.count)} of {data.count}</strong>
            {page < pages ? <Link href={here([keep, `page=${page + 1}`].filter(Boolean).join("&"))}>Later entries</Link> : <span />}
          </nav>
        )}
        {pages > 1 && <p className="hint">Debits and credits for {period.label} each come to {formatMoney(data.totalMinor, data.currency)}.</p>}
      </section>
    </>
  );
}
