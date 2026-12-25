import { IntentLink as Link } from "@/components/IntentLink";
import { redirect } from "next/navigation";
import { GO_TARGETS } from "@/core/go";
import { can, ROLE_LABELS } from "@/core/roles";
import { auth } from "@/lib/auth";
import { homeFor, myBusinesses } from "@/lib/session";
import { BrandMark, LinkList } from "@/components/ui";

// With one business, go straight in. With several (an accountant with
// clients, or an owner of more than one), pick which.
export default async function Home({ searchParams }: { searchParams: Promise<{ go?: string }> }) {
  // From an installed-app shortcut (/go/payment and so on): each business links straight to that screen.
  const go = GO_TARGETS[(await searchParams).go ?? ""];
  const session = await auth();
  if (!session?.user?.id) redirect("/signin");
  const businesses = await myBusinesses(session.user.id);
  if (businesses.length === 0) redirect("/onboarding");
  if (businesses.length === 1) redirect(homeFor(businesses[0]!));
  return (
    <main className="signin picker">
      <div className="brand standalone"><BrandMark />two pans</div>
      <h1>Your businesses</h1>
      <section className="card">
        <LinkList items={businesses.map((b) => ({ href: go && can(b.role, go.ability) ? `/b/${b.businessId}${go.path}` : homeFor(b), title: b.name, description: ROLE_LABELS[b.role] }))} />
      </section>
      <p className="hint"><Link href="/onboarding">Set up another business</Link></p>
    </main>
  );
}
