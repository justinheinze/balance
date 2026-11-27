"use server";
import { redirect } from "next/navigation";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { removeSampleFiles } from "@/lib/demo";
import { requireMembership } from "@/lib/session";

/** Deletes a sample business and everything in it, then opens onboarding again. Owners only. */
export async function startDemoOver(businessId: string): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageMembers")) redirect(`/b/${businessId}`);
  // The database refuses this for anything but a sample business.
  await ledger.tx(m.actor, (db) => db.query("SELECT app.purge_demo_business($1)", [businessId]));
  await removeSampleFiles(businessId);
  redirect("/onboarding");
}
