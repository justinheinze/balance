import { notFound } from "next/navigation";
import { revalidatePath } from "next/cache";
import { amountToMinor, ASK, ESTIMATE_PERIOD_CHOICES, GIFT_CARD_TRACKING, percentToBps, SALES_TAX_FILING, TAX_QUESTIONS, TAXABLE_DEFAULTS } from "@/core/onboarding";
import { addSalesTaxRate, formatRate, listSalesTaxRates, setSalesTaxRateArchived, updateSalesTaxRate } from "@/core/sales-tax";
import { redirect } from "next/navigation";
import { minorDigits } from "@/core/money";
import { DateTime } from "luxon";
import { addPreparerNote, loadPreparerQuestions, preparerNotes, setPreparerConfirmed, withdrawPreparerNote } from "@/core/preparer";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { PageHeader } from "@/components/ui";

async function load(actor: { userId: string; businessId: string }) {
  return ledger.tx(actor, async (db) => {
    const { questions, settings: t, profile: p } = await loadPreparerQuestions(db, actor.businessId);
    const rates = await listSalesTaxRates(db, actor.businessId, { includeArchived: true });
    const notes = await preparerNotes(db, actor.businessId, actor.userId);
    const tz = (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [actor.businessId])).rows[0].time_zone as string;
    t.time_zone = tz;
    return { t, p, rates, questions, notes };
  });
}

export default async function TaxSettings({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ welcome?: string; rateError?: string; rateSaved?: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const { t, p, rates, questions, notes } = await load(m.actor);
  const sp = await searchParams;
  const salesTax = p.collects_sales_tax !== false;
  const values: Record<string, string> = Object.fromEntries(TAX_QUESTIONS.map((q) => [q.key, String(q.key === "entity_type" ? t.entity_type : t[q.key])]));
  const threshold = t.missing_receipt_threshold_minor === null ? null : Number(t.missing_receipt_threshold_minor);
  const editable = can(m.role, "editTaxSettings");
  const canConfirm = m.role === "owner" || m.role === "accountant";

  async function confirm(form: FormData) {
    "use server";
    const mm = await requireMembership(businessId);
    if (mm.role !== "owner" && mm.role !== "accountant") return;
    await ledger.tx(mm.actor, (db) => setPreparerConfirmed(db, businessId, String(form.get("topic")), form.get("confirmed") === "1"));
    revalidatePath(`/b/${businessId}/settings/tax`);
  }
  async function addNote(form: FormData) {
    "use server";
    const mm = await requireMembership(businessId);
    if (mm.role !== "owner" && mm.role !== "accountant") return;
    await ledger.tx(mm.actor, (db) => addPreparerNote(db, businessId, mm.role as "owner" | "accountant", String(form.get("topic")), String(form.get("body") ?? "")));
    revalidatePath(`/b/${businessId}/settings/tax`);
  }
  async function withdrawNote(form: FormData) {
    "use server";
    const mm = await requireMembership(businessId);
    await ledger.tx(mm.actor, (db) => withdrawPreparerNote(db, String(form.get("id"))));
    revalidatePath(`/b/${businessId}/settings/tax`);
  }

  async function save(form: FormData) {
    "use server";
    const mm = await requireMembership(businessId);
    if (!can(mm.role, "editTaxSettings")) return;
    const answers = Object.fromEntries(TAX_QUESTIONS.map((q) => [q.key, String(form.get(q.key) ?? ASK)]));
    const ask = TAX_QUESTIONS.filter((q) => answers[q.key] === ASK).map((q) => q.key);
    const confirmedNow = (prev: Record<string, string>) => ({
      // Confirmations of other questions (made on the list above) are kept as they are.
      ...Object.fromEntries(Object.entries(prev).filter(([k]) => !TAX_QUESTIONS.some((q) => q.key === k))),
      ...Object.fromEntries(
        TAX_QUESTIONS.filter((q) => form.get(`confirmed.${q.key}`) === "on" && answers[q.key] !== ASK)
          .map((q) => [q.key, prev[q.key] ?? new Date().toISOString().slice(0, 10)]),
      ),
    });
    const rawThreshold = String(form.get("receiptThreshold") ?? "").trim().replace(/^\$/, "");
    const thresholdMinor = /^\d{1,7}(\.\d{1,2})?$/.test(rawThreshold) ? amountToMinor(rawThreshold) : null;
    const v = (k: string) => (answers[k] === ASK ? TAX_QUESTIONS.find((q) => q.key === k)!.safeDefault : answers[k]!);
    await ledger.tx(mm.actor, async (db) => {
      // Keep the open questions that aren't edited on this form (taxable items, tax lines).
      const before = (await db.query("SELECT ask_preparer, confirmed_by_preparer FROM business_tax_settings WHERE business_id = $1", [businessId])).rows[0];
      const prev: string[] = before.ask_preparer;
      const confirmed = confirmedNow(before.confirmed_by_preparer ?? {});
      const salesTaxShown = form.get("salesTaxShown") === "1";
      const keep = prev.filter((k) => !TAX_QUESTIONS.some((q) => q.key === k) && !["receipt_threshold", "estimate_set_aside", "estimate_periods"].includes(k)
        && !(salesTaxShown && k === "sales_tax_filing_frequency"));
      if (thresholdMinor === null) keep.push("receipt_threshold");
      const rawRate = String(form.get("setAsidePercent") ?? "").trim().replace(/%$/, "").trim();
      const rateBps = /^(100|\d{1,2}(\.\d{1,2})?)$/.test(rawRate) ? percentToBps(rawRate) : null;
      if (rateBps === null) keep.push("estimate_set_aside");
      const periods = String(form.get("estimatePeriods") ?? ASK);
      if (!ESTIMATE_PERIOD_CHOICES.some((c) => c.value === periods)) keep.push("estimate_periods");
      await db.query(
        "UPDATE business_tax_settings SET estimate_set_aside_bps = $2, estimate_periods = coalesce($3::estimate_periods, estimate_periods) WHERE business_id = $1",
        [businessId, rateBps, ESTIMATE_PERIOD_CHOICES.some((c) => c.value === periods) ? periods : null],
      );
      if (salesTaxShown) {
        const filing = String(form.get("salesTaxFiling") ?? ASK);
        const taxableDefault = String(form.get("taxableDefault") ?? "none");
        if (filing === ASK) keep.push("sales_tax_filing_frequency");
        await db.query(
          `UPDATE business_tax_settings SET sales_tax_filing_frequency = $2::sales_tax_filing,
             sales_tax_taxable_default = $3::sales_tax_taxable_default WHERE business_id = $1`,
          [businessId, SALES_TAX_FILING.some((c) => c.value === filing) ? filing : null,
            TAXABLE_DEFAULTS.some((c) => c.value === taxableDefault) ? taxableDefault : null],
        );
      }
      const tracking = String(form.get("giftCardTracking") ?? "");
      if (GIFT_CARD_TRACKING.some((c) => c.value === tracking))
        await db.query("UPDATE business_tax_settings SET gift_card_tracking = $2::gift_card_tracking WHERE business_id = $1", [businessId, tracking]);
      await db.query(
        `UPDATE business_tax_settings SET accounting_basis = $2, tips_in_gross_receipts = $3, revenue_presentation = $4,
           sales_tax_in_gross_receipts = $5, apply_business_use_pct = $6,
           ask_preparer = $7,
           confirmed_by_preparer = $8, updated_by = $9, missing_receipt_threshold_minor = $10, updated_at = now()
         WHERE business_id = $1`,
        [businessId, v("accounting_basis"), v("tips_in_gross_receipts") === "true", v("revenue_presentation"),
          v("sales_tax_in_gross_receipts") === "true", v("apply_business_use_pct") === "true", [...keep, ...ask], confirmed, mm.actor.userId,
          thresholdMinor],
      );
      await db.query("UPDATE businesses SET entity_type = $2::entity_type WHERE id = $1", [businessId, v("entity_type")]);
    });
    revalidatePath(`/b/${businessId}`, "layout");
  }

  async function rateAction(form: FormData) {
    "use server";
    const mm = await requireMembership(businessId);
    if (!can(mm.role, "editTaxSettings")) return;
    const op = String(form.get("op"));
    const id = String(form.get("id") ?? "");
    const v = { name: String(form.get("name") ?? ""), percent: String(form.get("percent") ?? "") };
    let error: string | null = null;
    try {
      await ledger.tx(mm.actor, async (db) => {
        if (op === "add") await addSalesTaxRate(db, businessId, v);
        else if (op === "update") await updateSalesTaxRate(db, businessId, id, v);
        else if (op === "retire" || op === "restore") await setSalesTaxRateArchived(db, businessId, id, op === "retire");
      });
    } catch (e) {
      error = e instanceof Error ? e.message : "Couldn't save the rate";
    }
    revalidatePath(`/b/${businessId}`, "layout");
    redirect(`/b/${businessId}/settings/tax?${error ? `rateError=${encodeURIComponent(error)}` : "rateSaved=1"}#sales-tax`);
  }

  const active = rates.filter((r) => !r.archived);
  const retired = rates.filter((r) => r.archived);
  const pctInput = (milli: number) => String(Number((milli / 1000).toFixed(3)));

  return (
    <>
      {sp.welcome && <p className="notice ok">You're set up. Below is everything to confirm with your tax preparer. You can print this page for them.</p>}
      <PageHeader title="Tax settings" />
      <section className="card">
        <h2>Questions for your tax preparer</h2>
        <ol className="preparer-questions">
          {questions.map((q) => {
            const done = t.confirmed_by_preparer?.[q.topic] as string | undefined;
            const qNotes = notes.get(q.topic) ?? [];
            return (
              <li key={q.topic}>
                <p>
                  {q.question}
                  {done && <span className="badge ok">Confirmed {DateTime.fromISO(done).toFormat("LLL d, yyyy")}</span>}
                  {q.currentSetting && <span className="hint block">Current setting: {q.currentSetting}.</span>}
                </p>
                {qNotes.length > 0 && (
                  <ul className="notes">
                    {qNotes.map((n) => (
                      <li key={n.id}>
                        <span className="hint">{n.authorRole === "accountant" ? "Accountant" : "Owner"}, {DateTime.fromJSDate(n.createdAt).setZone(t.time_zone ?? "UTC").toFormat("LLL d")}:</span> {n.body}
                        {n.mine && (
                          <form action={withdrawNote} className="inline no-print">
                            <input type="hidden" name="id" value={n.id} />
                            <button type="submit" className="link">Withdraw</button>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {canConfirm && (
                  <div className="question-actions no-print">
                    <form action={confirm} className="inline">
                      <input type="hidden" name="topic" value={q.topic} />
                      <input type="hidden" name="confirmed" value={done ? "0" : "1"} />
                      <button type="submit" className="small">{done ? "Mark not confirmed" : "Mark confirmed"}</button>
                    </form>
                    <details className="add-note">
                      <summary>Add a note</summary>
                      <form action={addNote}>
                        <input type="hidden" name="topic" value={q.topic} />
                        <label htmlFor={`note-${q.topic}`} className="visually-hidden">Note on: {q.question}</label>
                        <textarea id={`note-${q.topic}`} name="body" rows={3} maxLength={2000} required />
                        <button type="submit" className="small">Save note</button>
                      </form>
                    </details>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        <p className="hint">
          The app records and organizes numbers; it doesn&apos;t give tax advice. Your preparer decides these.
          {canConfirm && m.role === "accountant" && " As the accountant you can confirm questions and leave notes; only the owner changes the answers."}
        </p>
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
        {salesTax && (
          <>
            <input type="hidden" name="salesTaxShown" value="1" />
            <fieldset disabled={!editable} id="sales-tax-filing">
              <legend>How often do you file sales tax?</legend>
              <p className="hint">The sales tax report opens on your last filing period.</p>
              <div className="options">
                {[...SALES_TAX_FILING, { value: ASK, label: "Ask my preparer" }].map((c) => (
                  <label className="choice" key={c.value}>
                    <input type="radio" name="salesTaxFiling" value={c.value}
                      defaultChecked={(t.sales_tax_filing_frequency ?? ASK) === c.value} /> {c.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset disabled={!editable}>
              <legend>What&apos;s usually taxable?</legend>
              <p className="hint">Ticks &quot;Taxable&quot; on new payment lines. You can change it on any line.</p>
              <div className="options">
                {TAXABLE_DEFAULTS.map((c) => (
                  <label className="choice" key={c.value}>
                    <input type="radio" name="taxableDefault" value={c.value} defaultChecked={(t.sales_tax_taxable_default ?? "none") === c.value} /> {c.label}
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        )}
        {p.sells_gift_cards !== false && (
          <fieldset disabled={!editable}>
            <legend>How do you keep gift card balances?</legend>
            <p className="hint">By code, the payment form asks which card was sold or used, and the Gift cards page shows each card&apos;s balance.</p>
            <div className="options">
              {GIFT_CARD_TRACKING.map((c) => (
                <label className="choice" key={c.value}>
                  <input type="radio" name="giftCardTracking" value={c.value} defaultChecked={t.gift_card_tracking === c.value} /> {c.label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <fieldset disabled={!editable} id="estimates">
          <legend>Share of profit to set aside for taxes</legend>
          <p className="hint">The estimate worksheet multiplies year-to-date profit by this. It isn&apos;t a tax calculation. Leave blank to ask your preparer; until then the worksheet shows profit only.</p>
          <label htmlFor="setAsidePercent">Set-aside rate (%)</label>
          <input id="setAsidePercent" name="setAsidePercent" className="num short" inputMode="decimal" placeholder="25"
            defaultValue={t.estimate_set_aside_bps === null ? "" : String(Number((t.estimate_set_aside_bps / 100).toFixed(2)))} />
        </fieldset>
        <fieldset disabled={!editable}>
          <legend>Which periods do your estimated payments cover?</legend>
          <p className="hint">How the estimate worksheet splits the year.</p>
          <div className="options">
            {[...ESTIMATE_PERIOD_CHOICES, { value: ASK, label: "Ask my preparer" }].map((c) => (
              <label className="choice" key={c.value}>
                <input type="radio" name="estimatePeriods" value={c.value}
                  defaultChecked={(t.ask_preparer.includes("estimate_periods") ? ASK : t.estimate_periods) === c.value} /> {c.label}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset disabled={!editable}>
          <legend>Flag expenses without a receipt above</legend>
          <p className="hint">Leave blank to ask your preparer. Until it's set, every expense without a receipt shows on the Missing receipts report.</p>
          <input name="receiptThreshold" aria-label="Amount" className="num short" inputMode="decimal" placeholder="75.00"
            defaultValue={threshold === null ? "" : (threshold / 10 ** minorDigits(t.currency)).toFixed(minorDigits(t.currency))} />
        </fieldset>
        </section>
        {editable ? <div className="submit-bar"><button className="primary" type="submit">Save tax settings</button></div> : <p className="hint">Only an owner can change these.</p>}
      </form>

      {salesTax && (
        <section className="card no-print" id="sales-tax">
          <h2>Sales tax rates</h2>
          <p className="hint">
            Name each rate you collect, such as State or City and county. The payment form offers these and fills in the tax.
            Which rate applies to what is for you and your preparer to decide.
          </p>
          {sp.rateError && <p className="error" role="alert">{sp.rateError}</p>}
          {sp.rateSaved && <p className="notice ok" role="status">Saved.</p>}
          {active.length === 0 && <p className="empty">No rates yet.</p>}
          {active.map((r) => (
            <form action={rateAction} className="rate-row" key={r.id}>
              <input type="hidden" name="id" value={r.id} />
              <div>
                <label htmlFor={`rn-${r.id}`}>Name</label>
                <input id={`rn-${r.id}`} name="name" defaultValue={r.name} maxLength={60} required disabled={!editable} />
              </div>
              <div>
                <label htmlFor={`rp-${r.id}`}>Rate (%)</label>
                <input id={`rp-${r.id}`} name="percent" className="num" inputMode="decimal" defaultValue={pctInput(r.milliPct)} required
                  readOnly={r.usedCount > 0} disabled={!editable} aria-describedby={r.usedCount > 0 ? `ru-${r.id}` : undefined} />
              </div>
              {editable && (
                <div className="rate-actions">
                  <button type="submit" name="op" value="update">Save</button>
                  <button type="submit" name="op" value="retire">Retire</button>
                </div>
              )}
              {r.usedCount > 0 && <p className="hint" id={`ru-${r.id}`}>On {r.usedCount} recorded {r.usedCount === 1 ? "line" : "lines"}, so the rate stays fixed. To change it, add the new rate and retire this one.</p>}
            </form>
          ))}
          {editable && (
            <form action={rateAction} className="rate-row add">
              <input type="hidden" name="op" value="add" />
              <div>
                <label htmlFor="new-rate-name">New rate name</label>
                <input id="new-rate-name" name="name" maxLength={60} placeholder="State" required />
              </div>
              <div>
                <label htmlFor="new-rate-pct">Rate (%)</label>
                <input id="new-rate-pct" name="percent" className="num" inputMode="decimal" placeholder="8.25" required />
              </div>
              <div className="rate-actions"><button type="submit">Add rate</button></div>
            </form>
          )}
          {retired.length > 0 && (
            <>
              <h3>Retired</h3>
              <ul className="plain">
                {retired.map((r) => (
                  <li key={r.id}>
                    {r.name} {formatRate(r.milliPct)}
                    {editable && (
                      <form action={rateAction} className="inline">
                        <input type="hidden" name="op" value="restore" />
                        <input type="hidden" name="id" value={r.id} />
                        <button type="submit" className="link">Bring back</button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </>
  );
}
