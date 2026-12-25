// Shared building blocks for the two pans visual system. See DESIGN.md.
import { IntentLink as Link } from "@/components/IntentLink";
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

export interface DayListRow { key: string; href: string; title: string; sub?: React.ReactNode; flag?: string; right: React.ReactNode }
export interface DayListGroup { key: string; label?: string; summary?: React.ReactNode; rows: DayListRow[] }

/**
 * The phone and tablet form of a list: two-line rows, grouped under a day,
 * each row one tap target. Tables stay for desktop; a page renders both and
 * the stylesheet shows one (`.day-list` under 960 px, `.wide-shell-only` above).
 */
export function DayList({ groups, empty, foot }: { groups: DayListGroup[]; empty: string; foot?: React.ReactNode }) {
  return (
    <div className="day-list">
      {groups.length === 0 && <p className="hint">{empty}</p>}
      {groups.map((g) => (
        <section key={g.key} aria-label={g.label}>
          {g.label && <h2 className="day-head"><span>{g.label}</span>{g.summary && <span>{g.summary}</span>}</h2>}
          {g.rows.map((r) => (
            <Link key={r.key} href={r.href} className="day-row">
              <span className="day-main">
                <span className="day-title">{r.title}</span>
                {(r.sub || r.flag) && <span className="day-sub">{r.sub && <span className="day-sub-text">{r.sub}</span>}{r.flag && <span className="badge warn">{r.flag}</span>}</span>}
              </span>
              <span className="day-right">{r.right}</span>
            </Link>
          ))}
        </section>
      ))}
      {foot}
    </div>
  );
}

/** Rows that share a day (or any key) become one group, in the order they arrive. */
export function groupRows<T>(rows: T[], keyOf: (row: T) => string): { key: string; rows: T[] }[] {
  const groups: { key: string; rows: T[] }[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else groups.push({ key, rows: [row] });
  }
  return groups;
}

/** Previous / current / next month, as links that keep the rest of the URL to the caller. */
export function MonthNav({ prevHref, prevLabel, current, nextHref, nextLabel, noun = "month" }: {
  prevHref: string; prevLabel: string; current: string; nextHref: string; nextLabel: string;
  /** What one step is, for screen readers: "month" or "year". */
  noun?: string;
}) {
  return (
    <nav className="month-nav no-print" aria-label={noun[0]!.toUpperCase() + noun.slice(1)}>
      <Link eager href={prevHref} aria-label={`Previous ${noun}, ${prevLabel}`}><ChevronLeft size={18} aria-hidden />{prevLabel}</Link>
      <strong aria-current="page">{current}</strong>
      <Link eager href={nextHref} aria-label={`Next ${noun}, ${nextLabel}`}>{nextLabel}<ChevronRight size={18} aria-hidden /></Link>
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
        <Link eager href={href(prev.query)} aria-label={`Previous ${noun}, ${prev.label}`}><ChevronLeft size={18} aria-hidden /><span>{prevShort}</span></Link>
        <strong aria-current="page">{period.label}</strong>
        <Link eager href={href(next.query)} aria-label={`Next ${noun}, ${next.label}`}><span>{nextShort}</span><ChevronRight size={18} aria-hidden /></Link>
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
  return <p className="stat num"><MoneyParts text={formatMoney(amount, currency)} /></p>;
}

/** An amount with its cents small and raised, after Mercury: the dollars read first. */
export function Money({ amount, currency }: { amount: number; currency: string }) {
  return <span className="money num"><MoneyParts text={formatMoney(amount, currency)} /></span>;
}

function MoneyParts({ text }: { text: string }) {
  const dot = text.lastIndexOf(".");
  return dot < 0 ? <>{text}</> : <>{text.slice(0, dot)}<span className="cents">{text.slice(dot)}</span></>;
}

/** A soft round mark with someone's initials, so a list reads by who, not by column. */
export function Initials({ name }: { name: string | null }) {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const first = words[0] ?? "", last = words.length > 1 ? words[words.length - 1] ?? "" : "";
  const letters = (first.charAt(0) + last.charAt(0)).toUpperCase();
  return <span className="initials" aria-hidden>{letters || "·"}</span>;
}

/**
 * The two pans mark: a rounded tile with a circle cut out of it in two halves,
 * the lower half slid to the right so the two sit in balance. The halves are
 * holes, so whatever is behind the tile shows through; the tile takes the
 * text color (dark on light, white on dark). The same shapes are in
 * src/app/icon.svg and scripts/make-app-icons.mjs.
 */
export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 100 100" fill="currentColor" aria-hidden>
      <path fillRule="evenodd" d="M23 0H77A23 23 0 0 1 100 23V77A23 23 0 0 1 77 100H23A23 23 0 0 1 0 77V23A23 23 0 0 1 23 0ZM15.84 48.04A28 28 0 0 1 71.84 48.04ZM28.16 51.96A28 28 0 0 0 84.16 51.96Z" />
    </svg>
  );
}

/** "Back to" link that sits above a detail page's header. */
export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link eager className="back no-print" href={href}><ChevronLeft size={18} aria-hidden />{children}</Link>;
}
