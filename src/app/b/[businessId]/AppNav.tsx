"use client";
import { IntentLink as Link } from "@/components/IntentLink";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  CalendarDays, ChartColumn, ChevronDown, Package, ChevronRight, Ellipsis, Gift, Grip, Ticket, Inbox, Download, House, List, Search, Wallet, HandCoins, Landmark, LogOut, PiggyBank, Plus, Receipt, ReceiptText, Settings, Upload, Contact, Car, FileText,
  type LucideIcon,
} from "lucide-react";
import { BrandMark } from "@/components/ui";
import { ThemeToggle } from "@/components/ThemeToggle";
import type { FoundEntry } from "./find-action";

const ICONS: Record<string, LucideIcon> = {
  today: CalendarDays, payment: HandCoins, expense: ReceiptText, expenses: Receipt, import: Upload, deposits: PiggyBank,
  bank: Landmark, reports: ChartColumn, payments: Wallet, export: Download, inbox: Inbox, packages: Ticket, giftcards: Gift,
  practitioners: Contact, settings: Settings, homemileage: Car, invoices: FileText, items: Package,
};

import type { NavGroup, NavItem, NavTab } from "./nav";

/** Away at least this long, and the screen is fetched afresh on return. */
const AWAY_MS = 5 * 60_000;

/** The phone's tab icons. */
const TAB_ICONS: Record<string, LucideIcon> = { today: House, activity: List, reports: ChartColumn, more: Grip };

export function AppNav({ base, business, role, actions, groups, utility, tabs, signOut, find, others = [] }: {
  base: string; business: string; role: string;
  /** "New payment" and "New expense": buttons above the menu on desktop. */
  actions: NavItem[];
  groups: NavGroup[];
  /** Occasional tools (Import, Export, Settings), set smaller at the foot. */
  utility: NavItem[];
  /** Phones: the tab bar's four places. */
  tabs: NavTab[];
  signOut: () => Promise<void>;
  /** Looks up payments and expenses by name or amount, for the search sheet's field. */
  find?: (typed: string) => Promise<FoundEntry[]>;
  /** The member's other businesses, for the switcher. */
  others?: { href: string; name: string }[];
}) {
  const path = usePathname();
  const router = useRouter();
  const sheet = useRef<HTMLDialogElement>(null);
  const sheetBody = useRef<HTMLDivElement>(null);
  const goInput = useRef<HTMLInputElement>(null);
  const more = useRef<HTMLDetailsElement>(null);
  const [mode, setMode] = useState<"go" | "add">("go");
  const [query, setQuery] = useState("");
  // Recording something new: the phone hides its tabs and offers Cancel instead, like a sheet.
  const composing = /\/(payments|expenses)\/new$/.test(path);
  const isCurrent = (href: string) => (href === base ? path === base : path === href || path.startsWith(href + "/"));
  // A tap is answered at once: the tab that was tapped lights up before its
  // screen has arrived, and a thin line shows along the top while it's fetched.
  const [going, setGoing] = useState<string | null>(null);
  useEffect(() => { setGoing(null); }, [path]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target || a.hasAttribute("download") || a.origin !== window.location.origin || a.pathname === window.location.pathname) return;
      setGoing(a.pathname);
      // A link that opens a file never changes the screen: let go after a few seconds.
      clearTimeout(timer);
      timer = setTimeout(() => setGoing(null), 6000);
    };
    document.addEventListener("click", onClick, true);
    return () => { document.removeEventListener("click", onClick, true); clearTimeout(timer); };
  }, []);
  /** Where the person is, or is on their way to. */
  const at = going ?? path;
  // Back after a while away (the app reopened, the tab picked again): the
  // screen is fetched afresh, so it shows the books as they are now, and the
  // server and database are awake again by the time anything is tapped. Not
  // while something is being typed, and only once the network answers, so a
  // dead spot leaves the screen as it was.
  useEffect(() => {
    let leftAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        leftAt = Date.now();
        return;
      }
      const away = leftAt ? Date.now() - leftAt : 0;
      leftAt = 0;
      const typing = document.activeElement?.matches("input, textarea, select, [contenteditable]");
      if (away < AWAY_MS || typing || /\/(new|edit)$/.test(window.location.pathname) || !navigator.onLine) return;
      fetch("/sw.js", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(4000) })
        .then((r) => { if (r.ok && document.visibilityState === "visible") router.refresh(); })
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [router]);
  // Close the sheet after navigating.
  useEffect(() => { sheet.current?.close(); more.current?.removeAttribute("open"); }, [path]);
  const open = (m: "go" | "add") => {
    setMode(m);
    if (!sheet.current?.open) sheet.current?.showModal();
    // With a keyboard, type straight away. On a phone, focus the sheet instead of the
    // search field, so the on-screen keyboard doesn't cover the list.
    if (m === "go" && window.matchMedia("(min-width: 960px)").matches) requestAnimationFrame(() => goInput.current?.focus());
    else sheetBody.current?.focus();
  };
  // Ctrl+K or Cmd+K opens search from anywhere; a click outside closes the rail's "More".
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); open("go"); }
      if (e.key === "Escape") more.current?.removeAttribute("open");
    };
    const onDown = (e: PointerEvent) => { if (more.current?.open && !more.current.contains(e.target as Node)) more.current.removeAttribute("open"); };
    // Any button marked data-open-find (the search buttons on phone pages) opens search.
    const onClick = (e: MouseEvent) => { if ((e.target as Element | null)?.closest?.("[data-open-find]")) { e.preventDefault(); open("go"); } };
    document.addEventListener("click", onClick);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", onDown); document.removeEventListener("click", onClick); };
  }, []);
  const only = actions[0];
  // Swipe the sheet down to close it. A drag only starts when the list is at its top,
  // so scrolling a long list back up doesn't close the sheet.
  const drag = useRef<{ y: number; dy: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const y = e.touches[0]?.clientY;
    drag.current = y !== undefined && (sheetBody.current?.scrollTop ?? 0) <= 0 ? { y, dy: 0 } : null;
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const d = drag.current, el = sheet.current, y = e.touches[0]?.clientY;
    if (!d || !el || y === undefined) return;
    d.dy = Math.max(0, y - d.y);
    el.style.transition = "none";
    el.style.transform = d.dy ? `translateY(${d.dy}px)` : "";
  };
  const onTouchEnd = () => {
    const d = drag.current, el = sheet.current;
    drag.current = null;
    if (!d || !el) return;
    el.style.transition = "";
    el.style.transform = "";
    // Far enough is 80 px, or a third of a short sheet.
    if (d.dy > Math.min(80, el.offsetHeight / 3)) el.close();
  };
  // Every page, in menu order, narrowed by what's typed.
  const pages = [...groups.flatMap((g) => g.items), ...utility];
  const q = query.trim().toLowerCase();
  const found = q ? pages.filter((i) => i.label.toLowerCase().includes(q)) : pages;
  // Entries in the books that match, looked up a moment after typing stops.
  const [entries, setEntries] = useState<{ for: string; rows: FoundEntry[] } | null>(null);
  useEffect(() => {
    if (!find || (q.length < 2 && !/^\$?\d/.test(q))) { setEntries(null); return; }
    let stale = false;
    const t = setTimeout(() => {
      find(q).then((rows) => { if (!stale) setEntries({ for: q, rows }); }).catch(() => { if (!stale) setEntries({ for: q, rows: [] }); });
    }, 250);
    return () => { stale = true; clearTimeout(t); };
  }, [q, find]);
  const looking = Boolean(find) && q.length > 0 && (q.length >= 2 || /^\$?\d/.test(q)) && entries?.for !== q;
  const rows = entries?.for === q ? entries.rows : [];
  const firstHref = found[0]?.href ?? rows[0]?.href;

  const link = (i: NavItem, className = "nav-link", size = 20) => {
    const Icon = ICONS[i.key];
    return (
      <Link eager key={i.key} href={i.href} className={className} aria-current={isCurrent(i.href) ? "page" : undefined}>
        {Icon && <Icon size={size} aria-hidden />}{i.label}
      </Link>
    );
  };
  // The desktop rail: an icon in a soft pill with its name underneath.
  const railLink = (i: NavItem) => {
    const Icon = ICONS[i.key];
    return (
      <Link eager key={i.key} href={i.href} className="rail-link" aria-current={isCurrent(i.href) ? "page" : undefined}>
        <span className="rail-ic">{Icon && <Icon size={20} aria-hidden />}</span>{i.label}
      </Link>
    );
  };
  const settings = utility.find((i) => i.key === "settings");
  const tools = utility.filter((i) => i.key !== "settings");

  return (
    <>
      <header className={composing ? "topbar composing" : "topbar"}>
        {composing && (
          <button type="button" className="compose-cancel" onClick={() => (window.history.length > 1 ? router.back() : router.push(base))}>Cancel</button>
        )}
        {others.length
          ? <Link href="/" className="biz" aria-label={`${business}. Switch business`}><i className="biz-dot" aria-hidden />{business}<ChevronDown size={14} aria-hidden /></Link>
          : <span className="biz"><i className="biz-dot" aria-hidden />{business}</span>}
        {/* Desktop only: search, and what can be recorded. */}
        <div className="topbar-tools">
          <button type="button" className="top-search" onClick={() => open("go")} aria-haspopup="dialog">
            <Search size={17} aria-hidden />Search
          </button>
          {actions.map((i, n) => (
            <Link eager key={i.key} href={i.href} className={n === 0 ? "button primary small" : "button small"} aria-current={isCurrent(i.href) ? "page" : undefined} aria-label={`New ${i.label.toLowerCase()}`}>
              <Plus size={16} aria-hidden />{i.label}
            </Link>
          ))}
        </div>
      </header>

      <nav className="rail" aria-label="Main">
        <Link href={groups[0]?.items[0]?.href ?? base} className="rail-brand brand" aria-label="two pans">
          <BrandMark />two pans
        </Link>
        <div className="rail-items">
          {groups.map((g, n) => (
            <div className="rail-group" key={g.label ?? n} role="group" aria-label={g.label}>{g.items.map(railLink)}</div>
          ))}
        </div>
        <div className="rail-foot">
          {settings && railLink(settings)}
          <details className="rail-more" ref={more}>
            <summary className="rail-link"><span className="rail-ic"><Ellipsis size={20} aria-hidden /></span>More</summary>
            <div className="rail-pop">
              <p className="rail-pop-biz"><strong>{business}</strong><span>{role}</span></p>
              {others.map((o) => <Link key={o.href} href={o.href} className="nav-link">Switch to {o.name}</Link>)}
              {tools.map((i) => link(i))}
              <ThemeToggle compact />
              <form action={signOut}>
                <button type="submit" className="nav-link"><LogOut size={20} aria-hidden />Sign out</button>
              </form>
            </div>
          </details>
        </div>
      </nav>

      {going && <div className="going-bar" aria-hidden />}
      {/* Phone and tablet: four places that never move, and a plus for what can be recorded. */}
      <nav className="tabbar" aria-label="Main" hidden={composing}>
        <div className="tabs">
          {tabs.map((t) => {
            const Icon = TAB_ICONS[t.key];
            const here = (t.href === base ? at === base : at === t.href || at.startsWith(t.href + "/")) || t.also.some((h) => at === h || at.startsWith(h + "/"));
            return (
              <Link eager key={t.key} href={t.href} className="tab" aria-current={here ? "page" : undefined}>
                {Icon && <Icon size={23} aria-hidden />}{t.label}
              </Link>
            );
          })}
        </div>
        {actions.length === 1 && only
          ? <Link eager href={only.href} className="tab-add" aria-label={`New ${only.label.toLowerCase()}`}><Plus size={28} aria-hidden /></Link>
          : actions.length > 1 && <button type="button" className="tab-add" onClick={() => open("add")} aria-haspopup="dialog" aria-label="Record something new"><Plus size={28} aria-hidden /></button>}
      </nav>
      <dialog ref={sheet} className={mode === "go" ? "go-sheet full" : "go-sheet"} aria-label={mode === "add" ? "Record something new" : "Search"}
        onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }} onClose={() => setQuery("")}
        onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}>
        <div className="go-sheet-body" ref={sheetBody} tabIndex={-1}>
          <button type="button" className="go-grab" onClick={() => sheet.current?.close()} aria-label="Close" />
          {mode === "go" && (
            <label className="go-field">
              <Search size={20} aria-hidden />
              <span className="visually-hidden">Find a page, name or amount</span>
              <input ref={goInput} type="search" placeholder={find ? "Find a page, name or amount" : "Find a page"} value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" autoCorrect="off" enterKeyHint="go"
                onKeyDown={(e) => { if (e.key === "Enter" && firstHref) { e.preventDefault(); router.push(firstHref); } }} />
            </label>
          )}
          {!query && actions.length > 0 && (
            <div className="go-actions">
              {actions.map((i) => {
                const Icon = ICONS[i.key];
                return <Link eager key={i.key} href={i.href} className="go-action" aria-label={`New ${i.label.toLowerCase()}`}>{Icon && <Icon size={20} aria-hidden />}{i.label}</Link>;
              })}
            </div>
          )}
          {mode === "go" && (
            <>
              <div className="go-list">
                {found.map((i) => (
                  <Link key={i.key} href={i.href} className="go-row" aria-current={isCurrent(i.href) ? "page" : undefined}>
                    {i.label}<ChevronRight size={18} aria-hidden />
                  </Link>
                ))}
                {found.length === 0 && rows.length === 0 && !looking && <p className="hint">{find ? "Nothing by that name or amount." : "No page by that name."}</p>}
              </div>
              {rows.length > 0 && (
                <div className="go-found" aria-label="In your books">
                  <p className="day-head"><span>In your books</span></p>
                  {rows.map((r) => (
                    <Link key={r.key} href={r.href} className="day-row">
                      <span className="day-main">
                        <span className="day-title">{r.title}</span>
                        <span className="day-sub"><span className="day-sub-text">{r.sub}</span>{r.flag && <span className="badge warn">{r.flag}</span>}</span>
                      </span>
                      <span className="day-right">{r.amount}</span>
                    </Link>
                  ))}
                </div>
              )}
              {looking && found.length === 0 && <p className="hint go-looking" role="status">Looking…</p>}
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
