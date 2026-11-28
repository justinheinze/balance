import { redirect } from "next/navigation";
import { can } from "@/core/roles";
import { GO_TARGETS } from "@/core/go";
import { auth } from "@/lib/auth";
import { myBusinesses } from "@/lib/session";

// The installed app's shortcuts ("Record a payment", "Add an expense",
// "Inbox") open /go/<action>, which doesn't know the business yet. One
// business that allows it: straight there. Several: the business picker,
// which then links each business to the same place.
export async function GET(_req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  const target = GO_TARGETS[action];
  if (!target) redirect("/");
  const session = await auth();
  if (!session?.user?.id) redirect(`/signin?next=${encodeURIComponent(`/go/${action}`)}`);
  const allowed = (await myBusinesses(session.user.id)).filter((b) => can(b.role, target.ability));
  if (allowed.length === 1) redirect(`/b/${allowed[0]!.businessId}${target.path}`);
  redirect(allowed.length ? `/?go=${action}` : "/");
}
