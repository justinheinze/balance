import { can, ROLE_LABELS } from "@/core/roles";
import { signOut } from "@/lib/auth";
import { homeFor, requireMembership } from "@/lib/session";
import { OfflineSync } from "@/components/offline/OfflineSync";
import { AppNav } from "./AppNav";
import { findEntries } from "./find-action";
import { loadMenu } from "./nav";
import { BillingNote, PausedForStaff } from "./_components/BillingNote";
import { SampleNote } from "./_components/SampleNote";

export default async function BusinessLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const r = m.role;
  const { actions, groups, utility, tabs, sample, currency } = await loadMenu(m, businessId);

  const sampleNote = sample && <SampleNote businessId={businessId} role={r} />;

  return (
    <div className="app">
      <AppNav
        base={`/b/${businessId}`}
        business={m.name}
        role={ROLE_LABELS[m.role]}
        actions={actions}
        groups={groups}
        utility={utility}
        tabs={tabs}
        find={findEntries.bind(null, businessId)}
        others={m.businesses.filter((b) => b.businessId !== businessId).map((b) => ({ href: homeFor(b), name: b.name }))}
        signOut={async () => { "use server"; await signOut({ redirectTo: "/signin" }); }}
      />
      <div className="app-main">
        <main>
          <OfflineSync business={{ businessId, userId: m.actor.userId, name: m.name, currency,
            canPayment: can(r, "recordPayment"), canExpense: can(r, "recordExpense") }} />
          <BillingNote businessId={businessId} realRole={m.realRole} billing={m.billing} />
          {sampleNote}
          {m.billing?.locked && m.realRole === "staff" ? <PausedForStaff business={m.name} /> : children}
        </main>
      </div>
    </div>
  );
}
