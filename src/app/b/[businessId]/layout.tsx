import { can, ROLE_LABELS } from "@/core/roles";
import { signOut } from "@/lib/auth";
import { ledger } from "@/lib/db";
import { homeFor, requireMembership } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { isDemoBusiness } from "@/core/demo";
import { AppNav, type NavGroup } from "./AppNav";
import { startDemoOver } from "./_components/demo-actions";

export default async function BusinessLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const base = `/b/${businessId}`;
  const r = m.role;
  // Deposits and Bank only show when the onboarding answers call for them.
  const { features, sells, practitioners, sample } = await ledger.tx(m.actor, async (db) => {
    const p = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS}, sells_packages, sells_gift_cards, practitioner_arrangement FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0];
    // Packages and gift cards show unless onboarding said the business doesn't sell them.
    return {
      ...planFor(p),
      sells: { packages: p?.sells_packages !== false, giftCards: p?.sells_gift_cards !== false },
      // Practitioners show unless onboarding said the owner does every treatment.
      practitioners: p?.practitioner_arrangement !== "owner_only",
      sample: await isDemoBusiness(db, businessId),
    };
  });
  const groups: NavGroup[] = [
    {
      label: "Front desk",
      items: [
        ...(r === "accountant" ? [] : [{ key: "today", href: base, label: "Today" }]),
        ...(can(r, "recordPayment") ? [{ key: "payment", href: `${base}/payments/new`, label: "New payment", short: "Payment" }] : []),
        ...(can(r, "recordExpense") ? [{ key: "expense", href: `${base}/expenses/new`, label: "New expense", short: "Expense" }] : []),
        ...(can(r, "recordPayment") && sells.packages ? [{ key: "packages", href: `${base}/packages`, label: "Packages" }] : []),
        ...(can(r, "viewReports") && sells.giftCards ? [{ key: "giftcards", href: `${base}/gift-cards`, label: "Gift cards" }] : []),
      ],
    },
    {
      label: "Books",
      items: [
        ...(can(r, "reviewInbox") ? [{ key: "inbox", href: `${base}/inbox`, label: "Inbox" }] : []),
        ...(can(r, "viewReports") ? [{ key: "payments", href: `${base}/payments`, label: "Payments" }] : []),
        ...(can(r, "viewReports") && practitioners ? [{ key: "practitioners", href: `${base}/practitioners`, label: "Practitioners" }] : []),
        ...(can(r, "recordExpense") || can(r, "viewReports") ? [{ key: "expenses", href: `${base}/expenses`, label: "Expenses" }] : []),
        ...(can(r, "viewReports") && features.deposits ? [{ key: "deposits", href: `${base}/deposits`, label: "Deposits" }] : []),
        ...(can(r, "viewReports") && features.bank ? [{ key: "bank", href: `${base}/bank`, label: "Bank" }] : []),
        ...(can(r, "importCsv") ? [{ key: "import", href: `${base}/import`, label: "Import" }] : []),
        ...(can(r, "viewReports") ? [{ key: "reports", href: `${base}/reports`, label: "Reports" }] : []),
        ...(can(r, "exportData") ? [{ key: "export", href: `${base}/export`, label: "Export" }] : []),
      ],
    },
    {
      label: "Settings",
      items: [
        ...(can(r, "viewReports") ? [{ key: "sources", href: `${base}/settings/sources`, label: "Money sources" }] : []),
        ...(can(r, "viewReports") ? [{ key: "tax", href: `${base}/settings/tax`, label: "Tax settings" }] : []),
        ...(can(r, "viewReports") ? [{ key: "categories", href: `${base}/settings/categories`, label: "Categories" }] : []),
        ...(can(r, "manageMembers") ? [{ key: "members", href: `${base}/settings/members`, label: "Members" }] : []),
        ...(can(r, "viewAssistance") ? [{ key: "assistance", href: `${base}/settings/assistance`, label: "Assistance" }] : []),
        ...(can(r, "connectAssistants") ? [{ key: "assistants", href: `${base}/settings/assistants`, label: "Connected assistants" }] : []),
      ],
    },
  ].filter((g) => g.items.length > 0);

  return (
    <div className="app">
      <AppNav
        base={base}
        business={m.name}
        role={ROLE_LABELS[m.role]}
        groups={groups}
        tabs={r === "accountant" ? ["reports", "payments", "export", "tax"] : ["today", "payment", "expense", "reports"]}
        others={m.businesses.filter((b) => b.businessId !== businessId).map((b) => ({ href: homeFor(b), name: b.name }))}
        signOut={async () => { "use server"; await signOut({ redirectTo: "/signin" }); }}
      />
      <div className="app-main">
        <main>
          {sample && (
            <div className="notice sample-banner" role="note">
              <p><strong>Sample business.</strong> Every client, payment and bank line here is made up for a demo.</p>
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
