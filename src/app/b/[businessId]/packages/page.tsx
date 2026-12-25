import { IntentLink as Link } from "@/components/IntentLink";
import { DateTime } from "luxon";
import { notFound } from "next/navigation";
import { Check } from "lucide-react";
import { openPackages } from "@/core/liabilities";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { recordSessionUse } from "./actions";

// The front desk's list of packages and memberships with sessions left.
// "Use a session" marks one used today; a package's own page takes other dates.
export default async function Packages({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ client?: string; error?: string; saved?: string }>;
}) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "useSessions")) notFound();
  const q = await searchParams;
  const clientId = q.client && /^[0-9a-f-]{36}$/.test(q.client) ? q.client : undefined;
  const { items, clients } = await keptRead(m, "/packages#1", [await params, await searchParams], async (db) => {
    const all = await openPackages(db, businessId);
    const clients = [...new Map(all.filter((p) => p.clientId).map((p) => [p.clientId!, p.client ?? "Client"])).entries()]
      .sort((a, b) => a[1].localeCompare(b[1]));
    return { items: clientId ? all.filter((p) => p.clientId === clientId) : all, clients };
  });
  const use = recordSessionUse.bind(null, businessId);

  return (
    <>
      <PageHeader
        title="Packages"
        description="Packages and memberships with sessions left. Mark a session when the client comes in."
        actions={can(m.role, "recordPayment") ? <Link className="button" href={`/b/${businessId}/payments/new`}>Sell a package</Link> : undefined}
      />
      {q.saved && <p className="notice ok" role="status">{q.saved}</p>}
      {q.error && <p className="error" role="alert">{q.error}</p>}
      {clients.length > 1 && (
        <form className="filter-row no-print" method="get">
          <label htmlFor="client">Client</label>
          <select id="client" name="client" defaultValue={clientId ?? ""}>
            <option value="">Everyone</option>
            {clients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <button type="submit">Show</button>
        </form>
      )}
      <section className="card">
        <h2>Sessions left</h2>
        {items.length === 0 ? (
          <p className="empty">No packages with sessions left.</p>
        ) : (
          <ul className="package-list">
            {items.map((p) => {
              const left = p.sessionsTotal - p.sessionsUsed;
              return (
                <li key={p.id}>
                  <div className="what">
                    <Link href={`/b/${businessId}/packages/${p.id}`}>{p.client ?? "No client"}</Link>
                    <span className="hint block">
                      {p.name}{p.kind === "membership" ? " (membership)" : ""}, sold {DateTime.fromISO(p.soldOn).toFormat("LLL d, yyyy")}
                    </span>
                  </div>
                  <span className={left === 1 ? "badge warn" : "badge"}>{left} of {p.sessionsTotal} left</span>
                  <form action={use}>
                    <input type="hidden" name="packageId" value={p.id} />
                    <input type="hidden" name="returnTo" value="list" />
                    <button type="submit" className="small"><Check size={16} aria-hidden />Use a session</button>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
