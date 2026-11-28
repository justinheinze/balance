"use client";
// First-run onboarding as a step-by-step flow. Every step's fields stay in one
// form, so the action receives exactly what the single-page form sent; steps
// only decide what is on screen. Follow-up questions that don't apply are
// disabled, so they are left out of the submission and the action's defaults
// apply, as they did when the owner left them on "Not sure yet".
import { useActionState, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Pencil } from "lucide-react";
import { ASK, ESTIMATE_PERIOD_CHOICES, GIFT_CARD_TRACKING, SALES_TAX_FILING, TAX_QUESTIONS, TAXABLE_DEFAULTS, type TaxSettingKey } from "@/core/onboarding";
import {
  countForPreparer, saidNo, summarizeStep, TAX_STEP_QUESTIONS, taxQuestionApplies, teamChoices, termsFor, visibleSteps, type Answers, type OnboardingStep,
} from "@/core/onboarding-steps";
import { BUSINESS_TYPE_INFO, BUSINESS_TYPES } from "@/core/business-types";
import { WORK_LOCATION_LABELS, WORK_LOCATIONS } from "@/core/home-mileage";
import { AI_FEATURE_KEYS, AI_FEATURES } from "@/core/assist";
import { SourcesQuestions } from "@/components/SourcesQuestions";
import type { SourceChoices } from "@/lib/sources";
import { createBusiness } from "./actions";

const YES_NO = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "unsure", label: "Not sure yet" },
];
const TIME_ZONES = [
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles",
  "America/Anchorage", "Pacific/Honolulu", "America/Puerto_Rico",
];

function readAnswers(form: HTMLFormElement): Answers {
  const out: Answers = {};
  new FormData(form).forEach((v, k) => {
    if (typeof v !== "string") return;
    const prev = out[k];
    out[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  });
  return out;
}

/** Checks one step's fields; shows the browser's message on the first problem. */
function stepIsValid(el: Element | null): boolean {
  if (!el) return true;
  for (const f of Array.from(el.querySelectorAll<HTMLInputElement>("input, select, textarea"))) {
    if (!f.checkValidity()) {
      f.reportValidity();
      return false;
    }
  }
  return true;
}

function YesNo({ name, legend, hint }: { name: string; legend: string; hint?: string }) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {hint && <p className="hint">{hint}</p>}
      <div className="options inline">
        {YES_NO.map((o) => (
          <label className="choice" key={o.value}>
            <input type="radio" name={`profile.${name}`} value={o.value} required defaultChecked={o.value === "unsure"} /> {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Follow-up questions that only apply after an earlier answer. Hidden ones are disabled, so they aren't sent. */
function Reveal({ show, children }: { show: boolean; children: React.ReactNode }) {
  return <fieldset className="reveal" hidden={!show} disabled={!show}>{children}</fieldset>;
}

function Step({ s, current, children }: { s: OnboardingStep; current: string; children: React.ReactNode }) {
  return (
    <section className="card wizard-step" data-step={s.id} hidden={s.id !== current} aria-labelledby={`step-${s.id}`}>
      <h2 id={`step-${s.id}`} tabIndex={-1}>{s.title}</h2>
      <p className="hint step-intro">{s.intro}</p>
      {children}
    </section>
  );
}

function TaxQuestion({ k }: { k: TaxSettingKey }) {
  const q = TAX_QUESTIONS.find((t) => t.key === k)!;
  return (
    <fieldset>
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
  );
}

export function OnboardingForm({ defaultTimeZone, sources, demoMode = false }: { defaultTimeZone: string; sources: SourceChoices; demoMode?: boolean }) {
  const [state, action, pending] = useActionState(createBusiness, {});
  const formRef = useRef<HTMLFormElement>(null);
  const tzRef = useRef<HTMLInputElement>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [stepId, setStepId] = useState("business");
  const [moved, setMoved] = useState(false);
  /** Set after "Change" on the review step, so the main button goes straight back to it. */
  const [backToReview, setBackToReview] = useState(false);

  const steps = visibleSteps(answers);
  const index = Math.max(0, steps.findIndex((s) => s.id === stepId));
  const step = steps[index]!;
  const last = index === steps.length - 1;
  const refresh = () => formRef.current && setAnswers(readAnswers(formRef.current));
  const stepEl = (id: string) => formRef.current?.querySelector(`[data-step="${id}"]`) ?? null;

  const go = (id: string, push = true) => {
    if (id === "review") setBackToReview(false);
    setStepId(id);
    setMoved(true);
    if (push) history.pushState({ onboardingStep: id }, "", `#${id}`);
  };

  // Start from this device's time zone when it has one, and read the defaults.
  useEffect(() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz && tzRef.current && tzRef.current.value === defaultTimeZone) tzRef.current.value = tz;
    } catch { /* keep the default */ }
    history.replaceState({ onboardingStep: "business" }, "", location.pathname + location.search);
    refresh();
    // The browser's back and forward buttons move between steps.
    const onPop = (e: PopStateEvent) => setStepId((e.state?.onboardingStep as string) ?? "business");
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A new step starts at the top, with focus on its heading for screen readers.
  useEffect(() => {
    if (!moved) return;
    stepEl(step.id)?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [step.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A problem found when saving opens the step that has the field.
  useEffect(() => {
    if (!state.field) return;
    const el = formRef.current?.querySelector(`[name^="${state.field}"]`)?.closest("[data-step]");
    const id = el?.getAttribute("data-step");
    if (id) go(id);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    if (!last) {
      e.preventDefault();
      if (stepIsValid(stepEl(step.id))) go(backToReview ? "review" : steps[index + 1]!.id);
      return;
    }
    const bad = steps.find((s) => !stepIsValid(stepEl(s.id)));
    if (bad) {
      e.preventDefault();
      go(bad.id);
    }
  };

  const byId = (id: string) => steps.find((s) => s.id === id) ?? { id, title: "", intro: "" };
  const collectsMaybe = !saidNo(answers, "collects_sales_tax");
  const forPreparer = countForPreparer(answers);
  const terms = termsFor(answers);

  return (
    <form ref={formRef} action={action} onSubmit={onSubmit} onChange={refresh} noValidate className="wizard">
      <div className="wizard-progress">
        <p><strong>Step {index + 1} of {steps.length}</strong><span aria-hidden="true"> · </span><span>{step.title}</span></p>
        <ol aria-hidden="true">
          {steps.map((s, i) => <li key={s.id} className={i < index ? "done" : i === index ? "current" : undefined} />)}
        </ol>
      </div>

      <Step current={step.id} s={byId("business")}>
        <label htmlFor="name">Business name</label>
        <input id="name" name="name" required maxLength={120} pattern=".*\S.*" autoComplete="organization" />
        <label htmlFor="timeZone">Time zone</label>
        <input id="timeZone" name="timeZone" ref={tzRef} defaultValue={defaultTimeZone} required list="time-zones" autoComplete="off" />
        <datalist id="time-zones">{TIME_ZONES.map((z) => <option key={z} value={z} />)}</datalist>
        <p className="hint">Filled in from this device. Pick another if the business is somewhere else.</p>
        <fieldset>
          <legend>What kind of business is it?</legend>
          <p className="hint">Picks the starting categories and the words Balance uses. You can rename any category later.</p>
          <div className="options">
            {BUSINESS_TYPES.map((t) => (
              <label className="choice" key={t}>
                <input type="radio" name="businessType" value={t} required />
                <span>{BUSINESS_TYPE_INFO[t].label}<span className="hint block">{BUSINESS_TYPE_INFO[t].hint}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Where do you see clients?</legend>
          <p className="hint">Pick all that apply, or leave them blank if you&apos;re not sure yet.</p>
          <div className="options">
            {WORK_LOCATIONS.map((w) => (
              <label className="choice" key={w}>
                <input type="checkbox" name="workLocations" value={w} />
                <span>{WORK_LOCATION_LABELS[w].label}<span className="hint block">{WORK_LOCATION_LABELS[w].hint}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
      </Step>

      <Step current={step.id} s={byId("offers")}>
        <YesNo name="sells_retail" legend={`Do you sell retail products (${terms.retailExamples})?`} />
        <YesNo name="sells_gift_cards" legend="Do you sell gift cards?" />
        <Reveal show={!saidNo(answers, "sells_gift_cards")}>
          <fieldset>
            <legend>How do you keep gift card balances?</legend>
            <div className="options">
              {GIFT_CARD_TRACKING.map((c) => (
                <label className="choice" key={c.value}><input type="radio" name="giftCardTracking" value={c.value} defaultChecked={c.value === "total"} /> {c.label}</label>
              ))}
            </div>
            <p className="hint">By code, the payment form asks which card was sold or used, and each card&apos;s balance shows. Use the code on the card, never the card number.</p>
          </fieldset>
        </Reveal>
        <YesNo name="sells_packages" legend="Do you sell packages or memberships?" />
        <YesNo name="accepts_hsa_fsa" legend="Do clients pay with HSA or FSA cards?" />
      </Step>

      <Step current={step.id} s={byId("sales_tax")}>
        <YesNo name="collects_sales_tax" legend="Do you collect sales tax on anything?" hint="Many businesses charge it on retail products only. If you're not sure, the questions below can wait." />
        <Reveal show={collectsMaybe}>
          <fieldset>
            <legend>What is your sales tax rate?</legend>
            <div className="suffix-field">
              <input id="rate" name="salesTaxRatePercent" aria-label="Sales tax rate (%)" className="num short" inputMode="decimal" placeholder="8.25"
                pattern="\d{1,2}(\.\d{1,3})?" title="A rate like 8.25" />
              <span aria-hidden="true">%</span>
            </div>
            <p className="hint">Only fills in the sales tax line on the payment form. Nothing is calculated without you. You can add more rates later.</p>
          </fieldset>
          <fieldset>
            <legend>How often do you file sales tax?</legend>
            <div className="options inline">
              {SALES_TAX_FILING.map((c) => (
                <label className="choice" key={c.value}><input type="radio" name="salesTaxFiling" value={c.value} /> {c.label}</label>
              ))}
              <label className="choice"><input type="radio" name="salesTaxFiling" value={ASK} defaultChecked /> Ask my preparer</label>
            </div>
          </fieldset>
          <fieldset>
            <legend>What&apos;s usually taxable?</legend>
            <div className="options">
              {TAXABLE_DEFAULTS.map((c) => (
                <label className="choice" key={c.value}><input type="radio" name="taxableDefault" value={c.value} defaultChecked={c.value === "none"} /> {c.label}</label>
              ))}
            </div>
            <p className="hint">Ticks &quot;Taxable&quot; on new payment lines. You can change it on any line.</p>
          </fieldset>
        </Reveal>
      </Step>

      <Step current={step.id} s={byId("team")}>
        <fieldset>
          <legend>{terms.teamQuestion}</legend>
          <div className="options">
            {teamChoices(terms).map(([v, l]) => (
              <label className="choice" key={v}>
                <input type="radio" name="profile.practitioner_arrangement" value={v} required defaultChecked={v === "unsure"} /> {l}
              </label>
            ))}
          </div>
        </fieldset>
      </Step>

      <Step current={step.id} s={byId("money")}>
        <SourcesQuestions choices={sources} />
      </Step>

      {(["tax_setup", "tax_income"] as const).map((id) => (
        <Step key={id} current={step.id} s={byId(id)}>
          {TAX_STEP_QUESTIONS[id].map((k) =>
            k === "sales_tax_in_gross_receipts"
              ? <Reveal key={k} show={taxQuestionApplies(answers, k)}><TaxQuestion k={k} /></Reveal>
              : <TaxQuestion key={k} k={k} />,
          )}
        </Step>
      ))}

      <Step current={step.id} s={byId("records")}>
        <fieldset>
          <legend>Flag expenses without a receipt above</legend>
          <p className="hint">Which expenses need a receipt kept is a question for your preparer. Leave this blank to ask them; until then, every expense without a receipt is flagged.</p>
          <div className="suffix-field prefix">
            <span aria-hidden="true">$</span>
            <input id="receiptThreshold" name="receiptThreshold" aria-label="Amount" className="num short" inputMode="decimal" placeholder="75.00"
              pattern="\d{1,7}(\.\d{1,2})?" title="An amount like 75 or 75.00" />
          </div>
        </fieldset>
        <fieldset>
          <legend>Share of profit to set aside for taxes</legend>
          <p className="hint">The estimate worksheet multiplies profit by this. It isn&apos;t a tax calculation. Leave blank to ask your preparer; until then the worksheet shows profit only.</p>
          <div className="suffix-field">
            <input id="setAsidePercent" name="setAsidePercent" aria-label="Set-aside rate (%)" className="num short" inputMode="decimal" placeholder="25"
              pattern="100|\d{1,2}(\.\d{1,2})?" title="A rate like 25 or 22.5" />
            <span aria-hidden="true">%</span>
          </div>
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
      </Step>

      <Step current={step.id} s={byId("assistance")}>
        <fieldset>
          <legend>Which helpers would you like, if any?</legend>
          <p className="hint">Nothing a helper suggests reaches your books until a person accepts it. Client names and account numbers are removed before anything is sent, and the cost is billed to your own key.</p>
          <div className="options">
            {AI_FEATURE_KEYS.map((f) => (
              <label className="choice" key={f}>
                <input type="checkbox" name={`ai.${f}`} /> {AI_FEATURES[f].label}
                <span className="hint block">{AI_FEATURES[f].help}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </Step>

      <Step current={step.id} s={byId("review")}>
        {forPreparer > 0 && (
          <p className="notice">
            {forPreparer === 1 ? "1 answer is" : `${forPreparer} answers are`} set to &quot;Ask my preparer&quot;. Balance uses a safe
            default until you change it, and lists each question in Tax settings so you can print them for your preparer.
          </p>
        )}
        <div className="review-list">
          {steps.filter((s) => s.id !== "review").map((s) => (
            <div className="review-group" key={s.id}>
              <div className="review-head">
                <h3>{s.title}</h3>
                <button type="button" className="small" onClick={() => { go(s.id); setBackToReview(true); }} aria-label={`Change ${s.title}`}>
                  <Pencil size={16} aria-hidden="true" /> Change
                </button>
              </div>
              <dl>
                {summarizeStep(s.id, answers, sources).map((l) => (
                  <div key={l.label}><dt>{l.label}</dt><dd className={l.open ? "open" : undefined}>{l.value}</dd></div>
                ))}
              </dl>
            </div>
          ))}
        </div>
        {demoMode && (
          <fieldset className="sample-data">
            <legend>Sample data</legend>
            <div className="options">
              <label className="choice">
                <input type="checkbox" name="demo" defaultChecked />
                <span>
                  Fill this business with sample data
                  <span className="hint block">
                  Made-up clients, payments, deposits, expenses and bank lines from January to today, following your answers
                  above, so every screen has something to show. You can delete it and start over from the banner at the top.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>
        )}
      </Step>

      {state.error && <p className="error" role="alert">{state.error}</p>}
      <div className="wizard-nav">
        {index > 0 ? (
          <button type="button" onClick={() => go(steps[index - 1]!.id)} disabled={pending}>
            <ArrowLeft size={18} aria-hidden="true" /> Back
          </button>
        ) : <span />}
        <button className="primary" type="submit" disabled={pending}>
          {last
            ? <><Check size={18} aria-hidden="true" /> {pending ? "Setting up…" : "Create the business"}</>
            : backToReview ? <>Back to review <ArrowRight size={18} aria-hidden="true" /></>
            : <>Next <ArrowRight size={18} aria-hidden="true" /></>}
        </button>
      </div>
    </form>
  );
}
