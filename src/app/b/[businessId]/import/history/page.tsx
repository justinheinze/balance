import { IntentLink as Link } from "@/components/IntentLink";
import { Building2, FileUp } from "lucide-react";
import { notFound } from "next/navigation";
import { listAdapters } from "@/adapters/registry";
import { can } from "@/core/roles";
import { historyPrograms, NONE, OTHER } from "@/core/sources";
import { ledger } from "@/lib/db";
import { formOptions } from "@/lib/queries";
import { requireMembership, keptRead, keptCall } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { HistoryImport } from "./HistoryImport";

// Reading and recording several years of history can take a while.
export const maxDuration = 300;

export default async function ImportHistory({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) notFound();
  const adapters = listAdapters().filter((a) => a.history);
  if (adapters.length === 0) notFound();
  const options = await keptCall(m, "formOptions", [], () => formOptions(m.actor));
  const { previous, waiting } = await keptRead(m, "/import/history#1", [await params], async (db) => ({
    previous: (await db.query("SELECT previous_software FROM business_profiles WHERE business_id = $1", [businessId])).rows[0]?.previous_software as string | null,
    // Imported lines still open: an earlier import that didn't finish recording, or ones left to sort.
    waiting: (await db.query(
      `SELECT count(*)::int AS n FROM bank_transactions t JOIN connections c ON t.source = 'history:' || c.id::text
        WHERE t.business_id = $1 AND c.business_id = $1 AND c.adapter_key = ANY($2) AND t.voided_at IS NULL
          AND t.matched_payout_id IS NULL AND t.matched_expense_id IS NULL AND t.matched_payment_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM review_dismissals d WHERE d.business_id = $1 AND d.kind = 'bank_line' AND d.record_id = t.id AND d.undone_at IS NULL)`,
      [businessId, adapters.map((a) => a.key)],
    )).rows[0].n as number,
  }));
  const programs = historyPrograms(adapters);
  const mine = programs.find((p) => p.key === previous);
  const fileTypes = [...new Set(adapters.flatMap((a) => a.history!.fileTypes))];
  return (
    <>
      <BackLink href={`/b/${businessId}/import`}>Import</BackLink>
      <PageHeader
        title="Bring in your history"
        description="Move past years over from a personal finance or bookkeeping program, with the categories you already gave each transaction. Bringing in the same file twice never adds anything twice."
      />
      {previous === NONE && (
        <p className="notice">You told two pans you're starting fresh, so this isn't in your setup steps. You can still use it, or change the answer in <Link href={`/b/${businessId}/settings/sources`}>Settings, Money sources</Link>.</p>
      )}
      <section className="card">
        <h2>Get the files out</h2>
        <ul className="source-steps">
          {(mine ? [mine] : programs).map((p) => (
            <li className="source-step" key={p.key}>
              <FileUp size={20} aria-hidden />
              <div className="grow"><strong>{p.label}</strong><p className="hint">{p.howToExport}</p></div>
            </li>
          ))}
          {(!mine || previous === OTHER) && (
            <li className="source-step">
              <Building2 size={20} aria-hidden />
              <div className="grow">
                <strong>Another program, or your bank</strong>
                <p className="hint">Most programs can export QIF. Banks and card issuers offer OFX or QFX downloads, which have no categories, so those lines wait in the inbox to be sorted. A spreadsheet comes in through <Link href={`/b/${businessId}/import`}>Import a file</Link> as CSV.</p>
              </div>
            </li>
          )}
        </ul>
        {mine && <p className="hint">Files from other programs work too: QIF, OFX and QFX.</p>}
      </section>
      <HistoryImport
        businessId={businessId}
        currency={options.currency}
        accounts={options.accounts}
        categories={options.categories}
        fileTypes={fileTypes}
        waiting={waiting}
      />
    </>
  );
}
