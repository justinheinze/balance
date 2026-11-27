"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { addTrip, HomeFactsInput, saveHomeFacts, TripInput, voidTrip } from "@/core/home-mileage";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f-]{36}$/;
const page = (businessId: string, year: number) => `/b/${businessId}/home-and-mileage?year=${year}`;
const back = (path: string, key: "error" | "saved", value: string): never => redirect(`${path}&${key}=${encodeURIComponent(value)}`);
const yearOf = (form: FormData) => {
  const y = Number(form.get("taxYear") ?? form.get("year"));
  return Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : new Date().getFullYear();
};

/** Saves the home workspace facts for one tax year. Facts only: nothing is worked out from them. */
export async function saveFacts(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const year = yearOf(form);
  const path = page(businessId, year);
  if (!can(m.role, "recordExpense")) back(path, "error", "Only an owner or bookkeeper can change this.");
  const parsed = HomeFactsInput.safeParse({
    taxYear: year, workspaceSqFt: form.get("workspaceSqFt") ?? "", homeSqFt: form.get("homeSqFt") ?? "",
    monthsUsed: form.get("monthsUsed") ?? "", usedOnlyForBusiness: form.get("usedOnlyForBusiness") ?? "unsure", note: form.get("note") ?? "",
  });
  if (!parsed.success) back(path, "error", `Please check: ${parsed.error!.issues[0]?.message}.`);
  let failed = false;
  try {
    await ledger.tx(m.actor, async (db) => {
      await saveHomeFacts(db, businessId, m.actor.userId, parsed.data!);
      // Recording facts means the business works from home: make sure the home cost categories exist (owners only).
      if (m.role === "owner") await db.query("SELECT app.seed_home_categories($1)", [businessId]);
    });
  } catch {
    failed = true;
  }
  if (failed) back(path, "error", "That couldn't be saved. Try again.");
  revalidatePath(`/b/${businessId}`, "layout");
  back(path, "saved", `Home workspace for ${year} saved.`);
}

export async function logTrip(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const date = String(form.get("date") ?? "");
  const year = /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : yearOf(form);
  const path = page(businessId, year);
  if (!can(m.role, "recordExpense")) back(path, "error", "Only an owner or bookkeeper can log trips.");
  const parsed = TripInput.safeParse({ date, miles: form.get("miles") ?? "", purpose: form.get("purpose") ?? "" });
  if (!parsed.success) back(path, "error", `Please check: ${parsed.error!.issues[0]?.message}.`);
  let failed = false;
  try {
    await ledger.tx(m.actor, (db) => addTrip(db, businessId, m.actor.userId, parsed.data!));
  } catch {
    failed = true;
  }
  if (failed) back(path, "error", "That trip couldn't be saved. Try again.");
  back(path, "saved", `${parsed.data!.miles} miles logged.`);
}

export async function removeTrip(businessId: string, tripId: string, form: FormData) {
  const m = await requireMembership(businessId);
  const path = page(businessId, yearOf(form));
  if (!can(m.role, "recordExpense") || !UUID.test(tripId)) back(path, "error", "Only an owner or bookkeeper can change the log.");
  const ok = await ledger.tx(m.actor, (db) => voidTrip(db, businessId, tripId)).catch(() => false);
  back(path, ok ? "saved" : "error", ok ? "Trip removed from the log." : "That trip couldn't be removed.");
}
