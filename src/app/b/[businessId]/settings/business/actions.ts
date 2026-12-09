"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { BUSINESS_TYPES, isBusinessType, isSellingType, parseMarketplaceSells } from "@/core/business-types";
import { parseWorkLocations, worksFromHome } from "@/core/home-mileage";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const yesNo = z.enum(["yes", "no", "unsure"]).transform((v) => (v === "unsure" ? null : v === "yes"));

const AboutInput = z.object({
  businessType: z.enum(BUSINESS_TYPES),
  team: z.enum(["owner_only", "employees", "contractors", "room_renters", "mixed", "unsure"]).transform((v) => (v === "unsure" ? null : v)),
  sellsPackages: yesNo,
  sellsGiftCards: yesNo,
  sellsRetail: yesNo,
  sendsInvoices: yesNo,
  sellsPersonalItems: yesNo,
});

const page = (b: string, q = "") => `/b/${b}/settings/business${q ? `?${q}` : ""}`;

/**
 * Saves what the business does. The menu, the Reports list and the words on
 * each screen follow these answers. Nothing recorded is changed or removed:
 * a new type only adds its starting categories, and a page taken off the menu
 * keeps its records.
 */
export async function saveAboutBusiness(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "editTaxSettings")) return;
  const parsed = AboutInput.safeParse({
    businessType: form.get("businessType"),
    team: form.get("team") ?? "unsure",
    sellsPackages: form.get("sellsPackages") ?? "unsure",
    sellsGiftCards: form.get("sellsGiftCards") ?? "unsure",
    sellsRetail: form.get("sellsRetail") ?? "unsure",
    sendsInvoices: form.get("sendsInvoices") ?? "unsure",
    sellsPersonalItems: form.get("sellsPersonalItems") ?? "unsure",
  });
  if (!parsed.success) redirect(page(businessId, "error=" + encodeURIComponent("Please pick an answer for each question.")));
  const a = parsed.data;
  const workLocations = parseWorkLocations(form.getAll("workLocations"));
  const alsoDoes = [...new Set(form.getAll("alsoDoes"))].filter((t) => isBusinessType(t) && t !== a.businessType);
  const noFrontDesk = isSellingType(a.businessType) && alsoDoes.every(isSellingType);
  // A business with no front desk has nobody renting space from it.
  const team = noFrontDesk && a.team === "room_renters" ? "contractors" : a.team;
  const marketplace = a.businessType === "marketplace" || alsoDoes.includes("marketplace");
  const sells = marketplace ? parseMarketplaceSells(form.getAll("marketplaceSells")) : null;
  // A marketplace seller isn't asked about retail: its items are what it sells.
  const sellsRetail = a.businessType === "marketplace" ? (sells === null ? null : sells.some((s) => s !== "royalties")) : a.sellsRetail;
  await ledger.tx(m.actor, async (db) => {
    await db.query(
      `UPDATE business_profiles SET business_type = $2::business_type, practitioner_arrangement = $3, sells_packages = $4,
         sells_gift_cards = $5, sells_retail = $6, work_locations = $7, updated_by = $8, also_does = $9::business_type[], sends_invoices = $10,
         marketplace_sells = $11, sells_personal_items = $12 WHERE business_id = $1`,
      [businessId, a.businessType, team, a.sellsPackages, a.sellsGiftCards, sellsRetail, workLocations, m.actor.userId, alsoDoes, a.sendsInvoices,
        sells, marketplace ? a.sellsPersonalItems : null],
    );
    // A new type or kind of work brings its own starting categories; the ones already there stay.
    await db.query("SELECT app.seed_default_categories($1)", [businessId]);
    if (worksFromHome(workLocations)) await db.query("SELECT app.seed_home_categories($1)", [businessId]);
  });
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(page(businessId, "saved=1"));
}
