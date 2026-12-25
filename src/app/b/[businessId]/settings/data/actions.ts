"use server";
import { redirect } from "next/navigation";
import { LeavingError, deleteBusiness } from "@/lib/leaving";
import { requireMembership } from "@/lib/session";

/** Deletes this business and everything in it, once its name is typed back. Asked by the role the person holds, so a read-only business can still be deleted. */
export async function deleteThisBusiness(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  if (m.realRole !== "owner") return;
  try {
    await deleteBusiness(m, String(form.get("name") ?? ""));
  } catch (e) {
    if (!(e instanceof LeavingError)) throw e;
    redirect(`/b/${businessId}/settings/data?problem=${/subscription/.test(e.message) ? "billing" : "name"}#delete`);
  }
  redirect("/account?gone=1");
}
