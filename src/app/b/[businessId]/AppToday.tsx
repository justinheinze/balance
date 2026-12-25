import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { ChevronRight } from "lucide-react";
import type { AppTodayView } from "@/core/app-today";
import { SHARED } from "@/core/reports/apps";
import { Money, Stat } from "@/components/ui";
import type { MoneyOwed } from "@/core/invoices";
import { OwedLink } from "./invoices/OwedLink";

// Home for a business that sells apps: the month so far, each app's part of
// it, the store deposits on their way, and the latest sales.
export function AppToday({ businessId, v, waiting, sourceName, justFilled, owed }: {
  businessId: string;
  v: AppTodayView;
  /** Things in the inbox. */
  waiting: number;
  sourceName: (key: string) => string;
  justFilled: boolean;
  /** What clients owe on invoices, when anything is. */
  owed?: MoneyOwed | null;
}) {
  const base = `/b/${businessId}`;
  const month = v.month.from.slice(0, 7);
  const day = (d: string) => DateTime.fromISO(d).toFormat("LLL d");
  return (
    <>
      <header className="today-head">
        <p className="today-label">Kept so far in {v.month.label}</p>
        <Stat amount={v.month.netMinor} currency={v.currency} />
        <dl className="mini-stats">
          <div><dt>Came in</dt><dd><Money amount={v.month.incomeMinor} currency={v.currency} /></dd></div>
          <div><dt>Went out</dt><dd><Money amount={v.month.expensesMinor} currency={v.currency} /></dd></div>
          <div><dt>Kept in {v.lastMonth.label}</dt><dd><Money amount={v.lastMonth.netMinor} currency={v.currency} /></dd></div>
        </dl>
        {v.basis === "cash" && <p className="hint">Store and reseller sales count when their deposit arrives.</p>}
      </header>
      {justFilled && (
        <p className="notice ok" role="status">
          Your sample business is ready, with made-up books from January to today that follow your answers. Try{" "}
          <Link href={`${base}/inbox`}>the inbox</Link>, <Link href={`${base}/reports`}>Reports</Link> and{" "}
          <Link href={`${base}/reports/apps`}>Profit and loss by app</Link>.
        </p>
      )}
      {(waiting > 0 || v.waitingMonths > 0 || owed) && (
        <nav className="today-next" aria-label="Waiting for you">
          {waiting > 0 && (
            <Link href={`${base}/inbox`}>
              <span><strong>Inbox</strong><span className="hint block">{waiting === 1 ? "Something" : "Things"} to look at</span></span>
              <span className="badge warn">{waiting}</span><ChevronRight size={18} aria-hidden />
            </Link>
          )}
          {owed && <OwedLink base={base} owed={owed} />}
          {v.waitingMonths > 0 && (
            <Link href={`${base}/import/store-reports`}>
              <span><strong>{v.waitingMonths === 1 ? "A store month is" : "Store months are"} waiting for a file</strong>
                <span className="hint block">Add the payments file to finish {v.waitingMonths === 1 ? "it" : "them"}</span></span>
              <span className="badge warn">{v.waitingMonths}</span><ChevronRight size={18} aria-hidden />
            </Link>
          )}
        </nav>
      )}

      <section className="card">
        <h2>{v.month.label} by app</h2>
        {v.apps.length === 0 ? <p className="empty">Nothing has come in or gone out yet this month.</p> : (
          <table>
            <thead><tr><th>App</th><th className="num wide-only">Came in</th><th className="num wide-only">Went out</th><th className="num">Kept</th></tr></thead>
            <tbody>
              {v.apps.map((a) => (
                <tr key={a.appId}>
                  <td>{a.appId === SHARED ? <span className="hint">Shared costs and sales</span> : a.name}</td>
                  <td className="num wide-only"><Money amount={a.incomeMinor} currency={v.currency} /></td>
                  <td className="num wide-only"><Money amount={a.expensesMinor} currency={v.currency} /></td>
                  <td className="num"><Money amount={a.netMinor} currency={v.currency} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="hint"><Link href={`${base}/reports/apps?period=${month}`}>Profit and loss by app</Link></p>
      </section>

      {v.onTheWay.length > 0 && (
        <section className="card">
          <h2>On its way from stores</h2>
          <table>
            <thead><tr><th>From</th><th>Expected</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {v.onTheWay.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`${base}/deposits/${p.id}`}>{sourceName(p.source)}</Link></td>
                  <td className="nowrap">{day(p.expectedOn)}{p.late && <span className="hint"> · not matched to the bank yet</span>}</td>
                  <td className="num"><Money amount={p.netMinor} currency={v.currency} /></td>
                </tr>
              ))}
              <tr className="sum"><td colSpan={2}>Total</td><td className="num"><Money amount={v.onTheWayMinor} currency={v.currency} /></td></tr>
            </tbody>
          </table>
          <p className="hint">A deposit leaves this list when it is matched to its bank line.</p>
        </section>
      )}

      <section className="card">
        <h2>Latest sales</h2>
        {v.recent.length === 0 ? <p className="empty">No sales recorded yet.</p> : (
          <table className="today-list">
            <thead><tr><th>Date</th><th>Sale</th><th className="num">Customers paid</th></tr></thead>
            <tbody>
              {v.recent.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap time">{day(r.day)}</td>
                  <td><Link href={`${base}/payments/${r.id}`}>{r.title}</Link>{r.soldForYou && <span className="hint block">A month of store sales</span>}</td>
                  <td className="num"><Money amount={r.amountMinor} currency={v.currency} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
