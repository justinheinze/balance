"use server";
import { redirect } from "next/navigation";
import { OnboardingInput, percentToBps, resolveTaxAnswers, TAX_QUESTIONS } from "@/core/onboarding";
import { pool } from "@/lib/db";
import { requireUserId } from "@/lib/session";

export interface OnboardingState {
  error?: string;
}

export async function createBusiness(_prev: OnboardingState, form: FormData): Promise<OnboardingState> {
  const userId = await requireUserId();
  const parsed = OnboardingInput.safeParse({
    name: form.get("name"),
    timeZone: form.get("timeZone"),
    answers: Object.fromEntries(TAX_QUESTIONS.map((q) => [q.key, form.get(`answer.${q.key}`)])),
    salesTaxRatePercent: form.get("salesTaxRatePercent") || undefined,
    profile: Object.fromEntries(
      ["sells_retail", "collects_sales_tax", "sells_gift_cards", "sells_packages", "accepts_hsa_fsa", "practitioner_arrangement"].map(
        (k) => [k, form.get(`profile.${k}`)],
      ),
    ),
  });
  if (!parsed.success) return { error: "Please answer every question. " + parsed.error.issues[0]?.message };
  const input = parsed.data;
  const { values, askPreparer } = resolveTaxAnswers(input.answers);
  const p = input.profile;

  const db = await pool.connect();
  let businessId: string;
  try {
    await db.query("BEGIN");
    await db.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const { rows } = await db.query("SELECT app.create_business($1, $2::entity_type, $3) AS id", [
      input.name, values.entity_type, input.timeZone,
    ]);
    businessId = rows[0].id;
    // create_business selected the new business for this transaction.
    await db.query(
      `UPDATE business_tax_settings SET
         accounting_basis = $2, tips_in_gross_receipts = $3, revenue_presentation = $4,
         sales_tax_in_gross_receipts = $5, apply_business_use_pct = $6, sales_tax_prefill_rate_bps = $7,
         ask_preparer = $8, updated_by = $9, updated_at = now()
       WHERE business_id = $1`,
      [
        businessId, values.accounting_basis, values.tips_in_gross_receipts === "true", values.revenue_presentation,
        values.sales_tax_in_gross_receipts === "true", values.apply_business_use_pct === "true",
        p.collects_sales_tax === false ? null : percentToBps(input.salesTaxRatePercent),
        [...askPreparer, ...(p.collects_sales_tax !== false ? ["sales_tax_taxable_items"] : []), "category_tax_lines"],
        userId,
      ],
    );
    await db.query(
      `UPDATE business_profiles SET sells_retail = $2, collects_sales_tax = $3, sells_gift_cards = $4, sells_packages = $5,
         accepts_hsa_fsa = $6, practitioner_arrangement = $7, onboarding_completed_at = now(), updated_by = $8
       WHERE business_id = $1`,
      [
        businessId, p.sells_retail, p.collects_sales_tax, p.sells_gift_cards, p.sells_packages, p.accepts_hsa_fsa,
        p.practitioner_arrangement === "unsure" ? null : p.practitioner_arrangement, userId,
      ],
    );
    await db.query("COMMIT");
  } catch (e) {
    await db.query("ROLLBACK");
    return { error: e instanceof Error ? e.message : "Could not create the business" };
  } finally {
    db.release();
  }
  redirect(`/b/${businessId}/settings/tax?welcome=1`);
}
