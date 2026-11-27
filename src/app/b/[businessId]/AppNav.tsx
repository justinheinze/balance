"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import {
  CalendarDays, ChartColumn, Gift, Ticket, Inbox, Cable, Download, Ellipsis, Wallet, Tags, HandCoins, Landmark, LogOut, PiggyBank, Receipt, ReceiptText, ScrollText, Upload, Users, Contact,
  type LucideIcon,
} from "lucide-react";
import { BrandMark } from "@/components/ui";

const ICONS: Record<string, LucideIcon> = {
  today: CalendarDays, payment: HandCoins, expense: ReceiptText, expenses: Receipt, import: Upload, deposits: PiggyBank,
  bank: Landmark, reports: ChartColumn, tax: ScrollText, members: Users, payments: Wallet, export: Download, categories: Tags, inbox: Inbox, sources: Cable, packages: Ticket, giftcards: Gift, practitioners: Contact,
};

export interface NavItem { key: string; href: string; label: string; short?: string }
export interface NavGroup { label: string; items: NavItem[] }

export function AppNav({ base, business, role, groups, tabs, signOut, others = [] }: {
  base: string; business: string; role: string; groups: NavGroup[]; tabs: string[]; signOut: () => Promise<void>;
  /** The member's other businesses, for the switcher. */
  others?: { href: string; name: string }[];
}) {
  const path = usePathname();
  const more = useRef<HTMLDetailsElement>(null);
  const isCurrent = (href: string) => (href === base ? path === base : path === href || path.startsWith(href + "/"));
  // Close the "More" sheet after navigating.
  useEffect(() => { if (more.current) more.current.open = false; }, [path]);

  const all = groups.flatMap((g) => g.items);
  const tabItems = tabs.map((k) => all.find((i) => i.key === k)).filter((i): i is NavItem => !!i);
  const rest = groups.map((g) => ({ ...g, items: g.items.filter((i) => !tabs.includes(i.key)) })).filter((g) => g.items.length > 0);
  const moreCurrent = rest.some((g) => g.items.some((i) => isCurrent(i.href)));

  const link = (i: NavItem) => {
    const Icon = ICONS[i.key];
    return (
      <Link key={i.key} href={i.href} className="nav-link" aria-current={isCurrent(i.href) ? "page" : undefined}>
        {Icon && <Icon size={20} aria-hidden />}{i.label}
      </Link>
    );
  };
  const signOutForm = (
    <form action={signOut}>
      <button type="submit" className="nav-link"><LogOut size={20} aria-hidden />Sign out</button>
    </form>
  );

  return (
    <>
      <header className="topbar">
        {others.length ? <Link href="/" className="biz" aria-label={`${business}. Switch business`}>{business}</Link> : <span className="biz">{business}</span>}
        <span className="role">{role}</span>
      </header>

      <nav className="rail" aria-label="Main">
        <div className="brand"><BrandMark />Balance</div>
        <div className="biz"><strong>{business}</strong><span>{role}</span></div>
        {others.length > 0 && (
          <details className="switch">
            <summary>Switch business</summary>
            {others.map((o) => <Link key={o.href} href={o.href}>{o.name}</Link>)}
          </details>
        )}
        {groups.map((g) => (
          <div className="nav-group" key={g.label}>
            <p className="nav-group-label">{g.label}</p>
            {g.items.map(link)}
          </div>
        ))}
        <div className="signout">{signOutForm}</div>
      </nav>

      <nav className="tabbar" aria-label="Main">
        {tabItems.map((i) => {
          const Icon = ICONS[i.key];
          return (
            <Link key={i.key} href={i.href} className="tab" aria-current={isCurrent(i.href) ? "page" : undefined}>
              {Icon && <Icon size={24} aria-hidden />}{i.short ?? i.label}
            </Link>
          );
        })}
        <details className="more" ref={more}>
          <summary className="tab" aria-current={moreCurrent ? "page" : undefined}><Ellipsis size={24} aria-hidden />More</summary>
          <div className="sheet">
            {rest.map((g) => (
              <div className="nav-group" key={g.label}>
                <p className="nav-group-label">{g.label}</p>
                {g.items.map(link)}
              </div>
            ))}
            {signOutForm}
          </div>
        </details>
      </nav>
    </>
  );
}
