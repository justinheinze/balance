import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { formatMoney } from "@/core/money";
import { cadenceLabel, loadRecurring, type Flag, type RecurringCost } from "@/core/recurring";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader, Stat } from "@/components/ui";

const short = (iso: string) => DateTime.fromISO(iso).toFormat("LLL d");

// Costs that come back on a schedule, found from the expenses in the books:
// what they add up to in a month, when each is next expected, and anything
// that looks off (a price change, one that didn't arrive, a double charge).
export default async function Recurring({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const r = await keptRead(m, "/expenses/recurring#1", [await params], (db) => loadRecurring(db, businessId));
  const money = (v: number) => formatMoney(v, r.currency);
  const base = `/b/${businessId}`;
  const active = r.costs.filter((c) => !c.stopped);
  const stopped = r.costs.filter((c) => c.stopped);
  const flagged = active.flatMap((c) => c.flags.map((f) => ({ c, f })));

  const say = (c: RecurringCost, f: Flag) => {
    if (f.kind === "price_up" || f.kind === "price_down")
      return <><strong>{c.vendor}</strong> went {f.kind === "price_up" ? "up" : "down"} from {money(f.fromMinor)} to {money(f.toMinor)}. <Link href={`${base}/expenses/${c.last.expenseId}`}>See the latest</Link></>;
    if (f.kind === "missed")
      return <><strong>{c.vendor}</strong> was expected around {short(f.expectedOn)} and isn&apos;t in the books yet. <Link href={`${base}/expenses/${c.last.expenseId}`}>See the last one</Link></>;
    if (f.kind !== "possible_duplicate") return null;
    return <><strong>{c.vendor}</strong> has two charges of {money(c.last.amountMinor)} close together, around {short(f.on)}. <Link href={`${base}/expenses/${f.expenseIds[0]}`}>First</Link>, <Link href={`${base}/expenses/${f.expenseIds[1]}`}>second</Link></>;
  };

  const rows = (list: RecurringCost[], ended = false) => (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Paid to</th><th className="wide-only">How often</th><th className="num">Usual amount</th><th className="num wide-only">Last paid</th><th className="num">{ended ? "Last paid" : "Next expected"}</th></tr></thead>
        <tbody>
          {list.map((c) => (
            <tr key={c.key}>
              <td>
                <Link href={`${base}/expenses/${c.last.expenseId}`}>{c.vendor}</Link>
                <span className="hint block">{c.categoryId ? r.categories.get(c.categoryId) ?? "" : "Uncategorized"}<span className="phone-only"> · {cadenceLabel(c.cadence).toLowerCase()}</span></span>
              </td>
              <td className="wide-only">{cadenceLabel(c.cadence)}</td>
              <td className="num">{c.varies && <span className="hint">about </span>}{money(c.typicalMinor)}</td>
              <td className="num wide-only">{short(c.last.date)}</td>
              <td className="num">
                {ended ? DateTime.fromISO(c.last.date).toFormat("LLL d, yyyy")
                  : c.flags.some((f) => f.kind === "missed") ? <span className="badge warn">Was due {short(c.nextOn!)}</span>
                  : short(c.nextOn!)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      <BackLink href={`${base}/expenses`}>Expenses</BackLink>
      <PageHeader title="Recurring costs" description="Costs that come back on a schedule, found from your expenses. Nothing to set up: paying the same vendor about the same amount at a steady gap puts it here." />
      {r.costs.length === 0 ? (
        <section className="card"><p className="empty">Nothing recurring yet. Once a vendor has been paid three times at a steady gap, it shows up here.</p></section>
      ) : (
        <>
          <section className="kept" aria-label="Monthly total">
            <p className="today-label">Money going out on a schedule adds up to about</p>
            <Stat amount={r.monthlyMinor} currency={r.currency} />
            <p className="today-sub">a month, across {active.length} recurring {active.length === 1 ? "cost" : "costs"}</p>
          </section>
          {flagged.length > 0 && (
            <section className="card">
              <h2>Worth a look</h2>
              <ul className="plain-list">
                {flagged.map(({ c, f }, i) => <li key={`${c.key}-${f.kind}-${i}`}>{say(c, f)}</li>)}
              </ul>
            </section>
          )}
          {active.length > 0 && <section className="card"><h2>Recurring now</h2>{rows(active)}</section>}
          {stopped.length > 0 && (
            <section className="card">
              <h2>Seems to have ended</h2>
              <p className="hint">No charge for more than two of its usual gaps. If you cancelled it, that&apos;s the saving; if not, a payment may be missing from the books.</p>
              {rows(stopped, true)}
            </section>
          )}
        </>
      )}
    </>
  );
}
