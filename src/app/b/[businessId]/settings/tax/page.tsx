import { notFound } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ASK, preparerQuestions, TAX_QUESTIONS } from "@/core/onboarding";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { PageHeader } from "@/components/ui";

async function load(actor: { userId: string; businessId: string }) {
  return ledger.tx(actor, async (db) => {
    const t = (await db.query(
      `SELECT t.*, b.entity_type, b.name FROM business_tax_settings t JOIN businesses b ON b.id = t.business_id WHERE t.business_id = $1`,
      [actor.businessId],
    )).rows[0];
    const p = (await db.query("SELECT * FROM business_profiles WHERE business_id = $1", [actor.businessId])).rows[0];
    return { t, p };
  });
}

export default async function TaxSettings({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ welcome?: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const { t, p } = await load(m.actor);
  const values: Record<string, string> = Object.fromEntries(TAX_QUESTIONS.map((q) => [q.key, String(q.key === "entity_type" ? t.entity_type : t[q.key])]));
  const questions = preparerQuestions({ askPreparer: t.ask_preparer, values, confirmed: t.confirmed_by_preparer, profile: p });
  const editable = can(m.role, "editTaxSettings");

  async function save(form: FormData) {
    "use server";
    const mm = await requireMembership(businessId);
    if (!can(mm.role, "editTaxSettings")) return;
    const answers = Object.fromEntries(TAX_QUESTIONS.map((q) => [q.key, String(form.get(q.key) ?? ASK)]));
    const ask = TAX_QUESTIONS.filter((q) => answers[q.key] === ASK).map((q) => q.key);
    const confirmed = Object.fromEntries(
      TAX_QUESTIONS.filter((q) => form.get(`confirmed.${q.key}`) === "on" && answers[q.key] !== ASK).map((q) => [q.key, new Date().toISOString().slice(0, 10)]),
    );
    const v = (k: string) => (answers[k] === ASK ? TAX_QUESTIONS.find((q) => q.key === k)!.safeDefault : answers[k]!);
    await ledger.tx(mm.actor, async (db) => {
      // Keep the open questions that aren't edited on this form (taxable items, tax lines).
      const prev: string[] = (await db.query("SELECT ask_preparer FROM business_tax_settings WHERE business_id = $1", [businessId])).rows[0].ask_preparer;
      const keep = prev.filter((k) => !TAX_QUESTIONS.some((q) => q.key === k));
      await db.query(
        `UPDATE business_tax_settings SET accounting_basis = $2, tips_in_gross_receipts = $3, revenue_presentation = $4,
           sales_tax_in_gross_receipts = $5, apply_business_use_pct = $6,
           ask_preparer = $7,
           confirmed_by_preparer = $8, updated_by = $9, updated_at = now()
         WHERE business_id = $1`,
        [businessId, v("accounting_basis"), v("tips_in_gross_receipts") === "true", v("revenue_presentation"),
          v("sales_tax_in_gross_receipts") === "true", v("apply_business_use_pct") === "true", [...keep, ...ask], confirmed, mm.actor.userId],
      );
      await db.query("UPDATE businesses SET entity_type = $2::entity_type WHERE id = $1", [businessId, v("entity_type")]);
    });
    revalidatePath(`/b/${businessId}`, "layout");
  }

  return (
    <>
      {(await searchParams).welcome && <p className="notice ok">You're set up. Below is everything to confirm with your tax preparer. You can print this page for them.</p>}
      <PageHeader title="Tax settings" />
      <section className="card">
        <h2>Questions for your tax preparer</h2>
        <ol>
          {questions.map((q) => (
            <li key={q.topic}>{q.question}{q.currentSetting && <span className="hint"> Current setting: {q.currentSetting}.</span>}</li>
          ))}
        </ol>
        <p className="hint">The app records and organizes numbers; it doesn't give tax advice. Your preparer decides these.</p>
      </section>

      <form action={save} className="no-print">
        <section className="card">
        <h2>Your answers</h2>
        {TAX_QUESTIONS.map((q) => {
          const current = t.ask_preparer.includes(q.key) ? ASK : values[q.key];
          return (
            <fieldset key={q.key} disabled={!editable}>
              <legend>{q.question}</legend>
              <p className="hint">{q.help}</p>
              <div className="options">
                {[...q.choices, { value: ASK, label: "Ask my preparer" }].map((c) => (
                  <label className="choice" key={c.value}>
                    <input type="radio" name={q.key} value={c.value} defaultChecked={current === c.value} /> {c.label}
                  </label>
                ))}
              </div>
              <label className="choice confirm">
                <input type="checkbox" name={`confirmed.${q.key}`} defaultChecked={Boolean(t.confirmed_by_preparer[q.key])} /> My preparer confirmed this
              </label>
            </fieldset>
          );
        })}
        </section>
        {editable ? <div className="submit-bar"><button className="primary" type="submit">Save tax settings</button></div> : <p className="hint">Only an owner can change these.</p>}
      </form>
    </>
  );
}
