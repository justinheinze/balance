import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { myBusinesses } from "@/lib/session";

export default async function Home() {
  const session = await auth();
  if (!session?.user?.id) redirect("/signin");
  const businesses = await myBusinesses(session.user.id);
  if (businesses.length === 0) redirect("/onboarding");
  redirect(`/b/${businesses[0]!.businessId}`);
}
