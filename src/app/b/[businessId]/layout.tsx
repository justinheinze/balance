import { can, ROLE_LABELS } from "@/core/roles";
import { signOut } from "@/lib/auth";
import { requireMembership } from "@/lib/session";
import { AppNav, type NavGroup } from "./AppNav";

export default async function BusinessLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const base = `/b/${businessId}`;
  const r = m.role;
  const groups: NavGroup[] = [
    {
      label: "Front desk",
      items: [
        { key: "today", href: base, label: "Today" },
        ...(can(r, "recordPayment") ? [{ key: "payment", href: `${base}/payments/new`, label: "New payment", short: "Payment" }] : []),
        ...(can(r, "recordExpense") ? [{ key: "expense", href: `${base}/expenses/new`, label: "New expense", short: "Expense" }] : []),
      ],
    },
    {
      label: "Books",
      items: [
        ...(can(r, "viewReports") ? [{ key: "payments", href: `${base}/payments`, label: "Payments" }] : []),
        ...(can(r, "recordExpense") || can(r, "viewReports") ? [{ key: "expenses", href: `${base}/expenses`, label: "Expenses" }] : []),
        ...(can(r, "viewReports") ? [{ key: "deposits", href: `${base}/deposits`, label: "Deposits" }] : []),
        ...(can(r, "viewReports") ? [{ key: "bank", href: `${base}/bank`, label: "Bank" }] : []),
        ...(can(r, "importCsv") ? [{ key: "import", href: `${base}/import`, label: "Import" }] : []),
        ...(can(r, "viewReports") ? [{ key: "pnl", href: `${base}/reports/pnl`, label: "Profit & loss", short: "P&L" }] : []),
        ...(can(r, "exportData") ? [{ key: "export", href: `${base}/export`, label: "Export" }] : []),
      ],
    },
    {
      label: "Settings",
      items: [
        ...(can(r, "viewReports") ? [{ key: "tax", href: `${base}/settings/tax`, label: "Tax settings" }] : []),
        ...(can(r, "viewReports") ? [{ key: "categories", href: `${base}/settings/categories`, label: "Categories" }] : []),
        ...(can(r, "manageMembers") ? [{ key: "members", href: `${base}/settings/members`, label: "Members" }] : []),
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
        tabs={["today", "payment", "expense", "pnl"]}
        signOut={async () => { "use server"; await signOut({ redirectTo: "/signin" }); }}
      />
      <div className="app-main"><main>{children}</main></div>
    </div>
  );
}
