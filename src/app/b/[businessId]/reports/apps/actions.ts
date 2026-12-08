"use server";
import { revalidatePath } from "next/cache";
import { can } from "@/core/roles";
import { moveProduct, renameApp, setVendorApp } from "@/core/reports/apps";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f-]{36}$/;

export async function rename(businessId: string, appId: string, form: FormData): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "editCategories") || !UUID.test(appId)) return;
  await ledger.tx(m.actor, (db) => renameApp(db, businessId, appId, String(form.get("name") ?? "")));
  revalidatePath(`/b/${businessId}/reports/apps`);
}

export async function move(businessId: string, source: string, productKey: string, form: FormData): Promise<void> {
  const m = await requireMembership(businessId);
  const to = String(form.get("app") ?? "");
  if (!can(m.role, "editCategories") || !UUID.test(to)) return;
  await ledger.tx(m.actor, (db) => moveProduct(db, businessId, { source, productKey }, to));
  revalidatePath(`/b/${businessId}/reports/apps`);
}

/** Stops tying a vendor's new expenses to an app. Expenses already tied stay. */
export async function letGoOfVendor(businessId: string, vendorPartyId: string): Promise<void> {
  const m = await requireMembership(businessId);
  if (!can(m.role, "editCategories") || !UUID.test(vendorPartyId)) return;
  await ledger.tx(m.actor, (db) => setVendorApp(db, businessId, vendorPartyId, null));
  revalidatePath(`/b/${businessId}/reports/apps`);
}
