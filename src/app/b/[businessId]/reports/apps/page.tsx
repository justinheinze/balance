import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { formatMoney } from "@/core/money";
import { rowKey, type PnlRow } from "@/core/reports/pnl";
import { appsPnl, listApps, type AppPnl } from "@/core/reports/apps";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";
import { letGoOfVendor, move, rename } from "./actions";

// Profit and loss for each app, plus what's shared. Below it, the apps
// themselves: rename one, or move a product into another app to merge them.
export default async function AppsReport({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch> }) {
  const { businessId } = await params;
  const { m, ctx, period, range } = await reportPage(businessId, await searchParams);
  const { r, apps } = await keptRead(m, "/reports/apps#1", [await params, await searchParams], async (db) => ({ r: await appsPnl(db, businessId, range), apps: await listApps(db, businessId) }));
  const money = (v: number) => formatMoney(v, r.currency);
  const editable = can(m.role, "editCategories");
  const active = apps.filter((a) => !a.archived);

  const line = (a: AppPnl, section: "income" | "expenses", row: PnlRow) => (
    <Link href={`/b/${businessId}/reports/pnl/detail?${period.query}&section=${section}&row=${encodeURIComponent(rowKey(row))}&from_report=apps&app=${a.appId}`}>{row.name}</Link>
  );
  const card = (a: AppPnl) => (
    <section className="card" key={a.appId}>
      <h2>{a.name}</h2>
      <table>
        <tbody>
          {a.income.map((row) => <tr key={`i${row.categoryId ?? row.name}`}><td>{line(a, "income", row)}</td><td className="num">{money(row.amountMinor)}</td></tr>)}
          <tr className="sum"><td>Came in</td><td className="num">{money(a.totals.incomeMinor)}</td></tr>
          {a.expenses.map((row) => <tr key={`e${row.categoryId ?? row.name}`}><td>{line(a, "expenses", row)}</td><td className="num">{money(row.amountMinor)}</td></tr>)}
          <tr className="sum"><td>Went out</td><td className="num">{money(a.totals.expensesMinor)}</td></tr>
          <tr className="sum net"><td>Kept</td><td className="num">{money(a.totals.netMinor)}</td></tr>
        </tbody>
      </table>
    </section>
  );

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader
        title="Profit and loss by app"
        description="What each app brought in and cost. Sales follow the product they were for; an expense counts for an app when you tie it to one on the expense."
      />
      <h2 className="print-only">{period.label}</h2>
      <PeriodNav period={period} ctx={ctx} />
      {r.notes.map((n) => <p className="hint" key={n}>{n}</p>)}
      {r.apps.map(card)}
      <section className="card">
        <table><tbody><tr className="sum net"><td>All apps and shared: net profit</td><td className="num">{money(r.totals.netMinor)}</td></tr></tbody></table>
        <p className="hint">The same as the <Link href={`/b/${businessId}/reports/pnl?${period.query}`}>profit and loss</Link> for {period.label}.</p>
      </section>

      {active.length > 0 && (
        <section className="card no-print">
          <h2>Your apps</h2>
          <p className="hint">Each product a store or reseller sells starts as its own app. Move in-app purchases and subscriptions into the app they belong to; an app left empty is put away.</p>
          {active.map((a) => (
            <div key={a.id} style={{ padding: "12px 0", borderBottom: "1px solid var(--line)" }}>
              {editable ? (
                <form action={rename.bind(null, businessId, a.id)} className="field-row">
                  <label htmlFor={`name-${a.id}`} className="visually-hidden">App name</label>
                  <input id={`name-${a.id}`} name="name" defaultValue={a.name} maxLength={80} required />
                  <button type="submit">Rename</button>
                </form>
              ) : <strong>{a.name}</strong>}
              <ul className="plain">
                {a.products.map((p) => (
                  <li key={`${p.source}:${p.productKey}`} style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
                    <span>{p.title}</span>
                    {editable && active.length > 1 && (
                      <form action={move.bind(null, businessId, p.source, p.productKey)} className="field-row">
                        <label htmlFor={`move-${a.id}-${p.productKey}`} className="visually-hidden">Move {p.title} to</label>
                        <select id={`move-${a.id}-${p.productKey}`} name="app" defaultValue={a.id}>
                          {active.map((o) => <option key={o.id} value={o.id}>{o.id === a.id ? `In ${o.name}` : `Move to ${o.name}`}</option>)}
                        </select>
                        <button type="submit" className="link">Move</button>
                      </form>
                    )}
                  </li>
                ))}
                {a.vendors.map((v) => (
                  <li key={v.id} style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
                    <span>Every expense from {v.name}</span>
                    {editable && (
                      <form action={letGoOfVendor.bind(null, businessId, v.id)}>
                        <button type="submit" className="link">Stop</button>
                      </form>
                    )}
                  </li>
                ))}
                {a.expenseCount > 0 && <li className="hint">{a.expenseCount === 1 ? "1 expense" : `${a.expenseCount} expenses`} tied to it</li>}
              </ul>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
