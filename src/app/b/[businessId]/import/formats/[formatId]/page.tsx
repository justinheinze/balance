import { notFound } from "next/navigation";
import { TENDERS } from "@/core/canonical";
import { flatMapping } from "@/core/import-formats";
import { TARGETS, type Target } from "@/core/import-fields";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { formOptions } from "@/lib/queries";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { FormatEditor } from "./FormatEditor";
import { removeFormat } from "./actions";

export default async function EditFormat({ params }: { params: Promise<{ businessId: string; formatId: string }> }) {
  const { businessId, formatId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv") || !/^[0-9a-f-]{36}$/.test(formatId)) notFound();
  const format = await keptRead(m, "/import/formats/[formatId]#1", [await params], async (db) =>
    (await db.query(
      `SELECT c.display_name AS name, c.settings,
              (SELECT count(*) FROM raw_events r WHERE r.connection_id = c.id)::int AS rows_imported
         FROM connections c WHERE c.id = $1 AND c.business_id = $2 AND c.adapter_key = 'csv' AND c.status = 'active'`,
      [formatId, businessId],
    )).rows[0] as { name: string; settings: Record<string, any>; rows_imported: number } | undefined,
  );
  if (!format) notFound();
  const options = await keptCall(m, "formOptions", [], () => formOptions(m.actor));
  const target = format.settings.target as Target;
  const p = options.profile;
  return (
    <>
      <BackLink href={`/b/${businessId}/import`}>Import a file</BackLink>
      <PageHeader
        title={`Edit “${format.name}”`}
        description={`${TARGETS[target] ?? "A CSV export"}. Changes apply to files you import from now on. ${
          format.rows_imported > 0 ? `The ${format.rows_imported} row${format.rows_imported === 1 ? "" : "s"} already imported stay as they are.` : ""
        }`}
      />
      <FormatEditor
        businessId={businessId}
        formatId={formatId}
        initial={{
          name: format.name,
          target,
          cols: flatMapping(format.settings.columns ?? {}),
          dateFormat: format.settings.dateFormat ?? "MM/DD/YYYY",
          decimal: format.settings.decimalSeparator ?? ".",
          amountSign: format.settings.amountSign ?? "positive_is_money_in",
          accountId: format.settings.accountId ?? "",
          tenderValues: format.settings.tenderValues ?? {},
          defaultTender: format.settings.defaultTender ?? "card",
          destinationAccountId: format.settings.destinationAccountId,
        }}
        accounts={options.accounts}
        tenders={[...TENDERS]}
        show={{ giftCards: p.sells_gift_cards !== false, packages: p.sells_packages !== false, retail: p.sells_retail !== false, salesTax: p.collects_sales_tax !== false }}
      />
      <section className="card">
        <h2>Stop using this format</h2>
        <p className="hint">It won't be offered for new files. Everything already imported with it stays in your books.</p>
        <form action={removeFormat.bind(null, businessId, formatId)}>
          <button type="submit">Remove this format</button>
        </form>
      </section>
    </>
  );
}
