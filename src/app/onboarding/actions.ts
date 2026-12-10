"use server";
import { userChanged } from "@/lib/kept";
import { redirect } from "next/navigation";
import { amountToMinor, ASK, percentToBps, OnboardingInput, resolveTaxAnswers, TAX_QUESTIONS } from "@/core/onboarding";
import { pool } from "@/lib/db";
import { requireUserId } from "@/lib/session";
import { AI_FEATURE_KEYS } from "@/core/assist";
import { parseSourcesForm } from "@/lib/sources";
import { toProfileColumns } from "@/core/sources";
import { parseWorkLocations, worksFromHome } from "@/core/home-mileage";
import { parseRatePercent } from "@/core/sales-tax";
import { seedDemoBusiness } from "@/core/demo";
import { isBusinessType, isSellingType, parseMarketplaceSells, type BusinessType } from "@/core/business-types";
import { demoModeOn, storeSampleReceipt } from "@/lib/demo";

export interface OnboardingState {
  error?: string;
  /** The form field the error is about, so the step-by-step form can open its step. */
  field?: string;
}

/** A Zod issue path as the form field name it came from. */
function fieldName(path: PropertyKey[]): string | undefined {
  const [head, key] = path.map(String);
  if (head === "answers" && key) return `answer.${key}`;
  if (head === "profile" && key) return `profile.${key}`;
  return head;
}

/**
 * Answers a business with no front desk (apps, marketplace selling) is never
 * asked: it sells no gift cards, packages or HSA-eligible services, and when
 * it sells only through stores, resellers and marketplaces they collect the
 * sales tax. A marketplace seller isn't asked about retail either: its items
 * are what it sells. Skipped screens send nothing, so these fill in.
 */
function skippedAnswer(form: FormData, key: string): string | null {
  if (key === "sells_retail" && form.get("businessType") === "marketplace") {
    const sells = parseMarketplaceSells(form.getAll("marketplaceSells"));
    return sells === null ? "unsure" : sells.some((s) => s !== "royalties") ? "yes" : "no";
  }
  if (!noFrontDesk(form)) return null;
  if (["sells_gift_cards", "sells_packages", "accepts_hsa_fsa"].includes(key)) return "no";
  if (key === "collects_sales_tax") return "no";
  return null;
}

/** Sells only through stores, marketplaces and its own site: no appointment work. */
function noFrontDesk(form: FormData): boolean {
  return isSellingType(form.get("businessType")) && otherWork(form).every(isSellingType);
}

/** The other kinds of work the business also does, besides its main type. */
function otherWork(form: FormData): BusinessType[] {
  const main = form.get("businessType");
  return [...new Set(form.getAll("alsoDoes"))].filter((t): t is BusinessType => isBusinessType(t) && t !== main);
}

export async function createBusiness(_prev: OnboardingState, form: FormData): Promise<OnboardingState> {
  const userId = await requireUserId();
  const noDesk = noFrontDesk(form);
  const parsed = OnboardingInput.safeParse({
    name: form.get("name"),
    timeZone: form.get("timeZone"),
    businessType: form.get("businessType"),
    // A question the form left out (it doesn't apply, e.g. no sales tax) stays with the preparer.
    // A business with no front desk has no tips, so whether they count as income isn't a question for it.
    answers: Object.fromEntries(TAX_QUESTIONS.map((q) => [q.key, form.get(`answer.${q.key}`) ?? (noDesk && q.key === "tips_in_gross_receipts" ? "false" : ASK)])),
    salesTaxRatePercent: form.get("salesTaxRatePercent") || undefined,
    receiptThreshold: form.get("receiptThreshold") || undefined,
    salesTaxFiling: form.get("salesTaxFiling") || undefined,
    taxableDefault: form.get("taxableDefault") || undefined,
    giftCardTracking: form.get("giftCardTracking") || undefined,
    setAsidePercent: form.get("setAsidePercent") || undefined,
    estimatePeriods: form.get("estimatePeriods") || undefined,
    profile: Object.fromEntries(
      ["sells_retail", "collects_sales_tax", "sells_gift_cards", "sells_packages", "accepts_hsa_fsa", "sends_invoices", "practitioner_arrangement", "sells_personal_items"].map(
        (k) => [k, form.get(`profile.${k}`) ?? skippedAnswer(form, k) ?? (k === "sends_invoices" || k === "sells_personal_items" ? undefined : null)],
      ),
    ),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: "Please check this answer: " + issue?.message, field: issue && fieldName(issue.path) };
  }
  const sources = parseSourcesForm(form);
  if (!sources.success) return { error: "Please check how money comes in. " + sources.error.issues[0]?.message, field: "sources." };
  const s = toProfileColumns(sources.data);
  const workLocations = parseWorkLocations(form.getAll("workLocations"));
  const input = parsed.data;
  const { values, askPreparer } = resolveTaxAnswers(input.answers);
  const p = input.profile;
  const collectsTax = p.collects_sales_tax !== false;
  const sellsOnMarketplaces = input.businessType === "marketplace" || otherWork(form).includes("marketplace");

  // Sample data only while demo mode is on and the owner left the box ticked.
  const demo = demoModeOn() && form.get("demo") === "on";
  const db = await pool.connect();
  let businessId: string;
  try {
    await db.query("BEGIN");
    await db.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const { rows } = await db.query("SELECT app.create_business($1, $2::entity_type, $3, $4::business_type) AS id", [
      input.name, values.entity_type, input.timeZone, input.businessType,
    ]);
    businessId = rows[0].id;
    // create_business selected the new business for this transaction.
    await db.query(
      `UPDATE business_tax_settings SET
         accounting_basis = $2, tips_in_gross_receipts = $3, revenue_presentation = $4,
         sales_tax_in_gross_receipts = $5, apply_business_use_pct = $6,
         sales_tax_filing_frequency = $7::sales_tax_filing, sales_tax_taxable_default = $11::sales_tax_taxable_default,
         gift_card_tracking = $12::gift_card_tracking,
         estimate_set_aside_bps = $13, estimate_periods = $14::estimate_periods,
         ask_preparer = $8, updated_by = $9, missing_receipt_threshold_minor = $10, updated_at = now()
       WHERE business_id = $1`,
      [
        businessId, values.accounting_basis, values.tips_in_gross_receipts === "true", values.revenue_presentation,
        values.sales_tax_in_gross_receipts === "true", values.apply_business_use_pct === "true",
        collectsTax && input.salesTaxFiling !== ASK ? input.salesTaxFiling : null,
        [
          ...askPreparer, ...(collectsTax ? ["sales_tax_taxable_items"] : []), "category_tax_lines",
          ...(input.receiptThreshold ? [] : ["receipt_threshold"]),
          ...(collectsTax && input.salesTaxFiling === ASK ? ["sales_tax_filing_frequency"] : []),
          ...(input.setAsidePercent ? [] : ["estimate_set_aside"]),
          ...(input.estimatePeriods === ASK ? ["estimate_periods"] : []),
        ],
        userId, amountToMinor(input.receiptThreshold), collectsTax ? input.taxableDefault : null,
        p.sells_gift_cards === false ? "total" : input.giftCardTracking,
        percentToBps(input.setAsidePercent), input.estimatePeriods === ASK ? "quarters" : input.estimatePeriods,
      ],
    );
    // The rate typed here becomes the business's first named rate.
    if (collectsTax && input.salesTaxRatePercent) {
      await db.query("INSERT INTO sales_tax_rates (business_id, name, rate_milli_pct) VALUES ($1, 'Sales tax', $2)", [businessId, parseRatePercent(input.salesTaxRatePercent)]);
    }
    await db.query(
      `UPDATE business_profiles SET sells_retail = $2, collects_sales_tax = $3, sells_gift_cards = $4, sells_packages = $5,
         accepts_hsa_fsa = $6, practitioner_arrangement = $7, onboarding_completed_at = now(), updated_by = $8,
         payment_channels = $9, card_processor_key = $10, booking_platform_key = $11, booking_platform_name = $12,
         bank_feed_mode = $13::bank_feed_mode,
         ai_receipts = $14, ai_categories = $15, ai_import_mapping = $16, ai_questions = $17, work_locations = $18,
         previous_software = $19, app_store_keys = $20, reseller_key = $21, reseller_name = $22, store_commission_bps = $23,
         also_does = $24::business_type[], sends_invoices = $25,
         marketplace_keys = $26, marketplace_sells = $27, sells_personal_items = $28
       WHERE business_id = $1`,
      [
        businessId, p.sells_retail, p.collects_sales_tax, p.sells_gift_cards, p.sells_packages, p.accepts_hsa_fsa,
        p.practitioner_arrangement === "unsure" ? null : p.practitioner_arrangement, userId,
        s.payment_channels, s.card_processor_key, s.booking_platform_key, s.booking_platform_name, s.bank_feed_mode,
        ...AI_FEATURE_KEYS.map((f) => form.get(`ai.${f}`) === "on"), workLocations, s.previous_software,
        s.app_store_keys, s.reseller_key, s.reseller_name, s.store_commission_bps, otherWork(form), p.sends_invoices,
        s.marketplace_keys, sellsOnMarketplaces ? parseMarketplaceSells(form.getAll("marketplaceSells")) : null,
        sellsOnMarketplaces ? p.sells_personal_items : null,
      ],
    );
    // Categories for the other kinds of work, beside the main type's (seeded when the business was made).
    if (otherWork(form).length) await db.query("SELECT app.seed_default_categories($1)", [businessId]);
    // Working from home adds the whole-home cost categories, kept off the P&L.
    if (worksFromHome(workLocations)) await db.query("SELECT app.seed_home_categories($1)", [businessId]);
    if (demo) {
      // Marked and filled in the same transaction that created it, so a
      // failure leaves no half-filled business behind.
      await db.query("SELECT app.mark_demo_business($1)", [businessId]);
      await seedDemoBusiness(db, { userId, businessId }, { storeReceipt: storeSampleReceipt });
    }
    await db.query("COMMIT");
  } catch (e) {
    await db.query("ROLLBACK");
    return { error: e instanceof Error ? e.message : "Could not create the business" };
  } finally {
    db.release();
  }
  // The launch screen's kept list of this person's businesses is out of date now.
  userChanged(userId);
  redirect(demo ? `/b/${businessId}?sample=1` : `/b/${businessId}/settings/sources?welcome=1`);
}
