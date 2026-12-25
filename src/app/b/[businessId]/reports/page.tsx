import { businessShape, MENU_PROFILE_COLUMNS } from "@/core/menu";
import { businessTypeInfo } from "@/core/business-types";
import { notFound } from "next/navigation";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { keptScreen, requireMembership, canExport } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { LinkList, PageHeader } from "@/components/ui";
import { canAsk } from "@/core/ask";
import { aiDeps } from "@/lib/assistance";
import { AskBooks } from "./_ask/AskBooks";

// The reports hub: every report, grouped by when it's used. Each report has
// its own period switcher (month, quarter, year or custom).
export default async function Reports({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  // What the business does decides which reports are listed. Kept until something in the business is saved (keptScreen).
  const { p, hasApps, asking } = await keptScreen(m, ["reports"], async () => ({
    ...(await ledger.ask(m.actor, [
      { text: `SELECT ${PROFILE_SOURCE_COLUMNS}, collects_sales_tax, ${MENU_PROFILE_COLUMNS} FROM business_profiles WHERE business_id = $1`, values: [businessId] },
      { text: "SELECT EXISTS (SELECT 1 FROM apps WHERE business_id = $1) AS yes", values: [businessId] },
    ]).then(([profile, apps]) => ({ p: profile!.rows[0], hasApps: apps!.rows[0].yes as boolean }))),
    asking: await canAsk(aiDeps(), m.actor, m.role),
  }));
  const { features } = planFor(p);
  const salesTax = p?.collects_sales_tax !== false;
  const shape = businessShape(p);
  const terms = businessTypeInfo(p?.business_type).terms;
  const apps = shape.apps || hasApps;
  const base = `/b/${businessId}/reports`;

  return (
    <>
      <PageHeader title="Reports" description="Every number links to the entries behind it. Pick a month, quarter, year or your own dates on each report." />
      {asking && <AskBooks businessId={businessId} />}
      <section className="card">
        <h2>Performance</h2>
        <LinkList
          items={[
            { href: `${base}/pnl`, title: "Profit and loss", description: "Income and expenses by category, on their own or beside an earlier period." },
            { href: `${base}/week`, title: "Last week", description: "What came in, went out and was kept, against the week before." },
            ...(apps ? [{ href: `${base}/apps`, title: "Profit and loss by app", description: "What each app brought in and cost, and what's shared." }] : []),
            ...(shape.marketplace
              ? [{ href: `${base}/marketplaces`, title: "Profit by marketplace", description: "What each marketplace brought in, what it kept in fees and labels, and what the items sold there cost." }]
              : []),
            ...(shape.items
              ? [{ href: `${base}/marketplaces/items`, title: "Profit by item", description: "Each item sold: what it brought in, its share of the fees, what it cost and what was left." }]
              : []),
            { href: `${base}/forecast`, title: "Cash forecast", description: "What's safe to spend after the costs that are coming and the money held for taxes." },
          ]}
        />
      </section>
      <section className="card">
        <h2>The books</h2>
        <LinkList
          items={[
            { href: `${base}/balance-sheet`, title: "Balance sheet", description: "What the business has, what it owes and what's left for the owner, at the end of any day." },
            { href: `${base}/trial-balance`, title: "Trial balance", description: "Every account with its balance, debits beside credits, for your accountant." },
            { href: `${base}/ledger`, title: "General ledger", description: "Each account's entries with a running balance." },
            { href: `${base}/journal`, title: "Journal", description: "Every entry as a debit and a credit. Post opening balances and adjustments by hand." },
          ]}
        />
      </section>
      <section className="card">
        <h2>Bookkeeping checks</h2>
        <LinkList
          items={[
            { href: `/b/${businessId}/expenses/recurring`, title: "Recurring costs", description: "What comes back every week, month or year, what it adds up to, and anything that changed or went missing." },
            { href: `${base}/receipts`, title: "Missing receipts", description: "Expenses with no receipt attached." },
            ...(shape.tips
              ? [{ href: `${base}/tips`, title: `Tips by ${terms.person}`, description: `Tips collected, paid out and still owed to each ${terms.person}.` }]
              : []),
            ...(features.deposits
              ? [{ href: `${base}/payouts`, title: "Payout reconciliation", description: "Card payments, refunds and fees against the deposits that arrived." }]
              : []),
          ]}
        />
      </section>
      {canExport(m) && (
        <section className="card">
          <h2>For your preparer</h2>
          <LinkList
            items={[
              { href: `/b/${businessId}/export#year-end`, title: "Year-end package", description: "Every report for the year, the receipts and the raw records, in one zip to download or share by link." },
              { href: `/b/${businessId}/settings/tax`, title: "Questions for the preparer", description: m.role === "accountant" ? "Confirm the owner's settings and leave notes." : "What your preparer should confirm, with their notes." },
            ]}
          />
        </section>
      )}
      <section className="card">
        <h2>Tax time</h2>
        <LinkList
          items={[
            ...(salesTax
              ? [{ href: `${base}/sales-tax`, title: "Sales tax", description: "Taxable sales by rate, tax collected and paid, and what's owed, for each filing period." }]
              : []),
            {
              href: `${base}/balances?asOf=${new Date().getFullYear() - 1}-12-31`, title: "Balances owed",
              description: shape.packages || shape.giftCards
                ? "Unspent gift cards, unused packages and other money held for someone else, as of a date."
                : "Subscriptions paid ahead, deposits and other money held for someone else, as of a date.",
            },
            ...(shape.team
              ? [{ href: `${base}/contractors?period=${new Date().getFullYear() - 1}`, title: "Contractor payments", description: "What each contractor was paid in the year, with W-9 status, for the 1099-NEC." }]
              : []),
            { href: `${base}/estimates`, title: "Estimate worksheet", description: "Profit so far this year, the share you set aside for taxes, and estimated payments made." },
            { href: `${base}/tax-lines?period=${new Date().getFullYear() - 1}`, title: "Tax category summary", description: "Totals grouped by the tax form line each category maps to." },
            ...(features.deposits || shape.marketplace
              ? [{
                  href: `${base}/payouts?period=${new Date().getFullYear() - 1}`,
                  title: shape.marketplace ? "Sales totals for the 1099-K" : "Card totals for the 1099-K",
                  description: shape.marketplace
                    ? "Each year's sales on each marketplace, to compare with the 1099-K it sends."
                    : "Each year's card payments, to compare with the form your card processor sends.",
                }]
              : []),
          ]}
        />
      </section>
      <p className="hint">two pans records and organizes the numbers; it doesn&apos;t give tax advice. Go through these with your preparer.</p>
    </>
  );
}
