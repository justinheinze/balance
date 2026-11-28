// Shared building blocks for the Balance visual system. See DESIGN.md.
import Link from "next/link";
import { formatMoney } from "@/core/money";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { adjacent, lastDay, periodOfKind, type Period, type PeriodContext } from "@/core/reports/period";

/** Page title, an optional one-line description, and the page's actions on the right. */
export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {description && <p className="hint">{description}</p>}
      </div>
      {actions && <div className="actions no-print">{actions}</div>}
    </header>
  );
}

/** Previous / current / next month, as links that keep the rest of the URL to the caller. */
export function MonthNav({ prevHref, prevLabel, current, nextHref, nextLabel, noun = "month" }: {
  prevHref: string; prevLabel: string; current: string; nextHref: string; nextLabel: string;
  /** What one step is, for screen readers: "month" or "year". */
  noun?: string;
}) {
  return (
    <nav className="month-nav no-print" aria-label={noun[0]!.toUpperCase() + noun.slice(1)}>
      <Link href={prevHref} aria-label={`Previous ${noun}, ${prevLabel}`}><ChevronLeft size={18} aria-hidden />{prevLabel}</Link>
      <strong aria-current="page">{current}</strong>
      <Link href={nextHref} aria-label={`Next ${noun}, ${nextLabel}`}>{nextLabel}<ChevronRight size={18} aria-hidden /></Link>
    </nav>
  );
}

/**
 * Report period switcher: month, quarter, year or a custom range, then
 * previous / current / next. Links keep only the period in the URL; pass
 * `keep` for other parameters the page needs (e.g. a drill-down row).
 */
export function PeriodNav({ period, ctx, keep = "" }: { period: Period; ctx: PeriodContext; keep?: string }) {
  const { prev, next } = adjacent(period, ctx);
  const href = (q: string) => `?${q}${keep ? `&${keep}` : ""}`;
  const kinds = [
    { kind: "month", label: "Month", q: periodOfKind(period, "month", ctx).query },
    { kind: "quarter", label: "Quarter", q: periodOfKind(period, "quarter", ctx).query },
    { kind: "year", label: "Year", q: periodOfKind(period, "year", ctx).query },
    { kind: "custom", label: "Custom", q: `from=${period.from}&to=${lastDay(period)}` },
  ] as const;
  const noun = period.kind === "custom" ? "range" : period.kind;
  // A custom range steps by its own length; its neighbours have no short name.
  const prevShort = period.kind === "custom" ? "Earlier" : prev.short;
  const nextShort = period.kind === "custom" ? "Later" : next.short;
  return (
    <div className="period-nav no-print">
      <nav className="period-kinds" aria-label="Report period">
        {kinds.map((k) => (
          <Link key={k.kind} href={href(k.q)} aria-current={period.kind === k.kind ? "page" : undefined}>{k.label}</Link>
        ))}
      </nav>
      <nav className="month-nav" aria-label={`Change ${noun}`}>
        <Link href={href(prev.query)} aria-label={`Previous ${noun}, ${prev.label}`}><ChevronLeft size={18} aria-hidden />{prevShort}</Link>
        <strong aria-current="page">{period.label}</strong>
        <Link href={href(next.query)} aria-label={`Next ${noun}, ${next.label}`}>{nextShort}<ChevronRight size={18} aria-hidden /></Link>
      </nav>
      {period.kind === "custom" && (
        <form className="period-custom" method="get">
          <label>From <input type="date" name="from" defaultValue={period.from} required /></label>
          <label>To <input type="date" name="to" defaultValue={lastDay(period)} required /></label>
          {keep.split("&").filter(Boolean).map((kv) => {
            const [k, v = ""] = kv.split("=");
            return <input key={k} type="hidden" name={k} value={decodeURIComponent(v)} />;
          })}
          <button type="submit" className="small">Show</button>
        </form>
      )}
    </div>
  );
}

/** A list of reports or other destinations: title, one line on what it answers, and an optional status. */
export function LinkList({ items }: { items: { href: string; title: string; description: string; status?: React.ReactNode }[] }) {
  return (
    <ul className="link-list">
      {items.map((i) => (
        <li key={i.href}>
          <Link href={i.href}>
            <span className="title">{i.title}</span>
            <span className="hint">{i.description}</span>
          </Link>
          {i.status && <span className="status">{i.status}</span>}
          <ChevronRight size={18} aria-hidden className="chev" />
        </li>
      ))}
    </ul>
  );
}

/** A page's one big number: large and light, with the cents stepped back. */
export function Stat({ amount, currency }: { amount: number; currency: string }) {
  const text = formatMoney(amount, currency);
  const dot = text.lastIndexOf(".");
  return (
    <p className="stat num">
      {dot < 0 ? text : <>{text.slice(0, dot)}<span className="cents">{text.slice(dot)}</span></>}
    </p>
  );
}

/** Two equal bars on a rounded tile: the books, balanced. */
export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden>
      <rect width="24" height="24" rx="7" fill="currentColor" />
      <rect x="6" y="8.5" width="12" height="2" rx="1" fill="var(--shell)" />
      <rect x="6" y="13.5" width="12" height="2" rx="1" fill="var(--shell)" />
    </svg>
  );
}

/** "Back to" link that sits above a detail page's header. */
export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link className="back no-print" href={href}><ChevronLeft size={18} aria-hidden />{children}</Link>;
}
