import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { balanceSheet, KIND_HINTS, KIND_LABELS, type SheetRow } from "@/core/journal";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { asOfDay } from "@/lib/books";
import { reportPage } from "@/lib/reports";
import { keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";

// What the business has, what it owes and what's left for the owner, at the
// end of a day. Read from the same records as the profit and loss
// (src/core/journal.ts), so the two always agree.
export default async function BalanceSheetPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ asOf?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx } = await reportPage(businessId, {});
  const { asOf, today, label, yearEnd } = asOfDay(q.asOf, ctx.timeZone);
  const sheet = await keptRead(m, "/reports/balance-sheet#1", [businessId, asOf], (db) => balanceSheet(db, businessId, asOf));
  const money = (v: number) => formatMoney(v, sheet.currency);
  const base = `/b/${businessId}/reports`;
  const account = (key: string) => `${base}/ledger?account=${encodeURIComponent(key)}&from=${asOf.slice(0, 4)}-01-01&to=${asOf}`;
  const day = (d: string) => DateTime.fromISO(d).toFormat("LLL d, yyyy");

  const section = (kind: "asset" | "liability" | "equity", rows: SheetRow[], total: number) => (
    <section className="card">
      <h2>{KIND_LABELS[kind]}</h2>
      <p className="hint">{KIND_HINTS[kind]}</p>
      <div className="table-wrap">
        <table>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={2} className="hint">Nothing as of {label}.</td></tr>}
            {rows.map((r) => (
              <tr key={r.key}>
                <td>
                  {r.key.startsWith("earned:") ? r.name : <Link href={account(r.key)}>{r.name}</Link>}
                  {r.help && <div className="hint">{r.help}</div>}
                  {r.stated && r.stated.on <= asOf && (
                    <div className="hint">
                      The bank said {money(r.stated.amountMinor)} on {day(r.stated.on)}.
                    </div>
                  )}
                </td>
                <td className="num">{money(r.amountMinor)}</td>
              </tr>
            ))}
            <tr className="sum"><td>Total {KIND_LABELS[kind].toLowerCase()}</td><td className="num">{money(total)}</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <>
      <BackLink href={base}>Reports</BackLink>
      <PageHeader
        title="Balance sheet"
        description="What the business has, what it owes and what's left for the owner, at the end of a day."
        actions={<Link className="button" href={`${base}/trial-balance?asOf=${asOf}`}>Trial balance</Link>}
      />
      <h2 className="print-only">As of the end of {label}</h2>
      <form className="filter-row no-print" method="get">
        <label htmlFor="asOf">As of the end of</label>
        <input id="asOf" name="asOf" type="date" defaultValue={asOf} max={today} />
        <button type="submit">Show</button>
        {asOf !== yearEnd && <Link href={`?asOf=${yearEnd}`}>Last year end</Link>}
      </form>

      {!sheet.hasOpening && (
        <p className="notice">
          These figures count only what&apos;s recorded in two pans, starting from nothing. Enter what each account held on the day your books start and
          they&apos;ll line up with your statements.{" "}
          {can(m.role, "postJournal") && <Link href={`${base}/journal/new?opening=1`}>Enter opening balances</Link>}
        </p>
      )}

      {section("asset", sheet.assets, sheet.totals.assetsMinor)}
      {section("liability", sheet.liabilities, sheet.totals.liabilitiesMinor)}
      {section("equity", sheet.equity, sheet.totals.equityMinor)}

      <section className="card">
        <div className="table-wrap">
          <table>
            <tbody>
              <tr><td>Total assets</td><td className="num">{money(sheet.totals.assetsMinor)}</td></tr>
              <tr className="sum net"><td>Liabilities and equity</td><td className="num">{money(sheet.totals.liabilitiesMinor + sheet.totals.equityMinor)}</td></tr>
            </tbody>
          </table>
        </div>
        {sheet.differenceMinor === 0
          ? <p className="hint">The two figures match, as they always should: every entry has a debit for each credit.</p>
          : <p className="error" role="alert">The two figures are {money(Math.abs(sheet.differenceMinor))} apart. That is a fault in two pans, not in your books. Please report it.</p>}
        <p className="hint">
          {sheet.basis === "accrual"
            ? "Accrual basis: invoices count when issued, and gift cards, packages and subscriptions paid ahead are owed until they're used."
            : "Cash basis: income counts when it's received, so unpaid invoices and unspent gift cards aren't on this sheet. They are listed under Balances owed."}
          {" "}Every line opens the entries behind it. two pans works these figures out from what&apos;s recorded and doesn&apos;t decide how anything is taxed.
        </p>
      </section>
    </>
  );
}
