// Shared building blocks for the Balance visual system. See DESIGN.md.
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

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
export function MonthNav({ prevHref, prevLabel, current, nextHref, nextLabel }: {
  prevHref: string; prevLabel: string; current: string; nextHref: string; nextLabel: string;
}) {
  return (
    <nav className="month-nav no-print" aria-label="Month">
      <Link href={prevHref} aria-label={`Previous month, ${prevLabel}`}><ChevronLeft size={18} aria-hidden />{prevLabel}</Link>
      <strong aria-current="page">{current}</strong>
      <Link href={nextHref} aria-label={`Next month, ${nextLabel}`}>{nextLabel}<ChevronRight size={18} aria-hidden /></Link>
    </nav>
  );
}

/** The woven two-line mark, as a small logo. */
export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 26 26" aria-hidden>
      <rect width="26" height="26" rx="7" fill="currentColor" />
      <rect x="0" y="15" width="26" height="2" fill="var(--shell)" />
      <rect x="0" y="19" width="26" height="2" fill="var(--shell)" />
    </svg>
  );
}

/** "Back to" link that sits above a detail page's header. */
export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link className="back no-print" href={href}><ChevronLeft size={18} aria-hidden />{children}</Link>;
}
