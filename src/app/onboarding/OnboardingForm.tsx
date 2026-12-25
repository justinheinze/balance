"use client";
// First-run onboarding, one question per screen so each one fits a phone
// without scrolling. Every screen's fields stay in one form, so the action
// receives exactly what a single-page form would send; screens only decide
// what is on view. Screens that don't apply are disabled, so their fields are
// left out of the submission and the action's defaults apply, as they do when
// the owner leaves them on "Not sure yet".
import { createContext, useActionState, useContext, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronRight } from "lucide-react";
import { ASK, ESTIMATE_PERIOD_CHOICES, GIFT_CARD_TRACKING, SALES_TAX_FILING, TAX_QUESTIONS, TAXABLE_DEFAULTS, type TaxSettingKey } from "@/core/onboarding";
import {
  alsoDoes, briefSection, countForPreparer, isApps, isMarketplace, noFrontDesk, onlyApps, ONBOARDING_STEPS, TAX_LATER, teamChoices, termsFor, visibleSections, visibleSteps, type Answers, type OnboardingStep, type SectionId,
} from "@/core/onboarding-steps";
import { BUSINESS_TYPE_INFO, MARKETPLACE_SELLS, OFFERED_BUSINESS_TYPES } from "@/core/business-types";
import { APP_WORK_LOCATIONS, MARKETPLACE_WORK_LOCATIONS, WORK_LOCATION_LABELS, WORK_LOCATIONS } from "@/core/home-mileage";
import { AI_FEATURE_KEYS, AI_FEATURES } from "@/core/assist";
import { BANK_FEED_LABELS, BANK_FEED_MODES, channelLabel, channelsFor, NONE, OTHER, STORE_COMMISSION_CHOICES, UNSURE, type SourceOption } from "@/core/sources";
import { BrandMark } from "@/components/ui";
import type { SourceChoices } from "@/lib/sources";
import { createBusiness } from "./actions";

type Choice = { value: string; label: string; disabled?: boolean };

const YES_NO: Choice[] = [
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

/** Checks one screen's fields; shows the browser's message on the first problem. */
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

/** A list of tiles to pick from: radios by default, checkboxes with `many`. */
function Options({ name, choices, checked, many = false, required = false }: {
  name: string; choices: Choice[]; checked?: string; many?: boolean; required?: boolean;
}) {
  return (
    <div className="options">
      {choices.map((c) => (
        <label className="choice" key={c.value}>
          <input type={many ? "checkbox" : "radio"} name={name} value={c.value} required={required && !many}
            defaultChecked={c.value === checked} disabled={c.disabled} /> {c.label}
        </label>
      ))}
    </div>
  );
}

const sourceChoices = (options: SourceOption[], otherLabel: string): Choice[] => [
  ...options.map((o) => ({ value: o.key, label: o.label })),
  { value: OTHER, label: otherLabel },
  { value: UNSURE, label: "Not sure yet" },
];

interface ScreenContext { steps: OnboardingStep[]; current: string; name: string }
const ScreenCtx = createContext<ScreenContext>({ steps: [], current: "", name: "" });

/** One screen: the question as its heading, an optional line under it, then the answers. Hidden screens that don't apply are disabled. */
function Screen({ id, children }: { id: string; children?: React.ReactNode }) {
  const { steps, current, name } = useContext(ScreenCtx);
  const shown = steps.find((x) => x.id === id);
  const s = shown ?? ONBOARDING_STEPS.find((x) => x.id === id)!;
  const title = id === "finish" && name ? `Ready to set up ${name}` : s.title;
  return (
    <section className="wizard-step" data-step={id} hidden={id !== current} aria-labelledby={`q-${id}`}>
      <h2 id={`q-${id}`} tabIndex={-1}>{title}</h2>
      {s.hint && <p className="hint">{s.hint}</p>}
      {children && <fieldset className="screen-fields" disabled={!shown} aria-labelledby={`q-${id}`}>{children}</fieldset>}
    </section>
  );
}

export function OnboardingForm({ defaultTimeZone, sources, demoMode = false }: { defaultTimeZone: string; sources: SourceChoices; demoMode?: boolean }) {
  const [state, action, pending] = useActionState(createBusiness, {});
  const formRef = useRef<HTMLFormElement>(null);
  const tzRef = useRef<HTMLInputElement>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [stepId, setStepId] = useState("welcome");
  const [moved, setMoved] = useState(false);
  /** Set after "Change" on the review screen: the section being changed, so its last screen goes straight back. */
  const [changing, setChanging] = useState<SectionId | null>(null);

  const steps = visibleSteps(answers);
  const index = Math.max(0, steps.findIndex((s) => s.id === stepId));
  const step = steps[index]!;
  const next = steps[index + 1];
  const last = !next;
  const backToReview = !!changing && next?.section !== changing;
  const sections = visibleSections(answers);
  const refresh = () => formRef.current && setAnswers(readAnswers(formRef.current));
  const stepEl = (id: string) => formRef.current?.querySelector(`[data-step="${id}"]`) ?? null;

  const go = (id: string, push = true) => {
    if (id === "review") setChanging(null);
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
    history.replaceState({ onboardingStep: "welcome" }, "", location.pathname + location.search);
    refresh();
    // The browser's back and forward buttons move between screens.
    const onPop = (e: PopStateEvent) => setStepId((e.state?.onboardingStep as string) ?? "welcome");
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A new screen starts at the top, with focus on its question for screen readers.
  useEffect(() => {
    if (!moved) return;
    stepEl(step.id)?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    scrollTo({ top: 0, behavior: "auto" });
  }, [step.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A problem found when saving opens the screen that has the field.
  useEffect(() => {
    if (!state.field) return;
    const el = formRef.current?.querySelector(`[name^="${state.field}"]`)?.closest("[data-step]");
    const id = el?.getAttribute("data-step");
    if (id) go(id);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    if (!last) {
      e.preventDefault();
      if (stepIsValid(stepEl(step.id))) go(backToReview ? "review" : next.id);
      return;
    }
    const bad = steps.find((s) => !stepIsValid(stepEl(s.id)));
    if (bad) {
      e.preventDefault();
      go(bad.id);
    }
  };

  const terms = termsFor(answers);
  const apps = isApps(answers);
  const appsOnly = onlyApps(answers);
  const marketplace = isMarketplace(answers);
  const noDesk = noFrontDesk(answers);
  const extras = alsoDoes(answers);
  const businessType = typeof answers.businessType === "string" ? answers.businessType : undefined;
  const forPreparer = countForPreparer(answers);
  const sectionIndex = step.section ? sections.findIndex((s) => s.id === step.section) : -1;
  const progress = step.id === "welcome" ? 0 : step.section ? index / (steps.length - 1) : 1;
  const name = typeof answers.name === "string" ? answers.name.trim() : "";

  const taxScreen = (k: TaxSettingKey) => {
    const q = TAX_QUESTIONS.find((t) => t.key === k)!;
    return (
      <Screen id={`tax.${k}`} key={k}>
        <Options name={`answer.${k}`} checked={ASK} required choices={[...q.choices, { value: ASK, label: "Ask my preparer" }]} />
      </Screen>
    );
  };

  return (
    <ScreenCtx.Provider value={{ steps, current: step.id, name }}>
    <form ref={formRef} action={action} onSubmit={onSubmit} onChange={refresh} noValidate className="wizard">
      <div className="wizard-top">
        <div className="brand"><BrandMark />two pans</div>
        {sectionIndex >= 0 && (
          <p><span>{sections[sectionIndex]!.title}</span><span aria-hidden="true"> · </span><span>{sectionIndex + 1} of {sections.length}</span></p>
        )}
      </div>
      <div className="wizard-bar" aria-hidden="true"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>

      <div className="wizard-screens">
        <Screen id="welcome" />

        <Screen id="name">
          <label htmlFor="name">Business name</label>
          <input id="name" name="name" required maxLength={120} pattern=".*\S.*" autoComplete="organization" />
          <label htmlFor="timeZone">Time zone</label>
          <input id="timeZone" name="timeZone" ref={tzRef} defaultValue={defaultTimeZone} required list="time-zones" autoComplete="off" />
          <datalist id="time-zones">{TIME_ZONES.map((z) => <option key={z} value={z} />)}</datalist>
        </Screen>

        <Screen id="business_type">
          <Options name="businessType" required choices={OFFERED_BUSINESS_TYPES.map((t) => ({ value: t, label: BUSINESS_TYPE_INFO[t].label }))} />
        </Screen>

        <Screen id="also_does">
          {/* Keyed by the main type, so it never offers itself. Leave all unticked for "no". */}
          <Options key={businessType ?? "none"} name="alsoDoes" many
            choices={OFFERED_BUSINESS_TYPES.filter((t) => t !== businessType).map((t) => ({ value: t, label: BUSINESS_TYPE_INFO[t].label }))} />
        </Screen>

        <Screen id="work_locations">
          {/* Keyed by kind of business, so switching types starts the list fresh. */}
          <Options key={appsOnly ? "apps" : noDesk ? "selling" : "appointments"} name="workLocations" many
            choices={appsOnly ? APP_WORK_LOCATIONS : noDesk ? MARKETPLACE_WORK_LOCATIONS : WORK_LOCATIONS.map((w) => ({ value: w, label: WORK_LOCATION_LABELS[w].label }))} />
        </Screen>

        <Screen id="marketplace_sells">
          <div className="options">
            {MARKETPLACE_SELLS.map((c) => (
              <label className="choice" key={c.value}>
                <input type="checkbox" name="marketplaceSells" value={c.value} />
                <span>{c.label}<span className="hint block">{c.hint}</span></span>
              </label>
            ))}
          </div>
        </Screen>
        <Screen id="personal_items"><Options name="profile.sells_personal_items" required checked="unsure" choices={YES_NO} /></Screen>
        <Screen id="retail"><Options name="profile.sells_retail" required checked="unsure" choices={YES_NO} /></Screen>
        <Screen id="gift_cards"><Options name="profile.sells_gift_cards" required checked="unsure" choices={YES_NO} /></Screen>
        <Screen id="gift_card_tracking"><Options name="giftCardTracking" checked="total" choices={GIFT_CARD_TRACKING} /></Screen>
        <Screen id="packages"><Options name="profile.sells_packages" required checked="unsure" choices={YES_NO} /></Screen>
        <Screen id="hsa_fsa"><Options name="profile.accepts_hsa_fsa" required checked="unsure" choices={YES_NO} /></Screen>
        <Screen id="invoices"><Options name="profile.sends_invoices" required checked="unsure" choices={YES_NO} /></Screen>

        <Screen id="collects_sales_tax"><Options name="profile.collects_sales_tax" required checked="unsure" choices={YES_NO} /></Screen>
        <Screen id="sales_tax_rate">
          <div className="suffix-field">
            <input id="rate" name="salesTaxRatePercent" aria-label="Sales tax rate (%)" className="num short" inputMode="decimal" placeholder="8.25"
              pattern="\d{1,2}(\.\d{1,3})?" title="A rate like 8.25" />
            <span aria-hidden="true">%</span>
          </div>
        </Screen>
        <Screen id="sales_tax_filing">
          <Options name="salesTaxFiling" checked={ASK} choices={[...SALES_TAX_FILING, { value: ASK, label: "Ask my preparer" }]} />
        </Screen>
        <Screen id="sales_tax_taxable"><Options name="taxableDefault" checked="none" choices={TAXABLE_DEFAULTS} /></Screen>

        <Screen id="team">
          <Options name="profile.practitioner_arrangement" required checked="unsure" choices={teamChoices(terms, appsOnly, noDesk).map(([value, label]) => ({ value, label }))} />
        </Screen>

        <Screen id="channels">
          <Options key={[businessType, ...extras].join()} name="sources.paymentChannels" many
            choices={channelsFor(businessType, extras).map((c) => ({ value: c, label: channelLabel(c, businessType) }))} />
        </Screen>
        <Screen id="marketplaces">
          <Options name="sources.marketplaces" many choices={[
            ...sources.marketplaces.map((o) => ({ value: o.key, label: o.label })),
            { value: OTHER, label: sources.marketplaces.length ? "Another marketplace (import its reports)" : "A marketplace (import its sales reports)" },
          ]} />
        </Screen>
        <Screen id="app_stores">
          <Options name="sources.appStores" many choices={[
            ...sources.appStores.map((o) => ({ value: o.key, label: o.label })),
            { value: OTHER, label: sources.appStores.length ? "Another store (import its reports)" : "A store (import its monthly reports)" },
          ]} />
        </Screen>
        <Screen id="store_commission">
          <Options name="sources.storeCommission" checked={UNSURE} choices={[...STORE_COMMISSION_CHOICES, { value: UNSURE, label: "Not sure yet" }]} />
        </Screen>
        <Screen id="reseller">
          <Options name="sources.reseller" checked={UNSURE} choices={sourceChoices(sources.resellers, "It's not listed")} />
          <fieldset className="reveal" hidden={answers["sources.reseller"] !== OTHER} disabled={answers["sources.reseller"] !== OTHER}>
            <label htmlFor="resellerName">What is it called?</label>
            <input id="resellerName" name="sources.resellerName" maxLength={60} />
          </fieldset>
        </Screen>
        <Screen id="card_processor">
          <Options name="sources.cardProcessor" checked={UNSURE} choices={sourceChoices(sources.cardProcessors, "Another one")} />
        </Screen>
        <Screen id="booking_platform">
          <Options name="sources.bookingPlatform" checked={UNSURE} choices={sourceChoices(sources.bookingPlatforms, "It's not listed")} />
          <fieldset className="reveal" hidden={answers["sources.bookingPlatform"] !== OTHER} disabled={answers["sources.bookingPlatform"] !== OTHER}>
            <label htmlFor="bookingName">What is it called?</label>
            <input id="bookingName" name="sources.bookingPlatformName" maxLength={60} />
          </fieldset>
        </Screen>
        <Screen id="bank_feed">
          <Options name="sources.bankFeedMode" checked={UNSURE} choices={[
            ...BANK_FEED_MODES.map((m) => ({ value: m, label: BANK_FEED_LABELS[m], disabled: m === "automatic" && sources.bankFeeds.length === 0 })),
            { value: UNSURE, label: "Not sure yet" },
          ]} />
        </Screen>
        <Screen id="previous_software">
          <Options name="sources.previousSoftware" checked={UNSURE} choices={[
            ...sources.historyPrograms.map((p) => ({ value: p.key, label: `Yes, from ${p.label}` })),
            { value: OTHER, label: "Yes, from another program or a spreadsheet" },
            { value: NONE, label: "No, I'm starting fresh" },
            { value: UNSURE, label: "Not sure yet" },
          ]} />
        </Screen>

        <Screen id="tax_gate">
          <Options name="taxGate" checked="now" choices={[{ value: "now", label: "Answer them now" }, { value: TAX_LATER, label: "Leave them all for my preparer" }]} />
        </Screen>
        {(["entity_type", "accounting_basis", "apply_business_use_pct", "tips_in_gross_receipts", "revenue_presentation", "sales_tax_in_gross_receipts"] as const).map(taxScreen)}

        <Screen id="receipt_threshold">
          <div className="suffix-field prefix">
            <span aria-hidden="true">$</span>
            <input id="receiptThreshold" name="receiptThreshold" aria-label="Amount" className="num short" inputMode="decimal" placeholder="75.00"
              pattern="\d{1,7}(\.\d{1,2})?" title="An amount like 75 or 75.00" />
          </div>
        </Screen>
        <Screen id="set_aside">
          <div className="suffix-field">
            <input id="setAsidePercent" name="setAsidePercent" aria-label="Set-aside rate (%)" className="num short" inputMode="decimal" placeholder="25"
              pattern="100|\d{1,2}(\.\d{1,2})?" title="A rate like 25 or 22.5" />
            <span aria-hidden="true">%</span>
          </div>
        </Screen>
        <Screen id="estimate_periods">
          <Options name="estimatePeriods" checked={ASK} choices={[...ESTIMATE_PERIOD_CHOICES, { value: ASK, label: "Ask my preparer" }]} />
        </Screen>

        <Screen id="assistance">
          <div className="options">
            {AI_FEATURE_KEYS.map((f) => (
              <label className="choice" key={f}><input type="checkbox" name={`ai.${f}`} /> {AI_FEATURES[f].label}</label>
            ))}
          </div>
        </Screen>

        <Screen id="review">
          {/* Each row opens its section; the screens there show every answer. */}
          <ul className="review-list">
            {sections.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => { go(steps.find((x) => x.section === s.id)!.id); setChanging(s.id); }}
                  aria-label={`Change ${s.title}`}>
                  <span className="review-text">
                    <span className="review-title">{s.short}</span>
                    <span className="review-brief">{briefSection(s.id, answers, sources) || "Not sure yet"}</span>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </Screen>

        <Screen id="finish">
          {forPreparer > 0 && (
            <p className="finish-note">
              {forPreparer === 1 ? "1 answer is" : `${forPreparer} answers are`} waiting for your preparer. two pans uses a safe default
              for each and lists them in Tax settings, ready to print.
            </p>
          )}
          {demoMode && (
            <div className="options">
              <label className="choice">
                <input type="checkbox" name="demo" defaultChecked />
                <span>Fill it with sample data<span className="hint block">{apps ? "Made-up store months, sales, deposits and expenses" : marketplace ? "Made-up items, marketplace sales, payouts and expenses" : "Made-up clients, payments and expenses"} from January to today, following your answers. You can remove it from the banner at the top.</span></span>
              </label>
            </div>
          )}
        </Screen>
      </div>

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
            : step.id === "welcome" ? <>Begin <ArrowRight size={18} aria-hidden="true" /></>
            : backToReview ? <>Back to review <ArrowRight size={18} aria-hidden="true" /></>
            : step.id === "review" ? <>Looks right <ArrowRight size={18} aria-hidden="true" /></>
            : <>Next <ArrowRight size={18} aria-hidden="true" /></>}
        </button>
      </div>
    </form>
    </ScreenCtx.Provider>
  );
}
