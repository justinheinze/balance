"use client";
import { useActionState } from "react";
import { ASK, ESTIMATE_PERIOD_CHOICES, GIFT_CARD_TRACKING, SALES_TAX_FILING, TAX_QUESTIONS, TAXABLE_DEFAULTS } from "@/core/onboarding";
import { SourcesQuestions } from "@/components/SourcesQuestions";
import type { SourceChoices } from "@/lib/sources";
import { createBusiness } from "./actions";

const YES_NO = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "unsure", label: "Not sure yet" },
];
const PROFILE = [
  { key: "sells_retail", q: "Do you sell retail products (oils, lotions, gift items)?" },
  { key: "collects_sales_tax", q: "Do you collect sales tax on anything?" },
  { key: "sells_gift_cards", q: "Do you sell gift cards?" },
  { key: "sells_packages", q: "Do you sell packages or memberships?" },
  { key: "accepts_hsa_fsa", q: "Do clients pay with HSA or FSA cards?" },
];

export function OnboardingForm({ defaultTimeZone, sources }: { defaultTimeZone: string; sources: SourceChoices }) {
  const [state, action, pending] = useActionState(createBusiness, {});
  return (
    <form action={action}>
      <section className="card">
        <h2>The business</h2>
        <label htmlFor="name">Business name</label>
        <input id="name" name="name" required maxLength={120} />
        <label htmlFor="timeZone">Time zone</label>
        <input id="timeZone" name="timeZone" defaultValue={defaultTimeZone} required />
        <p className="hint">Used to decide which day and month each payment belongs to.</p>
      </section>

      <section className="card">
        <h2>What the business does</h2>
        <p className="hint">This turns features on or off. You can change it later.</p>
        {PROFILE.map(({ key, q }) => (
          <fieldset key={key}>
            <legend>{q}</legend>
            <div className="options inline">
              {YES_NO.map((o) => (
                <label className="choice" key={o.value}>
                  <input type="radio" name={`profile.${key}`} value={o.value} required defaultChecked={o.value === "unsure"} /> {o.label}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <fieldset>
          <legend>Who does the treatments?</legend>
          <div className="options">
          {[
            ["owner_only", "Just me"], ["employees", "Employees"], ["contractors", "Independent contractors"],
            ["room_renters", "Practitioners who rent a room"], ["mixed", "A mix"], ["unsure", "Not sure yet"],
          ].map(([v, l]) => (
            <label className="choice" key={v}>
              <input type="radio" name="profile.practitioner_arrangement" value={v} required defaultChecked={v === "unsure"} /> {l}
            </label>
          ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>If you collect sales tax</legend>
          <label htmlFor="rate">Sales tax rate (%)</label>
          <input id="rate" name="salesTaxRatePercent" className="num short" inputMode="decimal" placeholder="8.25" />
          <p className="hint">Only fills in the sales tax line on the payment form. Nothing is calculated without you. You can add more rates later.</p>
          <p className="field-label">How often do you file sales tax?</p>
          <div className="options inline">
            {SALES_TAX_FILING.map((c) => (
              <label className="choice" key={c.value}><input type="radio" name="salesTaxFiling" value={c.value} /> {c.label}</label>
            ))}
            <label className="choice"><input type="radio" name="salesTaxFiling" value={ASK} defaultChecked /> Ask my preparer</label>
          </div>
          <p className="field-label">What's usually taxable?</p>
          <div className="options">
            {TAXABLE_DEFAULTS.map((c) => (
              <label className="choice" key={c.value}><input type="radio" name="taxableDefault" value={c.value} defaultChecked={c.value === "none"} /> {c.label}</label>
            ))}
          </div>
          <p className="hint">Ticks "Taxable" on new payment lines. You can change it on any line.</p>
        </fieldset>
        <fieldset>
          <legend>If you sell gift cards, how do you keep their balances?</legend>
          <div className="options">
            {GIFT_CARD_TRACKING.map((c) => (
              <label className="choice" key={c.value}><input type="radio" name="giftCardTracking" value={c.value} defaultChecked={c.value === "total"} /> {c.label}</label>
            ))}
          </div>
          <p className="hint">By code, the payment form asks which card was sold or used, and each card's balance shows. Use the code on the card, never the card number.</p>
        </fieldset>
      </section>

      <section className="card">
        <h2>How money comes in</h2>
        <p className="hint">Balance supports each of these. Your answers decide which ones it sets up for you. You can change them later.</p>
        <SourcesQuestions choices={sources} />
      </section>

      <section className="card">
        <h2>Tax treatment</h2>
        <p className="hint">
          These are questions for you and your tax preparer. If you're not sure, pick "Ask my preparer": the app uses a
          safe default and adds the question to a list you can print for them.
        </p>
        {TAX_QUESTIONS.map((q) => (
          <fieldset key={q.key}>
            <legend>{q.question}</legend>
            <p className="hint">{q.help}</p>
            <div className="options">
              {q.choices.map((c) => (
                <label className="choice" key={c.value}>
                  <input type="radio" name={`answer.${q.key}`} value={c.value} required /> {c.label}
                </label>
              ))}
              <label className="choice">
                <input type="radio" name={`answer.${q.key}`} value={ASK} defaultChecked /> Ask my preparer
              </label>
            </div>
          </fieldset>
        ))}
        <fieldset>
          <legend>Flag expenses without a receipt above</legend>
          <p className="hint">Which expenses need a receipt kept is a question for your preparer. Leave this blank to ask them; until then, every expense without a receipt is flagged.</p>
          <input id="receiptThreshold" name="receiptThreshold" aria-label="Amount" className="num short" inputMode="decimal" placeholder="75.00" />
        </fieldset>
        <fieldset>
          <legend>Share of profit to set aside for taxes</legend>
          <p className="hint">The estimate worksheet multiplies profit by this. It isn&apos;t a tax calculation. Leave blank to ask your preparer; until then the worksheet shows profit only.</p>
          <label htmlFor="setAsidePercent">Set-aside rate (%)</label>
          <input id="setAsidePercent" name="setAsidePercent" className="num short" inputMode="decimal" placeholder="25" />
        </fieldset>
        <fieldset>
          <legend>Which periods do your estimated payments cover?</legend>
          <div className="options">
            {ESTIMATE_PERIOD_CHOICES.map((c) => (
              <label className="choice" key={c.value}>
                <input type="radio" name="estimatePeriods" value={c.value} /> {c.label}
              </label>
            ))}
            <label className="choice">
              <input type="radio" name="estimatePeriods" value={ASK} defaultChecked /> Ask my preparer
            </label>
          </div>
        </fieldset>
      </section>

      {state.error && <p className="error" role="alert">{state.error}</p>}
      <div className="submit-bar">
        <button className="primary" type="submit" disabled={pending}>{pending ? "Setting up…" : "Create the business"}</button>
      </div>
    </form>
  );
}
