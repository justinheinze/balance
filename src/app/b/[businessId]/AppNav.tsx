"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import {
  CalendarDays, ChartColumn, Gift, Ticket, Inbox, Download, Ellipsis, Wallet, HandCoins, Landmark, LogOut, PiggyBank, Plus, Receipt, ReceiptText, Settings, Upload, Contact, Car, FileText,
  type LucideIcon,
} from "lucide-react";
import { BrandMark } from "@/components/ui";

const ICONS: Record<string, LucideIcon> = {
  today: CalendarDays, payment: HandCoins, expense: ReceiptText, expenses: Receipt, import: Upload, deposits: PiggyBank,
  bank: Landmark, reports: ChartColumn, payments: Wallet, export: Download, inbox: Inbox, packages: Ticket, giftcards: Gift,
  practitioners: Contact, settings: Settings, homemileage: Car, invoices: FileText,
};

export interface NavItem { key: string; href: string; label: string; short?: string }
/** A run of menu entries. The first group has no label: it is the daily loop. */
export interface NavGroup { label?: string; items: NavItem[] }

export function AppNav({ base, business, role, actions, groups, utility, tabs, signOut, others = [] }: {
  base: string; business: string; role: string;
  /** "New payment" and "New expense": buttons above the menu on desktop. */
  actions: NavItem[];
  groups: NavGroup[];
  /** Occasional tools (Import, Export, Settings), set smaller at the foot. */
  utility: NavItem[];
  /** Keys shown in the phone tab bar; everything else goes in More. */
  tabs: string[];
  signOut: () => Promise<void>;
  /** The member's other businesses, for the switcher. */
  others?: { href: string; name: string }[];
}) {
  const path = usePathname();
  const more = useRef<HTMLDetailsElement>(null);
  const isCurrent = (href: string) => (href === base ? path === base : path === href || path.startsWith(href + "/"));
  // Close the "More" sheet after navigating.
  useEffect(() => { if (more.current) more.current.open = false; }, [path]);

  const all = [...actions, ...groups.flatMap((g) => g.items), ...utility];
  const tabItems = tabs.map((k) => all.find((i) => i.key === k)).filter((i): i is NavItem => !!i);
  const notTab = (i: NavItem) => !tabs.includes(i.key);
  const sheetActions = actions.filter(notTab);
  const sheetGroups = groups.map((g) => ({ ...g, items: g.items.filter(notTab) })).filter((g) => g.items.length > 0);
  const sheetUtility = utility.filter(notTab);
  // A tab that matches wins: /expenses/new is the Expense tab, not Expenses in More.
  const moreCurrent = !tabItems.some((i) => isCurrent(i.href)) && [...sheetActions, ...sheetGroups.flatMap((g) => g.items), ...sheetUtility].some((i) => isCurrent(i.href));

  const link = (i: NavItem, className = "nav-link", size = 20) => {
    const Icon = ICONS[i.key];
    return (
      <Link key={i.key} href={i.href} className={className} aria-current={isCurrent(i.href) ? "page" : undefined}>
        {Icon && <Icon size={size} aria-hidden />}{i.label}
      </Link>
    );
  };
  const groupList = (gs: NavGroup[]) => gs.map((g, n) => (
    <div className="nav-group" key={g.label ?? n}>
      {g.label && <p className="nav-group-label">{g.label}</p>}
      {g.items.map((i) => link(i))}
    </div>
  ));
  const actionRow = (items: NavItem[]) => items.length > 0 && (
    <div className="nav-actions">
      {items.map((i) => (
        <Link key={i.key} href={i.href} className="nav-action" aria-current={isCurrent(i.href) ? "page" : undefined} aria-label={`New ${i.label.toLowerCase()}`}>
          <Plus size={18} aria-hidden />{i.label}
        </Link>
      ))}
    </div>
  );
  const signOutForm = (
    <form action={signOut}>
      <button type="submit" className="nav-link small"><LogOut size={18} aria-hidden />Sign out</button>
    </form>
  );

  return (
    <>
      <header className="topbar">
        {others.length ? <Link href="/" className="biz" aria-label={`${business}. Switch business`}>{business}</Link> : <span className="biz">{business}</span>}
        <span className="role">{role}</span>
      </header>

      <nav className="rail" aria-label="Main">
        <div className="brand"><BrandMark />balance</div>
        <div className="biz"><strong>{business}</strong><span>{role}</span></div>
        {others.length > 0 && (
          <details className="switch">
            <summary>Switch business</summary>
            {others.map((o) => <Link key={o.href} href={o.href}>{o.name}</Link>)}
          </details>
        )}
        {actionRow(actions)}
        {groupList(groups)}
        <div className="nav-foot">
          {utility.map((i) => link(i, "nav-link small", 18))}
          {signOutForm}
        </div>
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
            {actionRow(sheetActions)}
            {groupList(sheetGroups)}
            <div className="nav-foot">
              {sheetUtility.map((i) => link(i, "nav-link small", 18))}
              {signOutForm}
            </div>
          </div>
        </details>
      </nav>
    </>
  );
}
