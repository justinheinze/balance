import "server-only";
import { businessShape, MENU_PROFILE_COLUMNS } from "@/core/menu";
import { sendsInvoices } from "@/core/invoices";
import { businessTypeInfo, headingTerms } from "@/core/business-types";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { keptForBusiness } from "@/lib/kept";
import { canExport, type requireMembership } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { settingsSections } from "./settings/sections";

export interface NavItem { key: string; href: string; label: string }
/** A run of menu entries. The first group of the desktop rail has no label: it is the daily loop. */
export interface NavGroup { label?: string; items: NavItem[] }
/** A phone tab, and the pages that count as being in it. */
export interface NavTab extends NavItem { also: string[] }

type Member = Awaited<ReturnType<typeof requireMembership>>;

/**
 * Every page this business's menu offers, worked out once from the person's
 * role and the onboarding answers, in three shapes: the desktop rail
 * (groups and utility), the phone's four tabs, and the phone's More screen.
 */
export async function loadMenu(m: Member, businessId: string) {
  const base = `/b/${businessId}`;
  const r = m.role;
  // One question to the database for the whole menu, and the answer is kept
  // until anything in the business changes (src/lib/kept.ts): the frame around
  // every screen then needs no database at all. Kept per role, since what a
  // person may see of the business differs by role.
  const p = await keptForBusiness(businessId, ["menu", r], async () => (await ledger.ask(m.actor, [{
    text: `SELECT ${PROFILE_SOURCE_COLUMNS}, ${MENU_PROFILE_COLUMNS}, sends_invoices,
                  EXISTS (SELECT 1 FROM demo_businesses d WHERE d.business_id = $1) AS menu_sample,
                  (SELECT b.currency FROM businesses b WHERE b.id = $1) AS menu_currency,
                  EXISTS (SELECT 1 FROM invoices i WHERE i.business_id = $1) AS menu_has_invoices
             FROM (SELECT $1::uuid AS id) one LEFT JOIN business_profiles bp ON bp.business_id = one.id`,
    values: [businessId],
  }]))[0]!.rows[0]);
  // Deposits and Bank only show when the onboarding answers call for them.
  const { features } = planFor(p);
  // Which pages fit this business, from its onboarding answers (src/core/menu.ts).
  const shape = businessShape(p);
  const sample = Boolean(p.menu_sample);
  const terms = businessTypeInfo(p.business_type).terms;
  const currency = p.menu_currency as string;
  // Invoices show when onboarding said the business bills clients, or once it has any.
  const invoices = sendsInvoices(p, Boolean(p.menu_has_invoices));
  const reports = can(r, "viewReports");
  const settings = settingsSections(base, r, { owner: m.realRole === "owner", billing: m.billing !== null });
  const item = (key: string, path: string, label: string): NavItem => ({ key, href: path ? `${base}/${path}` : base, label });
  const today = r === "accountant" ? null : item("today", "", "Today");
  const inbox = can(r, "reviewInbox") ? item("inbox", "inbox", "Inbox") : null;
  const payments = reports ? item("payments", "payments", "Payments") : null;
  const expenses = can(r, "recordExpense") || reports ? item("expenses", "expenses", "Expenses") : null;
  const reportsItem = reports ? item("reports", "reports", "Reports") : null;
  const sells = [
    reports && invoices ? item("invoices", "invoices", "Invoices") : null,
    reports && shape.items ? item("items", "items", "Items") : null,
    can(r, "recordPayment") && shape.packages ? item("packages", "packages", "Packages") : null,
    reports && shape.giftCards ? item("giftcards", "gift-cards", "Gift cards") : null,
  ].filter((i): i is NavItem => i !== null);
  const business = [
    reports && shape.team ? item("practitioners", "practitioners", headingTerms(terms).People) : null,
    reports && features.deposits ? item("deposits", "deposits", "Deposits") : null,
    reports && features.bank ? item("bank", "bank", "Bank") : null,
    reports && shape.homeOrRoad ? item("homemileage", "home-and-mileage", "Home and mileage") : null,
  ].filter((i): i is NavItem => i !== null);
  const utility = [
    can(r, "importCsv") ? item("import", "import", "Import") : null,
    canExport(m) ? item("export", "export", "Export") : null,
    settings.length ? item("settings", "settings", "Settings") : null,
  ].filter((i): i is NavItem => i !== null);

  // Quick actions: two buttons beside search on desktop, the plus on phones.
  const actions: NavItem[] = [
    ...(can(r, "recordPayment") ? [item("payment", "payments/new", "Payment")] : []),
    ...(can(r, "recordExpense") ? [item("expense", "expenses/new", "Expense")] : []),
  ];
  // The desktop rail: the daily loop, then what onboarding turned on.
  const groups: NavGroup[] = [
    { items: [today, inbox, payments, expenses, reportsItem].filter((i): i is NavItem => i !== null) },
    { label: "Tracking", items: [...sells, ...business] },
  ].filter((g) => g.items.length > 0);

  // Phones: four places that never move. Activity is payments, expenses and
  // deposits in one list; a person who can only record expenses goes to those.
  const activity: NavTab | null = reports
    ? { ...item("activity", "activity", "Activity"), also: [`${base}/payments`, `${base}/expenses`, `${base}/deposits`, `${base}/bank`] }
    : expenses ? { ...expenses, label: "Activity", key: "activity", also: [] } : null;
  const tabs: NavTab[] = [
    today && { ...today, also: [`${base}/inbox`] },
    activity,
    reportsItem && { ...reportsItem, also: [] },
    { ...item("more", "more", "More"), also: [...sells, ...business, ...utility].map((i) => i.href) },
  ].filter((t): t is NavTab => Boolean(t));

  // The phone's More screen: the pages visited now and then, in short groups.
  const more: NavGroup[] = [
    { label: "What you sell", items: sells },
    { label: "Your business", items: business },
    { label: "Your books", items: [...(inbox ? [inbox] : []), ...utility] },
  ].filter((g) => g.items.length > 0);

  return { base, actions, groups, utility, tabs, more, sample, currency };
}
