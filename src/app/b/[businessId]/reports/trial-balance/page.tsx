import { Fragment } from "react";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { BOOKS_START, journal, KIND_LABELS, nextDay, trialBalanceAt, type AccountKind } from "@/core/journal";
import { formatMoney } from "@/core/money";
import { asOfDay } from "@/lib/books";
import { reportPage } from "@/lib/reports";
import { keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";

const KINDS: AccountKind[] = ["asset", "liability", "equity", "income", "expense"];

// Every account with its balance on the debit or credit side, at the end of a
// day. The two columns add up to the same figure.
export default async function TrialBalancePage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ asOf?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx } = await reportPage(businessId, {});
  const { asOf, today, label, yearEnd } = asOfDay(q.asOf, ctx.timeZone);
  const tb = await keptRead(m, "/reports/trial-balance#1", [businessId, asOf], async (db) => {
    const j = await journal(db, businessId, { from: BOOKS_START, to: nextDay(asOf) });
    return { ...trialBalanceAt(j, asOf), currency: j.currency, basis: j.basis };
  });
  const money = (v: number) => (v === 0 ? "" : formatMoney(v, tb.currency));
  const base = `/b/${businessId}/reports`;
  const account = (key: string, kind: AccountKind) =>
    `${base}/ledger?account=${encodeURIComponent(key)}&from=${kind === "income" || kind === "expense" ? tb.yearStart : `${asOf.slice(0, 4)}-01-01`}&to=${asOf}`;

  return (
    <>
      <BackLink href={base}>Reports</BackLink>
      <PageHeader
        title="Trial balance"
        description="Every account with its balance, debits on one side and credits on the other. The two columns add up to the same figure."
        actions={<Link className="button" href={`${base}/balance-sheet?asOf=${asOf}`}>Balance sheet</Link>}
      />
      <h2 className="print-only">As of the end of {label}</h2>
      <form className="filter-row no-print" method="get">
        <label htmlFor="asOf">As of the end of</label>
        <input id="asOf" name="asOf" type="date" defaultValue={asOf} max={today} />
        <button type="submit">Show</button>
        {asOf !== yearEnd && <Link href={`?asOf=${yearEnd}`}>Last year end</Link>}
      </form>

      <section className="card">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
            <tbody>
              {tb.rows.length === 0 && <tr><td colSpan={3} className="hint">Nothing recorded as of {label}.</td></tr>}
              {KINDS.map((kind) => {
                const rows = tb.rows.filter((r) => r.account.kind === kind);
                if (rows.length === 0) return null;
                return (
                  <Fragment key={kind}>
                    <tr><th colSpan={3} scope="colgroup">{KIND_LABELS[kind]}</th></tr>
                    {rows.map((r) => (
                      <tr key={r.account.key}>
                        <td>{r.account.key.startsWith("earned:") ? r.account.name : <Link href={account(r.account.key, kind)}>{r.account.name}</Link>}</td>
                        <td className="num">{money(r.debitMinor)}</td>
                        <td className="num">{money(r.creditMinor)}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
              <tr className="sum net">
                <td>Total</td>
                <td className="num">{formatMoney(tb.debitMinor, tb.currency)}</td>
                <td className="num">{formatMoney(tb.creditMinor, tb.currency)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="hint">
          Income and expenses are for the year so far, from {DateTime.fromISO(tb.yearStart).toFormat("LLL d, yyyy")}. Earlier years are one line under equity.
          {" "}{tb.basis === "accrual" ? "Accrual basis." : "Cash basis."}
        </p>
      </section>
    </>
  );
}
