import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { inventoryYear, listItems, onHand, salesWithoutItems, STATUS_LABELS, type ItemFilter } from "@/core/items";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { createItem, createLot } from "./actions";

const FILTERS: [ItemFilter, string][] = [["in_stock", "On hand"], ["left", "Gone"], ["all", "All"]];

// The things a seller buys to sell, one at a time or in lots. Each keeps what
// it cost, so a sale's cost lands in the month it sells and the year's
// cost of goods sold comes from the items themselves.
export default async function Items({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ show?: string; q?: string; expense?: string; error?: string; saved?: string }>;
}) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const sp = await searchParams;
  const filter: ItemFilter = FILTERS.some(([f]) => f === sp.show) ? (sp.show as ItemFilter) : "in_stock";
  const q = (sp.q ?? "").slice(0, 80);
  const expenseId = /^[0-9a-f-]{36}$/.test(sp.expense ?? "") ? sp.expense! : null;
  const data = await keptRead(m, "/items#1", [await params, await searchParams], async (db) => {
    const b = (await db.query("SELECT currency, time_zone FROM businesses WHERE id = $1", [businessId])).rows[0] as { currency: string; time_zone: string };
    const today = DateTime.now().setZone(b.time_zone);
    const expense = expenseId
      ? (await db.query(
          `SELECT e.id, to_char(e.incurred_on, 'YYYY-MM-DD') AS date, e.amount_minor::bigint AS amount, coalesce(pt.display_name, e.memo) AS what
             FROM expenses e LEFT JOIN parties pt ON pt.id = e.vendor_party_id WHERE e.business_id = $1 AND e.id = $2 AND e.voided_at IS NULL`,
          [businessId, expenseId],
        )).rows[0] as { id: string; date: string; amount: string; what: string | null } | undefined
      : undefined;
    return {
      currency: b.currency, today: today.toISODate()!,
      items: await listItems(db, businessId, { filter, q, limit: 300 }),
      stock: await onHand(db, businessId),
      year: await inventoryYear(db, businessId, today.year),
      expense,
      unlinked: await salesWithoutItems(db, businessId, 10),
    };
  });
  const { items, stock, year, expense, today, unlinked } = data;
  const money = (v: number) => formatMoney(v, data.currency);
  const write = can(m.role, "recordExpense");
  const base = `/b/${businessId}/items`;
  const keep = (show: ItemFilter) => `${base}?show=${show}${q ? `&q=${encodeURIComponent(q)}` : ""}`;
  const bought = expense?.date ?? today;
  const total = expense ? (Number(expense.amount) / 100).toFixed(2) : "";

  return (
    <>
      <PageHeader
        title="Items"
        description="What you buy to sell, and what each one cost. When an item sells, its cost counts in that month; what's still on hand stays off the profit and loss."
      />
      {sp.error && <p className="error" role="alert">{sp.error}</p>}
      {sp.saved && <p className="notice ok" role="status">{sp.saved}</p>}

      <section className="card">
        <h2>On hand</h2>
        <p><strong>{stock.count.toLocaleString("en-US")}</strong> item{stock.count === 1 ? "" : "s"} that cost <strong>{money(stock.costMinor)}</strong></p>
        <table>
          <caption className="hint">{year.year} so far, for your preparer (Schedule C, Part III)</caption>
          <tbody>
            <tr><td>On hand January 1</td><td className="num">{money(year.startMinor)}</td></tr>
            <tr><td>Bought this year</td><td className="num">{money(year.boughtMinor)}</td></tr>
            {year.keptMinor > 0 && <tr><td>Less items kept for personal use</td><td className="num">−{money(year.keptMinor)}</td></tr>}
            <tr><td>Less on hand now</td><td className="num">−{money(year.endMinor)}</td></tr>
            <tr className="sum"><td>Cost of items sold, donated or lost</td><td className="num">{money(year.costOfGoodsSoldMinor)}</td></tr>
          </tbody>
        </table>
        {year.noCostCount > 0 && <p className="hint">{year.noCostCount} item{year.noCostCount === 1 ? " has" : "s have"} no cost yet. Add what you paid so the figures are right.</p>}
      </section>

      {unlinked.length > 0 && (
        <section className="card">
          <h2>Sales with no item linked</h2>
          <p className="hint">Open each one and pick the item that sold, so its cost counts. Sales of your own things can be marked there too.</p>
          <table>
            <tbody>
              {unlinked.map((u) => (
                <tr key={u.id}>
                  <td><Link href={`/b/${businessId}/payments/${u.id}`}>{DateTime.fromISO(u.date).toFormat("LLL d, yyyy")}</Link></td>
                  <td className="num">{money(u.grossMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {unlinked.length === 10 && <p className="hint">Showing the latest 10.</p>}
        </section>
      )}

      {expense && write && (
        <p className="notice" role="note">
          Adding the items bought in the {money(Number(expense.amount))} expense{expense.what ? ` from ${expense.what}` : ""} on{" "}
          {DateTime.fromISO(expense.date).toFormat("LLL d, yyyy")}. They&apos;ll be linked to it.
        </p>
      )}

      {write && (
        <section className="card no-print">
          <h2>Add an item</h2>
          <form action={createItem.bind(null, businessId)}>
            {expense && <input type="hidden" name="expenseId" value={expense.id} />}
            <div className="field-row">
              <div>
                <label htmlFor="name">What it is</label>
                <input id="name" name="name" required maxLength={200} autoComplete="off" placeholder="Blue denim jacket, size M" />
              </div>
              <div>
                <label htmlFor="sku">Your code (optional)</label>
                <input id="sku" name="sku" maxLength={80} autoComplete="off" placeholder="JK-014" />
              </div>
            </div>
            <div className="field-row">
              <div>
                <label htmlFor="cost">What you paid</label>
                <input id="cost" name="cost" className="num short" inputMode="decimal" pattern="\$?\d{1,9}(\.\d{1,2})?" placeholder="8.00" />
              </div>
              <div>
                <label htmlFor="acq">Date you got it</label>
                <input id="acq" name="acquiredOn" type="date" required defaultValue={bought} max={today} />
              </div>
              <div>
                <label htmlFor="src">Where from (optional)</label>
                <input id="src" name="source" maxLength={120} autoComplete="off" placeholder="Thrift store" />
              </div>
            </div>
            <label className="choice">
              <input type="checkbox" name="personal" /> This is something of my own I&apos;m selling, not something I bought to sell
            </label>
            <p className="hint">Your own things carry no cost here, and their sales stay off the profit and loss. They&apos;re listed for your preparer.</p>
            <div className="submit-bar"><button className="primary" type="submit">Add item</button></div>
          </form>
        </section>
      )}

      {write && (
        <section className="card no-print">
          <h2>Add a lot</h2>
          <p className="hint">Bought several things for one price, like a box of books or a bag of clothes? List them and two pans splits the price evenly. Add a weight to give an item a bigger share.</p>
          <form action={createLot.bind(null, businessId)}>
            {expense && <input type="hidden" name="expenseId" value={expense.id} />}
            <div className="field-row">
              <div>
                <label htmlFor="lot">Name of the lot</label>
                <input id="lot" name="lotName" required maxLength={120} autoComplete="off" placeholder="Estate sale, Oak St" />
              </div>
              <div>
                <label htmlFor="total">Price for all of it</label>
                <input id="total" name="total" className="num short" required inputMode="decimal" pattern="\$?\d{1,9}(\.\d{1,2})?" defaultValue={total} placeholder="40.00" />
              </div>
              <div>
                <label htmlFor="lot-acq">Date</label>
                <input id="lot-acq" name="acquiredOn" type="date" required defaultValue={bought} max={today} />
              </div>
            </div>
            <label htmlFor="lot-src">Where from (optional)</label>
            <input id="lot-src" name="source" maxLength={120} autoComplete="off" />
            <label htmlFor="lines">Items, one per line</label>
            <textarea id="lines" name="lines" rows={5} required placeholder={"Wool coat\nLeather boots | BT-2 | 2\nSilk scarf"} />
            <p className="hint">Each line: the name, then optionally | your code | a weight. A weight of 2 takes twice the share of a line with none.</p>
            <div className="submit-bar"><button className="primary" type="submit">Add lot</button></div>
          </form>
        </section>
      )}

      <section className="card">
        <h2>Your items</h2>
        <form method="get" className="field-row no-print">
          <input type="hidden" name="show" value={filter} />
          <div>
            <label htmlFor="q">Find</label>
            <input id="q" name="q" defaultValue={q} maxLength={80} placeholder="Name or code" />
          </div>
          <div className="submit-bar"><button type="submit">Search</button></div>
        </form>
        <nav className="compare-nav no-print" aria-label="Which items">
          <span className="period-kinds">
            {FILTERS.map(([f, label]) => (
              <Link key={f} href={keep(f)} aria-current={f === filter ? "page" : undefined}>{label}</Link>
            ))}
          </span>
        </nav>
        <table>
          <thead><tr><th>Item</th><th>Got it</th><th>Status</th><th className="num">Cost</th></tr></thead>
          <tbody>
            {items.length === 0 && <tr><td colSpan={4} className="hint">{q ? "Nothing matches." : filter === "in_stock" ? "Nothing on hand yet." : "No items here yet."}</td></tr>}
            {items.map((i) => (
              <tr key={i.id}>
                <td>
                  <Link href={`${base}/${i.id}`}>{i.name}</Link>
                  {i.sku && <span className="hint"> · {i.sku}</span>}
                  {i.lotName && <div className="hint">{i.lotName}</div>}
                </td>
                <td>{DateTime.fromISO(i.acquiredOn).toFormat("LLL d, yyyy")}</td>
                <td>{i.personal ? "Your own" : STATUS_LABELS[i.status]}{i.leftOn && ` · ${DateTime.fromISO(i.leftOn).toFormat("LLL d")}`}</td>
                <td className="num">{i.personal ? "—" : money(i.costMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {items.length === 300 && <p className="hint">Showing the latest 300. Search to find others.</p>}
      </section>
    </>
  );
}
