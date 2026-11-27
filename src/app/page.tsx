import Link from "next/link";
import { redirect } from "next/navigation";
import { ROLE_LABELS } from "@/core/roles";
import { auth } from "@/lib/auth";
import { homeFor, myBusinesses } from "@/lib/session";
import { BrandMark, LinkList } from "@/components/ui";

// With one business, go straight in. With several (an accountant with
// clients, or an owner of more than one), pick which.
export default async function Home() {
  const session = await auth();
  if (!session?.user?.id) redirect("/signin");
  const businesses = await myBusinesses(session.user.id);
  if (businesses.length === 0) redirect("/onboarding");
  if (businesses.length === 1) redirect(homeFor(businesses[0]!));
  return (
    <main className="signin picker">
      <div className="brand standalone"><BrandMark />Balance</div>
      <h1>Your businesses</h1>
      <section className="card">
        <LinkList items={businesses.map((b) => ({ href: homeFor(b), title: b.name, description: ROLE_LABELS[b.role] }))} />
      </section>
      <p className="hint"><Link href="/onboarding">Set up another business</Link></p>
    </main>
  );
}
