import { FileUp } from "lucide-react";
import { notFound } from "next/navigation";
import { listAdapters } from "@/adapters/registry";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { StoreMonthImport } from "./StoreMonthImport";
import { sourceDocsUrl } from "@/core/docs";

export default async function StoreReports({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "importCsv")) notFound();
  const stores = listAdapters().filter((a) => a.storeReports && a.parseFiles);
  if (stores.length === 0) notFound();
  const { currency, commissionBps, picked, waiting, feeds } = await keptRead(m, "/import/store-reports#1", [await params], async (db) => {
    const p = (await db.query(
      `SELECT b.currency, p.store_commission_bps, array_append(coalesce(p.app_store_keys, '{}'), p.reseller_key) || coalesce(p.marketplace_keys, '{}') AS app_store_keys FROM businesses b
         LEFT JOIN business_profiles p ON p.business_id = b.id WHERE b.id = $1`, [businessId],
    )).rows[0];
    const last = (await db.query(
      "SELECT (settings->>'commissionBps')::int AS bps FROM connections WHERE business_id = $1 AND adapter_key = ANY($2) AND settings ? 'commissionBps' ORDER BY updated_at DESC NULLS LAST LIMIT 1",
      [businessId, stores.map((s) => s.key)],
    )).rows[0];
    // Months the automatic feed downloaded that wait for the payments file.
    const waiting = (await db.query(
      `SELECT r.id, r.source, r.payload->>'label' AS label, r.payload->>'waitingFor' AS waiting_for
         FROM raw_events r
        WHERE r.business_id = $1 AND r.source = ANY($2) AND r.payload ? 'waitingFor'
          AND NOT EXISTS (SELECT 1 FROM raw_events d WHERE d.business_id = r.business_id AND d.source = r.source AND d.external_id = r.payload->>'resolvedBy')
        ORDER BY r.payload->>'periodEnd'`,
      [businessId, stores.map((s) => s.key)],
    )).rows.map((r) => ({ id: r.id as string, adapterKey: r.source as string, label: r.label as string, waitingFor: r.waiting_for as string }));
    const feeds = (await db.query(
      "SELECT 1 FROM connections WHERE business_id = $1 AND adapter_key = ANY($2) AND status = 'active' AND credentials_ref IS NOT NULL LIMIT 1",
      [businessId, stores.map((s) => s.key)],
    )).rowCount! > 0;
    return {
      currency: p.currency as string, commissionBps: (last?.bps ?? p.store_commission_bps ?? null) as number | null,
      picked: (p.app_store_keys ?? []) as string[], waiting, feeds,
    };
  });
  // The stores and reseller chosen in onboarding first.
  const ordered = [...stores].sort((a, b) => Number(picked.includes(b.key)) - Number(picked.includes(a.key)));
  return (
    <>
      <BackLink href={`/b/${businessId}/import`}>Import</BackLink>
      <PageHeader
        title="Store, reseller and marketplace reports"
        description="An app store, reseller or marketplace pays out after its fees and the tax it collected. Bring in its reports and two pans records the sales, the fees, the tax it paid and the payouts, so it matches your bank. Bringing in the same report twice never adds anything twice."
      />
      {feeds && (
        <p className="notice ok" role="status">
          Your store is connected, so each month downloads by itself. Bring a month in here when it&apos;s waiting for its payments file,
          or to record a month with its real deposit date.
        </p>
      )}
      <section className="card">
        <h2>Get the files out</h2>
        <ul className="source-steps">
          {ordered.map((a) => (
            <li className="source-step" key={a.key}>
              <FileUp size={20} aria-hidden />
              <div className="grow">
                <span className="source-title">
                  <strong>{a.displayName}</strong>
                  <a className="source-docs" href={sourceDocsUrl({ docsPage: a.docsPage })} target="_blank" rel="noopener noreferrer">Step by step</a>
                </span>
                <p className="hint">{a.storeReports!.howToDownload}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <StoreMonthImport
        businessId={businessId}
        currency={currency}
        stores={ordered.map((a) => ({ key: a.key, label: a.displayName, asks: [...(a.storeReports!.asks ?? ["commission", "depositDate"])], reseller: a.storeReports!.kind === "reseller" || a.storeReports!.kind === "marketplace" }))}
        commissionBps={commissionBps}
        waiting={waiting}
        fileTypes={[...new Set(ordered.flatMap((a) => a.storeReports!.fileTypes))]}
      />
    </>
  );
}
