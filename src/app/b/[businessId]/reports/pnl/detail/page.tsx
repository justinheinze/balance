import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { formatMoney } from "@/core/money";
import { pnlEntries, type PnlSection } from "@/core/reports/pnl";
import { appEntries, SHARED } from "@/core/reports/apps";
import { marketplaceEntries } from "@/core/reports/marketplaces";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav } from "@/components/ui";

const SECTIONS: Record<PnlSection, string> = { income: "Income", expenses: "Expenses", notOnPnl: "Held, not income or expense" };
const KINDS = { invoice: "Invoice", payment: "Payment", refund: "Refund", fee: "Fee", expense: "Expense", redemption: "Session used", adjustment: "Adjustment", item: "Item", journal: "Journal entry" };

// The entries behind one line of the profit and loss.
export default async function PnlDetail({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<ReportSearch & { section?: string; row?: string; from_report?: string; app?: string; marketplace?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  if (!q.row || !q.section || !(q.section in SECTIONS)) notFound();
  const { m, ctx, period, range } = await reportPage(businessId, q);
  const section = q.section as PnlSection;
  // Opened from one app's column of the by-app report: only that app's entries.
  const appId = q.from_report === "apps" && q.app && (q.app === SHARED || /^[0-9a-f-]{36}$/.test(q.app)) ? q.app : null;
  // Or from one marketplace's column of the by-marketplace report.
  const market = !appId && q.from_report === "marketplaces" && q.marketplace && /^[a-z0-9_:-]{1,60}$/.test(q.marketplace) ? q.marketplace : null;
  const { entries, appName } = await keptRead(m, "/reports/pnl/detail#1", [await params, await searchParams], async (db) => {
    if (market) {
      const x = await marketplaceEntries(db, businessId, range, market, section, q.row!);
      return { entries: x.entries, appName: x.name };
    }
    return {
      entries: appId ? await appEntries(db, businessId, range, appId, section, q.row!) : await pnlEntries(db, businessId, range, section, q.row!),
      appName: !appId ? null : appId === SHARED ? "Shared, not tied to one app"
        : ((await db.query("SELECT name FROM apps WHERE business_id = $1 AND id = $2", [businessId, appId])).rows[0]?.name as string | undefined) ?? null,
    };
  });
  if ((appId || market) && !appName) notFound();
  const money = (v: number) => formatMoney(v, ctx.currency);
  // Opened from the tax category summary: go back there.
  const back = appId
    ? { href: `/b/${businessId}/reports/apps?${period.query}`, label: "Profit and loss by app" }
    : market
    ? { href: `/b/${businessId}/reports/marketplaces?${period.query}`, label: "Profit by marketplace" }
    : q.from_report === "tax-lines"
    ? { href: `/b/${businessId}/reports/tax-lines?${period.query}`, label: "Tax category summary" }
    : { href: `/b/${businessId}/reports/pnl?${period.query}`, label: "Profit and loss" };
  const keep = `section=${q.section}&row=${encodeURIComponent(q.row)}${appId ? `&from_report=apps&app=${appId}` : market ? `&from_report=marketplaces&marketplace=${encodeURIComponent(market)}` : q.from_report === "tax-lines" ? "&from_report=tax-lines" : ""}`;
  const total = entries.reduce((t, e) => t + e.amountMinor, 0);
  const showFull = entries.some((e) => e.fullAmountMinor !== undefined && e.fullAmountMinor !== e.amountMinor);
  const day = (d: string) => DateTime.fromISO(d).toFormat(period.kind === "month" ? "LLL d" : "LLL d, yyyy");

  return (
    <>
      <BackLink href={back.href}>{back.label}</BackLink>
      <PageHeader title={entries[0]?.name ?? "No entries"} description={`${appName ? `${appName} · ` : ""}${SECTIONS[section]} · ${period.label}`} />
      <PeriodNav period={period} ctx={ctx} keep={keep} />
      <div className="card">
        <div className="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Entry</th><th>Type</th>{showFull && <th className="num">Full amount</th>}<th className="num">Amount</th></tr></thead>
          <tbody>
            {entries.length === 0 && <tr><td colSpan={5} className="hint">Nothing in this line for {period.label}.</td></tr>}
            {entries.map((e, i) => (
              <tr key={i}>
                <td className="nowrap">{day(e.date)}</td>
                <td>{e.source.type === "expense" ? <Link href={`/b/${businessId}/expenses/${e.source.id}`}>{e.description}</Link>
                  : e.source.type === "payment" ? <Link href={`/b/${businessId}/payments/${e.source.id}`}>{e.description}</Link>
                  : e.source.type === "invoice" ? <Link href={`/b/${businessId}/invoices/${e.source.id}`}>{e.description}</Link>
                  : e.source.type === "redemption" ? <Link href={`/b/${businessId}/packages/${e.source.id}`}>{e.description}</Link>
                  : e.source.type === "item" ? <Link href={`/b/${businessId}/items/${e.source.id}`}>{e.description}</Link>
                  : e.source.type === "journal" ? <Link href={`/b/${businessId}/reports/journal/${e.source.id}`}>{e.description}</Link> : e.description}</td>
                <td>{KINDS[e.source.type]}</td>
                {showFull && <td className="num hint">{e.fullAmountMinor !== undefined && e.fullAmountMinor !== e.amountMinor ? money(e.fullAmountMinor) : ""}</td>}
                <td className="num">{money(e.amountMinor)}</td>
              </tr>
            ))}
            {entries.length > 0 && <tr className="sum"><td colSpan={showFull ? 4 : 3}>Total</td><td className="num">{money(total)}</td></tr>}
          </tbody>
        </table>
        </div>
      </div>
    </>
  );
}
