import { notFound } from "next/navigation";
import { TENDERS } from "@/core/canonical";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { formOptions } from "@/lib/queries";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { ImportWizard } from "./ImportWizard";
import { LinkList, PageHeader } from "@/components/ui";
import { TARGETS, type Target } from "@/core/import-fields";
import { whyUnavailable } from "@/core/assistance";
import { aiDeps } from "@/lib/assistance";
import { listAdapters } from "@/adapters/registry";
import { NONE } from "@/core/sources";
import { isSellingType } from "@/core/business-types";

function sellsThroughStores(p: { payment_channels?: string[] | null; business_type?: string }): boolean {
  return p.payment_channels ? p.payment_channels.some((c) => c === "app_store" || c === "reseller" || c === "marketplace") : isSellingType(p.business_type);
}

export default async function Import({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) notFound();
  const options = await keptCall(m, "formOptions", [], () => formOptions(m.actor));
  const formats = await keptRead(m, "/import#1", [await params, await searchParams], async (db) =>
    (
      await db.query(
        `SELECT id, display_name AS name, settings->>'target' AS target FROM connections
          WHERE business_id = $1 AND adapter_key = 'csv' AND status = 'active' ORDER BY display_name`,
        [businessId],
      )
    ).rows as { id: string; name: string; target: string }[],
  );
  const canGuess = await keptRead(m, "/import#2", [await params, await searchParams], async (db) => !(await whyUnavailable(db, aiDeps().adapters, businessId, "import_mapping", "choose")));
  return (
    <>
      {q.formatSaved && <p className="notice ok" role="status">Format saved. Files you import from now on are read with the new choices.</p>}
      {q.removed && <p className="notice ok" role="status">Format removed. Everything imported with it stays in your books.</p>}
      <PageHeader
        title="Import a file"
        description="Upload a CSV export of payments, deposits or a bank or card statement. Tell us once which column is which, and that format is saved for next time. Importing the same file twice never creates duplicates."
      />
      {listAdapters().some((a) => a.history) && (options.profile as { previous_software?: string | null }).previous_software !== NONE && (
        <section className="card">
          <h2>Coming from another program?</h2>
          <LinkList items={[{
            href: `/b/${businessId}/import/history`,
            title: "Bring in your history",
            description: "Past years from a personal finance or bookkeeping program (QIF), or bank statement files (OFX, QFX), with their categories.",
          }]} />
        </section>
      )}
      {listAdapters().some((a) => a.storeReports) && sellsThroughStores(options.profile as { payment_channels?: string[] | null; business_type?: string }) && (
        <section className="card">
          <h2>Selling through an app store or a reseller?</h2>
          <LinkList items={[{
            href: `/b/${businessId}/import/store-reports`,
            title: "Bring in store or reseller reports",
            description: "A store's monthly reports, or a reseller's payout report: sales, the commission or fees, the tax it paid, and the deposit.",
          }]} />
        </section>
      )}
      <ImportWizard
        businessId={businessId}
        canGuess={canGuess}
        formats={formats}
        accounts={options.accounts}
        currency={options.currency}
        tenders={[...TENDERS]}
        show={{ giftCards: options.profile.sells_gift_cards !== false, packages: options.profile.sells_packages !== false,
                retail: options.profile.sells_retail !== false, salesTax: options.profile.collects_sales_tax !== false }}
      />
      {formats.length > 0 && (
        <section className="card">
          <h2>Saved formats</h2>
          <p className="hint">Rename one, change its columns when an export changes, or stop using it.</p>
          <LinkList items={formats.map((f) => ({ href: `/b/${businessId}/import/formats/${f.id}`, title: f.name, description: TARGETS[f.target as Target] ?? "CSV export" }))} />
        </section>
      )}
    </>
  );
}
