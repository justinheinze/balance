import { logsMileage, worksFromHome } from "@/core/home-mileage";
import { sendsInvoices } from "@/core/invoices";
import { headingTerms, loadTerms } from "@/core/business-types";
import { can, ROLE_LABELS } from "@/core/roles";
import { signOut } from "@/lib/auth";
import { ledger } from "@/lib/db";
import { homeFor, requireMembership } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { isDemoBusiness } from "@/core/demo";
import { OfflineSync } from "@/components/offline/OfflineSync";
import { AppNav, type NavGroup, type NavItem } from "./AppNav";
import { settingsSections } from "./settings/sections";
import { startDemoOver } from "./_components/demo-actions";

export default async function BusinessLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const base = `/b/${businessId}`;
  const r = m.role;
  // Deposits and Bank only show when the onboarding answers call for them.
  const { features, sells, practitioners, sample, terms, homeOrRoad, currency, invoices } = await ledger.tx(m.actor, async (db) => {
    const p = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS}, sells_packages, sells_gift_cards, practitioner_arrangement, work_locations, sends_invoices, business_type::text FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0];
    // Packages and gift cards show unless onboarding said the business doesn't sell them.
    return {
      ...planFor(p),
      sells: { packages: p?.sells_packages !== false, giftCards: p?.sells_gift_cards !== false },
      // Practitioners show unless onboarding said the owner does every treatment.
      practitioners: p?.practitioner_arrangement !== "owner_only",
      sample: await isDemoBusiness(db, businessId),
      terms: await loadTerms(db, businessId),
      // Home and mileage shows for a business that works from home or travels to clients.
      homeOrRoad: worksFromHome(p?.work_locations) || logsMileage(p?.work_locations),
      currency: (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0]?.currency as string,
      // Invoices show when onboarding said the business bills clients, or once it has any.
      invoices: sendsInvoices(p, Boolean((await db.query("SELECT 1 FROM invoices WHERE business_id = $1 LIMIT 1", [businessId])).rows[0])),
    };
  });
  const settings = settingsSections(base, r);
  // Quick actions sit above the menu as two buttons, not as menu entries.
  const actions: NavItem[] = [
    ...(can(r, "recordPayment") ? [{ key: "payment", href: `${base}/payments/new`, label: "Payment", short: "Payment" }] : []),
    ...(can(r, "recordExpense") ? [{ key: "expense", href: `${base}/expenses/new`, label: "Expense", short: "Expense" }] : []),
  ];
  const groups: NavGroup[] = [
    {
      // The daily loop: what happened, what needs a look, the records, the numbers.
      items: [
        ...(r === "accountant" ? [] : [{ key: "today", href: base, label: "Today" }]),
        ...(can(r, "reviewInbox") ? [{ key: "inbox", href: `${base}/inbox`, label: "Inbox" }] : []),
        ...(can(r, "viewReports") ? [{ key: "payments", href: `${base}/payments`, label: "Payments" }] : []),
        ...(can(r, "recordExpense") || can(r, "viewReports") ? [{ key: "expenses", href: `${base}/expenses`, label: "Expenses" }] : []),
        ...(can(r, "viewReports") ? [{ key: "reports", href: `${base}/reports`, label: "Reports" }] : []),
      ],
    },
    {
      // Only what onboarding turned on: balances owed to clients and staff, and money to match.
      label: "Tracking",
      items: [
        ...(can(r, "viewReports") && invoices ? [{ key: "invoices", href: `${base}/invoices`, label: "Invoices" }] : []),
        ...(can(r, "viewReports") && practitioners ? [{ key: "practitioners", href: `${base}/practitioners`, label: headingTerms(terms).People }] : []),
        ...(can(r, "recordPayment") && sells.packages ? [{ key: "packages", href: `${base}/packages`, label: "Packages" }] : []),
        ...(can(r, "viewReports") && sells.giftCards ? [{ key: "giftcards", href: `${base}/gift-cards`, label: "Gift cards" }] : []),
        ...(can(r, "viewReports") && features.deposits ? [{ key: "deposits", href: `${base}/deposits`, label: "Deposits" }] : []),
        ...(can(r, "viewReports") && features.bank ? [{ key: "bank", href: `${base}/bank`, label: "Bank" }] : []),
        ...(can(r, "viewReports") && homeOrRoad ? [{ key: "homemileage", href: `${base}/home-and-mileage`, label: "Home and mileage", short: "Mileage" }] : []),
      ],
    },
  ].filter((g) => g.items.length > 0);
  // Occasional tools, set smaller at the foot of the menu.
  const utility: NavItem[] = [
    ...(can(r, "importCsv") ? [{ key: "import", href: `${base}/import`, label: "Import" }] : []),
    ...(can(r, "exportData") ? [{ key: "export", href: `${base}/export`, label: "Export" }] : []),
    ...(settings.length ? [{ key: "settings", href: `${base}/settings`, label: "Settings" }] : []),
  ];

  return (
    <div className="app">
      <AppNav
        base={base}
        business={m.name}
        role={ROLE_LABELS[m.role]}
        actions={actions}
        groups={groups}
        utility={utility}
        tabs={r === "accountant" ? ["reports", "payments", "expenses", "export"] : ["today", "payment", "expense", "reports"]}
        others={m.businesses.filter((b) => b.businessId !== businessId).map((b) => ({ href: homeFor(b), name: b.name }))}
        signOut={async () => { "use server"; await signOut({ redirectTo: "/signin" }); }}
      />
      <div className="app-main">
        <main>
          <OfflineSync business={{ businessId, userId: m.actor.userId, name: m.name, currency,
            canPayment: can(r, "recordPayment"), canExpense: can(r, "recordExpense") }} />
          {sample && (
            <div className="notice sample-banner" role="note">
              <p><strong>Sample business</strong> with made-up data</p>
              {can(r, "manageMembers") && (
                <details>
                  <summary>Start over</summary>
                  <p>Deletes this sample business and everything in it, then opens onboarding so you can answer the questions again.</p>
                  <form action={startDemoOver.bind(null, businessId)}>
                    <button className="small danger" type="submit">Delete it and start over</button>
                  </form>
                </details>
              )}
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
