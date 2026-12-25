import { IntentLink as Link } from "@/components/IntentLink";
import {
  ArrowLeftRight, BookOpen, Car, ChevronRight, Contact, Download, FileText, Gift, Inbox, Landmark, LogOut, Package, PiggyBank, Search, Settings, Ticket, Upload,
  type LucideIcon,
} from "lucide-react";
import { signOut } from "@/lib/auth";
import { docsUrl } from "@/core/docs";
import { homeFor, requireMembership } from "@/lib/session";
import { ThemeToggle } from "@/components/ThemeToggle";
import { loadMenu } from "../nav";
import { SampleNote } from "../_components/SampleNote";

const ICONS: Record<string, LucideIcon> = {
  invoices: FileText, items: Package, packages: Ticket, giftcards: Gift, practitioners: Contact, deposits: PiggyBank, bank: Landmark,
  homemileage: Car, inbox: Inbox, import: Upload, export: Download, settings: Settings,
};

/**
 * Phones: the fourth tab. Everything visited now and then, in short groups,
 * then the person's own things (other businesses, appearance, sign out).
 */
export default async function More({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const { more, sample } = await loadMenu(m, businessId);
  const others = m.businesses.filter((b) => b.businessId !== businessId);
  return (
    <div className="more-screen">
      <div className="screen-head">
        <h1>More</h1>
        <button type="button" className="screen-find" data-open-find aria-label="Find a page, name or amount"><Search size={22} aria-hidden /></button>
      </div>
      {more.map((g) => (
        <section className="group" key={g.label} aria-label={g.label}>
          <h2 className="group-label">{g.label}</h2>
          <div className="group-list">
            {g.items.map((i) => {
              const Icon = ICONS[i.key];
              return (
                <Link key={i.key} href={i.href} className="group-row">
                  <span className="row-tile">{Icon && <Icon size={18} aria-hidden />}</span>
                  <span className="row-label">{i.label}</span>
                  <ChevronRight size={18} aria-hidden className="row-chev" />
                </Link>
              );
            })}
          </div>
        </section>
      ))}
      <section className="group" aria-label="You">
        <h2 className="group-label">You</h2>
        <div className="group-list">
          {others.map((o) => (
            <Link key={o.businessId} href={homeFor(o)} className="group-row">
              <span className="row-tile"><ArrowLeftRight size={18} aria-hidden /></span>
              <span className="row-label">Switch to {o.name}</span>
              <ChevronRight size={18} aria-hidden className="row-chev" />
            </Link>
          ))}
          <a href={docsUrl()} target="_blank" rel="noopener noreferrer" className="group-row">
            <span className="row-tile"><BookOpen size={18} aria-hidden /></span>
            <span className="row-label">Help and docs</span>
            <ChevronRight size={18} aria-hidden className="row-chev" />
          </a>
          <div className="group-row static">
            <span className="row-label">Appearance</span>
            <ThemeToggle compact />
          </div>
          <form action={async () => { "use server"; await signOut({ redirectTo: "/signin" }); }}>
            <button type="submit" className="group-row">
              <span className="row-tile"><LogOut size={18} aria-hidden /></span>
              <span className="row-label">Sign out</span>
            </button>
          </form>
        </div>
      </section>
      {sample && <SampleNote businessId={businessId} role={m.role} />}
    </div>
  );
}
