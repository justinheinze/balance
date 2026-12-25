import { Fragment } from "react";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { accountActivity, accountLedger, BOOKS_START, journal, KIND_LABELS, type AccountKind } from "@/core/journal";
import { formatMoney } from "@/core/money";
import { lastDay } from "@/core/reports/period";
import { SOURCE_LABELS, sourceHref } from "@/lib/books";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { keptRead } from "@/lib/session";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

const KINDS: AccountKind[] = ["asset", "liability", "equity", "income", "expense"];
/** The most lines one account shows for a period; a longer run asks for a shorter period. */
const MOST = 500;

// The general ledger: every account with what moved in the period, and, for
// one account, each line with a running balance.
export default async function LedgerPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<ReportSearch & { account?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx, period, range } = await reportPage(businessId, q);
  const key = q.account && q.account.length <= 200 ? q.account : null;
  const data = await keptRead(m, "/reports/ledger#1", [businessId, range, key], async (db) => {
    const j = await journal(db, businessId, { from: BOOKS_START, to: range.to });
    const book = key ? accountLedger(j, key, range.from, range.to) : null;
    return {
      currency: j.currency,
      book: book ? { ...book, count: book.lines.length, lines: book.lines.slice(0, MOST) } : null,
      accounts: book ? [] : accountActivity(j, range.from, range.to),
    };
  });
  const money = (v: number) => formatMoney(v, data.currency);
  const blank = (v: number) => (v === 0 ? "" : money(v));
  const base = `/b/${businessId}/reports`;
  const day = (d: string) => DateTime.fromISO(d).toFormat(period.kind === "month" ? "LLL d" : "LLL d, yyyy");
  const before = DateTime.fromISO(range.from).minus({ days: 1 }).toFormat("LLL d, yyyy");
  const end = DateTime.fromISO(lastDay(period)).toFormat("LLL d, yyyy");
  const { book } = data;

  if (book) {
    const carries = book.account.kind === "asset" || book.account.kind === "liability" || book.account.kind === "equity";
    return (
      <>
        <BackLink href={`${base}/ledger?${period.query}`}>General ledger</BackLink>
        <PageHeader title={book.account.name} description={`${KIND_LABELS[book.account.kind]} · ${period.label}`} />
        <PeriodNav period={period} ctx={ctx} keep={`account=${encodeURIComponent(book.account.key)}`} />
        {book.account.help && <p className="hint">{book.account.help}</p>}
        <section className="card">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Entry</th><th className="wide-only">From</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
              <tbody>
                {carries && <tr><td colSpan={5}>Balance at the end of {before}</td><td className="num">{money(book.openingMinor)}</td></tr>}
                {book.lines.length === 0 && <tr><td colSpan={6} className="hint">Nothing moved in this account in {period.label}.</td></tr>}
                {book.lines.map((l, i) => {
                  const href = sourceHref(businessId, l.source);
                  return (
                    <tr key={i}>
                      <td className="nowrap">{day(l.date)}</td>
                      <td>{href ? <Link href={href}>{l.description}</Link> : l.description}</td>
                      <td className="wide-only hint">{SOURCE_LABELS[l.source.type]}</td>
                      <td className="num">{blank(l.debitMinor)}</td>
                      <td className="num">{blank(l.creditMinor)}</td>
                      <td className="num">{money(l.balanceMinor)}</td>
                    </tr>
                  );
                })}
                {book.count <= MOST && <tr className="sum"><td colSpan={5}>{carries ? `Balance at the end of ${end}` : `Total for ${period.label}`}</td><td className="num">{money(book.closingMinor)}</td></tr>}
              </tbody>
            </table>
          </div>
          {book.count > MOST && <p className="notice">Showing the first {MOST} of {book.count} lines. Pick a shorter period to see the rest; the balance at the end of {end} is {money(book.closingMinor)}.</p>}
        </section>
      </>
    );
  }

  return (
    <>
      <BackLink href={base}>Reports</BackLink>
      <PageHeader title="General ledger" description="Every account, what moved in it and where it stands. Open an account for its entries and a running balance." />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {key && <p className="notice">That account has nothing recorded through {end}.</p>}
      <section className="card">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Account</th><th className="num">Debits</th><th className="num">Credits</th><th className="num">At the end</th></tr></thead>
            <tbody>
              {data.accounts.length === 0 && <tr><td colSpan={4} className="hint">Nothing recorded through {end}.</td></tr>}
              {KINDS.map((kind) => {
                const rows = data.accounts.filter((r) => r.account.kind === kind);
                if (rows.length === 0) return null;
                return (
                  <Fragment key={kind}>
                    <tr><th colSpan={4} scope="colgroup">{KIND_LABELS[kind]}</th></tr>
                    {rows.map((r) => (
                      <tr key={r.account.key}>
                        <td><Link href={`${base}/ledger?${period.query}&account=${encodeURIComponent(r.account.key)}`}>{r.account.name}</Link></td>
                        <td className="num">{blank(r.debitMinor)}</td>
                        <td className="num">{blank(r.creditMinor)}</td>
                        <td className="num">{money(r.closingMinor)}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="hint">Assets, liabilities and equity show where they stood at the end of {end}. Income and expenses show the total for {period.label}.</p>
      </section>
    </>
  );
}
