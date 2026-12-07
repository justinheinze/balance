import { FileUp } from "lucide-react";
import { notFound } from "next/navigation";
import { listAdapters } from "@/adapters/registry";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { StoreMonthImport } from "./StoreMonthImport";

export default async function StoreReports({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) notFound();
  const stores = listAdapters().filter((a) => a.storeReports && a.parseFiles);
  if (stores.length === 0) notFound();
  const { currency, commissionBps, picked } = await ledger.tx(m.actor, async (db) => {
    const p = (await db.query(
      `SELECT b.currency, p.store_commission_bps, p.app_store_keys FROM businesses b
         LEFT JOIN business_profiles p ON p.business_id = b.id WHERE b.id = $1`, [businessId],
    )).rows[0];
    const last = (await db.query(
      "SELECT (settings->>'commissionBps')::int AS bps FROM connections WHERE business_id = $1 AND adapter_key = ANY($2) AND settings ? 'commissionBps' ORDER BY updated_at DESC NULLS LAST LIMIT 1",
      [businessId, stores.map((s) => s.key)],
    )).rows[0];
    return { currency: p.currency as string, commissionBps: (last?.bps ?? p.store_commission_bps ?? null) as number | null, picked: (p.app_store_keys ?? []) as string[] };
  });
  // The stores chosen in onboarding first.
  const ordered = [...stores].sort((a, b) => Number(picked.includes(b.key)) - Number(picked.includes(a.key)));
  return (
    <>
      <BackLink href={`/b/${businessId}/import`}>Import</BackLink>
      <PageHeader
        title="Store monthly reports"
        description="An app store pays once a month, after its commission and the tax it collected. Bring in each month's reports and balance records the sales, the commission, the store's tax and the deposit, so it matches your bank. Bringing in the same month twice never adds anything twice."
      />
      <section className="card">
        <h2>Get the files out</h2>
        <ul className="source-steps">
          {ordered.map((a) => (
            <li className="source-step" key={a.key}>
              <FileUp size={20} aria-hidden />
              <div className="grow"><strong>{a.displayName}</strong><p className="hint">{a.storeReports!.howToDownload}</p></div>
            </li>
          ))}
        </ul>
      </section>
      <StoreMonthImport
        businessId={businessId}
        currency={currency}
        stores={ordered.map((a) => ({ key: a.key, label: a.displayName }))}
        commissionBps={commissionBps}
        fileTypes={[...new Set(ordered.flatMap((a) => a.storeReports!.fileTypes))]}
      />
    </>
  );
}
