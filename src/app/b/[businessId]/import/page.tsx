import { notFound } from "next/navigation";
import { TENDERS } from "@/core/canonical";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { formOptions } from "@/lib/queries";
import { requireMembership } from "@/lib/session";
import { ImportWizard } from "./ImportWizard";
import { PageHeader } from "@/components/ui";
import { whyUnavailable } from "@/core/assistance";
import { aiDeps } from "@/lib/assistance";

export default async function Import({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) notFound();
  const options = await formOptions(m.actor);
  const formats = await ledger.tx(m.actor, async (db) =>
    (
      await db.query(
        `SELECT id, display_name AS name, settings->>'target' AS target FROM connections
          WHERE business_id = $1 AND adapter_key = 'csv' AND status = 'active' ORDER BY display_name`,
        [businessId],
      )
    ).rows as { id: string; name: string; target: string }[],
  );
  const canGuess = await ledger.tx(m.actor, async (db) => !(await whyUnavailable(db, aiDeps().adapters, businessId, "import_mapping", "choose")));
  return (
    <>
      <PageHeader
        title="Import a file"
        description="Upload a CSV export of payments, deposits or a bank or card statement. Tell us once which column is which, and that format is saved for next time. Importing the same file twice never creates duplicates."
      />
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
    </>
  );
}
