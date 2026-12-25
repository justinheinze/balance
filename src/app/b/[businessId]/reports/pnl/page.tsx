import { keptRead } from "@/lib/session";
import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { formatMoney } from "@/core/money";
import { pnlSeries, type PnlReport, type PnlRow, type PnlSection } from "@/core/reports/pnl";
import { alignRows, change, monthsFor, otherPeriod, parseCompare, trailingMonths, trendGeometry, type CompareWith } from "@/core/reports/compare";
import type { Period } from "@/core/reports/period";
import { keptAgainst, pnlSentence, topLines } from "@/core/reports/summary";
import { TAX_QUESTIONS } from "@/core/onboarding";
import { ledger } from "@/lib/db";
import { reportPage, type ReportSearch } from "@/lib/reports";
import { BackLink, PageHeader, PeriodNav, Stat } from "@/components/ui";

const range = (p: Period) => ({ from: p.from, to: p.to });

export default async function Pnl({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<ReportSearch & { compare?: string }> }) {
  const { businessId } = await params;
  const q = await searchParams;
  const { m, ctx, period } = await reportPage(businessId, q);
  const compare = parseCompare(q.compare);

  // The columns after the period itself: one other period, or its months.
  const others: Period[] = compare === "months" ? monthsFor(period) : compare ? [otherPeriod(period, ctx, compare)] : [];
  const trend = trailingMonths(period);
  // Phones say how this period did against the one before it.
  const earlier = otherPeriod(period, ctx, "prev");
  const reports = await keptRead(m, "/reports/pnl#1", [await params, await searchParams], (db) => pnlSeries(db, businessId, [period, ...others, ...trend, earlier].map(range)));
  const earlierTotals = reports[reports.length - 1]!.totals;
  const r = reports[0]!;
  const otherReports = reports.slice(1, 1 + others.length);
  const trendPoints = trend.map((p, i) => ({ period: p, totals: reports[1 + others.length + i]!.totals }));

  const money = (v: number) => formatMoney(v, r.currency);
  const base = `/b/${businessId}/reports/pnl`;
  const detail = (p: Period, section: PnlSection, key: string) => `${base}/detail?${p.query}&section=${section}&row=${encodeURIComponent(key)}`;
  const showFull = !compare && r.expenses.some((e) => e.fullAmountMinor !== undefined && e.fullAmountMinor !== e.amountMinor);

  // Columns, left to right. Side by side: the earlier period, then this one, then the change.
  // Month by month: each month, then the period's total.
  const months = compare === "months";
  const columns: { period: Period; report: PnlReport; label: string }[] = months
    ? others.map((p, i) => ({ period: p, report: otherReports[i]!, label: p.label.replace(/^(\w{3})\w* (\d{4})$/, "$1 $2") }))
    : compare
      ? [{ period: others[0]!, report: otherReports[0]!, label: others[0]!.label }, { period, report: r, label: period.label }]
      : [{ period, report: r, label: period.label }];
  // A single month shown month by month has no total of its own to add: the months run before it.
  const monthsTotal = months && others.length > 1 && others[0]!.from === period.from;

  const delta = (now: number, before: number) => {
    const c = change(now, before);
    if (c.minor === 0) return <span className="hint">No change</span>;
    return <>{c.minor > 0 ? "+" : "−"}{money(Math.abs(c.minor))}{c.pct !== null && <span className="hint"> {c.pct > 0 ? "+" : "−"}{Math.abs(c.pct)}%</span>}</>;
  };

  const table = (section: PnlSection, pick: (x: PnlReport) => PnlRow[], total?: (x: PnlReport) => number, label?: string) => {
    const rows = alignRows(columns.map((c) => pick(c.report)));
    const cells = (amounts: number[], link?: (i: number) => string) => (
      <>
        {amounts.map((a, i) => (
          <td className="num" key={i}>{a === 0 && months ? <span className="hint" aria-label="Nothing">–</span> : link && a !== 0 ? <Link href={link(i)}>{money(a)}</Link> : money(a)}</td>
        ))}
        {monthsTotal && <td className="num total">{money(amounts.reduce((t, a) => t + a, 0))}</td>}
        {compare && !months && <td className="num">{delta(amounts[1]!, amounts[0]!)}</td>}
      </>
    );
    return (
      <div className="table-wrap">
        <table className={compare ? `compare${months ? " months" : ""}` : undefined}>
          {compare && (
            <thead>
              <tr>
                <td />
                {columns.map((c) => <th scope="col" className="num" key={c.period.from}>{c.label}</th>)}
                {monthsTotal && <th scope="col" className="num">Total</th>}
                {!months && <th scope="col" className="num">Change</th>}
              </tr>
            </thead>
          )}
          <tbody>
            {rows.length === 0 && <tr><td className="hint" colSpan={columns.length + 2}>None in {compare ? "these periods" : "this period"}.</td></tr>}
            {rows.map((row) => {
              const own = pick(r).find((x) => x.name === row.name && x.categoryId === row.categoryId);
              return (
                <tr key={row.key}>
                  {compare
                    ? <th scope="row">{row.name}</th>
                    : <td><Link href={detail(period, section, row.key)}>{row.name}</Link></td>}
                  {showFull && section === "expenses" && <td className="num hint">{own?.fullAmountMinor !== undefined && own.fullAmountMinor !== own.amountMinor ? `of ${money(own.fullAmountMinor)}` : ""}</td>}
                  {compare ? cells(row.amounts, (i) => detail(columns[i]!.period, section, row.key)) : <td className="num">{money(row.amounts[0]!)}</td>}
                </tr>
              );
            })}
            {total && (
              <tr className="sum">
                {compare ? <th scope="row">{label}</th> : <td colSpan={showFull && section === "expenses" ? 2 : 1}>{label}</td>}
                {cells(columns.map((c) => total(c.report)))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  };

  // Phones, on its own: each side's largest lines, the rest folded under one row.
  const lines = (section: PnlSection, title: string, rows: PnlRow[], totalMinor: number) => {
    const { top, rest, restMinor } = topLines(alignRows([rows]), (x) => x.amounts[0]!);
    const row = (x: (typeof top)[number]) => (
      <Link className="day-row slim" key={x.key} href={detail(period, section, x.key)}>
        <span className="day-main"><span className="day-title">{x.name}</span></span>
        <span className="day-right">{money(x.amounts[0]!)}</span>
      </Link>
    );
    return (
      <section className="report-lines phone-shell-only" aria-label={title}>
        <h2 className="day-head"><span>{title}</span><span>{money(totalMinor)}</span></h2>
        {top.length === 0 && <p className="hint">None in this period.</p>}
        {top.map(row)}
        {rest.length > 0 && (
          <details>
            <summary className="day-row slim"><span className="day-main"><span className="day-title">Everything else</span></span><span className="day-right">{money(restMinor)}</span></summary>
            {rest.map(row)}
          </details>
        )}
      </section>
    );
  };
  const tablesOn = compare ? "card" : "card wide-shell-only";

  const { incomeMinor, expensesMinor, netMinor } = r.totals;
  const today = DateTime.now().setZone(ctx.timeZone).toISODate() ?? "";
  const against = keptAgainst(r.totals, earlierTotals, money, earlier.label, today >= period.from && today < period.to);
  const keptShare = incomeMinor > 0 && netMinor > 0 ? Math.round((netMinor / incomeMinor) * 100) : 0;
  const before = compare && !months ? otherReports[0]!.totals : null;
  const prevWord = period.kind === "custom" ? "The range before" : `Previous ${period.kind}`;
  const choices: { key: CompareWith | null; label: string }[] = [
    { key: null, label: "On its own" },
    { key: "prev", label: prevWord },
    { key: "year", label: "A year earlier" },
    { key: "months", label: "Month by month" },
  ];
  const questions = r.unconfirmedSettings.map((k) => TAX_QUESTIONS.find((x) => x.key === k)?.question ?? k);
  const keep = compare ? `compare=${compare}` : "";

  // The trend: what was kept in each of the twelve months ending with this period.
  const W = 720, H = 120;
  const g = trendGeometry(trendPoints, W, H);
  const hasTrend = trendPoints.some((p) => p.totals.incomeMinor !== 0 || p.totals.expensesMinor !== 0);
  // Best and lowest among months with anything in them; an empty month isn't a bad month.
  const active = trendPoints.filter((p) => p.totals.incomeMinor !== 0 || p.totals.expensesMinor !== 0);
  const best = active.reduce<(typeof active)[number] | null>((a, b) => (!a || b.totals.netMinor > a.totals.netMinor ? b : a), null);
  const worst = active.reduce<(typeof active)[number] | null>((a, b) => (!a || b.totals.netMinor < a.totals.netMinor ? b : a), null);

  return (
    <>
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader title="Profit and loss" description={<span className="no-print">Select any {compare ? "amount" : "line"} to see the entries behind it.</span>} />
      <h2 className="print-only">{period.label}{compare === "months" ? ", month by month" : before ? `, beside ${others[0]!.label}` : ""}</h2>
      <input type="checkbox" id="report-options" className="options-toggle" defaultChecked={Boolean(compare) || period.kind === "custom"} />
      <PeriodNav period={period} ctx={ctx} keep={keep} />
      <label htmlFor="report-options" className="options-label phone-shell-only no-print">Period and compare</label>
      <div className="compare-nav no-print">
        <span id="compare-label" className="hint">Compare</span>
        <nav className="period-kinds" aria-labelledby="compare-label">
          {choices.map((c) => (
            <Link key={c.label} href={`?${period.query}${c.key ? `&compare=${c.key}` : ""}`} aria-current={compare === c.key ? "page" : undefined}>{c.label}</Link>
          ))}
        </nav>
      </div>
      {!compare && (
        <section className="report-say phone-shell-only" aria-label="Bottom line">
          <p className="say">{pnlSentence(r.totals, money, period.label)}</p>
          {against && <p className="today-sub">{against}</p>}
        </section>
      )}
      <div className="pnl-overview">
        <section className={compare ? "kept" : "kept wide-shell-only"} aria-label="Bottom line">
          <p className="today-label">{netMinor >= 0 ? "You kept" : "You spent more than came in by"}</p>
          <Stat amount={Math.abs(netMinor)} currency={r.currency} />
          {before && <p className="today-sub">{delta(netMinor, before.netMinor)} against {others[0]!.label}</p>}
          {!before && incomeMinor > 0 && netMinor >= 0 && (
            <>
              <p className="today-sub">{keptShare}% of the {money(incomeMinor)} that came in</p>
              <div className="meter" aria-hidden><i style={{ width: `${Math.min(100, keptShare)}%` }} /></div>
            </>
          )}
          <div className="tiles">
            <div><span>Came in</span><strong className="num">{money(incomeMinor)}</strong>{before && <span className="num">{delta(incomeMinor, before.incomeMinor)}</span>}</div>
            <div><span>Went out</span><strong className="num">{money(expensesMinor)}</strong>{before && <span className="num">{delta(expensesMinor, before.expensesMinor)}</span>}</div>
          </div>
        </section>
        {questions.length > 0 && (
          <aside className="notice pnl-questions">
            <details className="no-print">
              <summary>{questions.length} {questions.length === 1 ? "question" : "questions"} for your preparer</summary>
              <ul>{questions.map((question) => <li key={question}>{question}</li>)}</ul>
            </details>
            <div className="print-only">
              <strong>Not yet confirmed with your preparer</strong>
              <ul>{questions.map((question) => <li key={question}>{question}</li>)}</ul>
            </div>
            <p className="no-print">These settings are unconfirmed and may affect this report.</p>
            <Link className="no-print" href={`/b/${businessId}/settings/tax`}>Review settings</Link>
          </aside>
        )}
      </div>
      {r.notes.map((n) => <p className="hint" key={n}>{n}</p>)}
      {compare === "months" && others.length === 6 && !monthsTotal && <p className="hint">The six months ending with {period.label}.</p>}
      {!compare && lines("income", "Came in", r.income, incomeMinor)}
      {!compare && lines("expenses", "Went out", r.expenses, expensesMinor)}
      <section className={tablesOn}><h2>Income</h2>{table("income", (x) => x.income, (x) => x.totals.incomeMinor, "Total income")}</section>
      <section className={tablesOn}><h2>Expenses</h2>{table("expenses", (x) => x.expenses, (x) => x.totals.expensesMinor, "Total expenses")}</section>
      <section className={tablesOn}>
        <div className="table-wrap">
          <table className={compare ? "compare" : undefined}>
            <tbody>
              <tr className="sum net">
                {compare ? <th scope="row">Net profit</th> : <td>Net profit</td>}
                {columns.map((c) => <td className="num" key={c.period.from}>{money(c.report.totals.netMinor)}</td>)}
                {monthsTotal && <td className="num total">{money(columns.reduce((t, c) => t + c.report.totals.netMinor, 0))}</td>}
                {before && <td className="num">{delta(netMinor, before.netMinor)}</td>}
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      {!compare && (
        <section className="card">
          <h2>Held, not income or expense</h2>
          <p className="hint">{r.heldNote}</p>
          {table("notOnPnl", (x) => x.notOnPnl)}
        </section>
      )}
      {hasTrend && best && worst && (
        <section className="card trend no-print">
          <h2>Kept each month</h2>
          <p className="hint">
            The twelve months ending {trend[11]!.label}. Best: {best.period.label}, {money(best.totals.netMinor)}.
            {worst.period.from !== best.period.from && <> Lowest: {worst.period.label}, {money(worst.totals.netMinor)}.</>}
          </p>
          <svg className="trend-chart" viewBox={`0 0 ${W} ${H + 24}`} role="img" aria-label={`Net profit for each of the twelve months ending ${trend[11]!.label}`}>
            <line x1="0" x2={W} y1={g.zeroY} y2={g.zeroY} className="trend-zero" />
            {g.bars.map((b) => {
              const current = b.point.period.from >= period.from && b.point.period.from < period.to;
              const loss = b.point.totals.netMinor < 0;
              return (
                <a key={b.point.period.from} href={`?${b.point.period.query}`} aria-label={`${b.point.period.label}: ${loss ? "lost" : "kept"} ${money(Math.abs(b.point.totals.netMinor))}`}>
                  <title>{`${b.point.period.label}: ${loss ? "−" : ""}${money(Math.abs(b.point.totals.netMinor))}`}</title>
                  {/* The whole column is the target, so a short bar is as easy to hit as a tall one. */}
                  <rect x={b.x - 3} y="0" width={b.width + 6} height={H + 24} className="trend-hit" />
                  {b.height > 0 && <rect x={b.x} y={b.y} width={b.width} height={Math.max(2, b.height)} rx="3" className={`trend-bar${current ? " current" : ""}${loss ? " loss" : ""}`} />}
                  <text x={b.x + b.width / 2} y={H + 18} textAnchor="middle" className="trend-label">{b.point.period.short.slice(0, 3)}</text>
                </a>
              );
            })}
          </svg>
          <p className="hint"><Link href={`?${period.query}&compare=months`}>See these as a table</Link></p>
        </section>
      )}
    </>
  );
}
