import Link from "next/link";
import { can, ROLE_LABELS } from "@/core/roles";
import { signOut } from "@/lib/auth";
import { requireMembership } from "@/lib/session";

export default async function BusinessLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const base = `/b/${businessId}`;
  return (
    <>
      <nav className="top" aria-label="Main">
        <span className="biz">{m.name} <span className="hint">· {ROLE_LABELS[m.role]}</span></span>
        <Link href={base}>Today</Link>
        {can(m.role, "recordPayment") && <Link href={`${base}/payments/new`}>New payment</Link>}
        {can(m.role, "recordExpense") && <Link href={`${base}/expenses/new`}>New expense</Link>}
        {can(m.role, "viewReports") && <Link href={`${base}/payments`}>Payments</Link>}
        {(can(m.role, "recordExpense") || can(m.role, "viewReports")) && <Link href={`${base}/expenses`}>Expenses</Link>}
        {can(m.role, "importCsv") && <Link href={`${base}/import`}>Import</Link>}
        {can(m.role, "viewReports") && <Link href={`${base}/deposits`}>Deposits</Link>}
        {can(m.role, "viewReports") && <Link href={`${base}/bank`}>Bank</Link>}
        {can(m.role, "viewReports") && <Link href={`${base}/reports/pnl`}>Profit &amp; loss</Link>}
        {can(m.role, "viewReports") && <Link href={`${base}/settings/tax`}>Tax settings</Link>}
        {can(m.role, "viewReports") && <Link href={`${base}/settings/categories`}>Categories</Link>}
        {can(m.role, "exportData") && <Link href={`${base}/export`}>Export</Link>}
        {can(m.role, "manageMembers") && <Link href={`${base}/settings/members`}>Members</Link>}
        <form action={async () => { "use server"; await signOut({ redirectTo: "/signin" }); }}>
          <button className="link" type="submit">Sign out</button>
        </form>
      </nav>
      <main>{children}</main>
    </>
  );
}
