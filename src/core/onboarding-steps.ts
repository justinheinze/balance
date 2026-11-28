// The order of the onboarding steps, which ones apply, and the plain-language
// summary shown on the review step. The questions themselves, and what each
// answer saves, live in onboarding.ts and the onboarding action; this file only
// decides how they are walked through. To add a step add an entry to ONBOARDING_STEPS and a matching panel in
// OnboardingForm.tsx with data-step set to its id.

import {
  ASK,
  ESTIMATE_PERIOD_CHOICES,
  GIFT_CARD_TRACKING,
  SALES_TAX_FILING,
  TAX_QUESTIONS,
  TAXABLE_DEFAULTS,
  type TaxSettingKey,
} from "./onboarding";
import { AI_FEATURE_KEYS, AI_FEATURES } from "./assist";
import { BUSINESS_TYPE_INFO, businessTypeInfo, capitalize, type BusinessTerms } from "./business-types";
import { WORK_LOCATION_LABELS, type WorkLocation } from "./home-mileage";
import { BANK_FEED_LABELS, CHANNEL_LABELS, NONE, OTHER, UNSURE, type BankFeedMode, type PaymentChannel } from "./sources";

/** The form's current answers, read with FormData: field name to value (or values, for checkboxes). */
export type Answers = Record<string, string | string[] | undefined>;

export interface OnboardingStep {
  id: string;
  title: string;
  /** One line on why Balance asks. */
  intro: string;
  /** Leave out to always show the step. */
  when?: (a: Answers) => boolean;
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  { id: "business", title: "Your business", intro: "The name shows on reports. The time zone decides which day each payment belongs to." },
  { id: "offers", title: "What you offer", intro: "This turns screens on or off, so you only see what your business uses." },
  { id: "sales_tax", title: "Sales tax", intro: "balance keeps sales tax apart from income, so it's ready when you file." },
  { id: "team", title: "Who does the treatments", intro: "This decides whether balance tracks practitioners, contractor payments, tips or room rent." },
  { id: "money", title: "How money comes in", intro: "balance supports each of these. Your answers decide which ones it sets up for you." },
  { id: "tax_setup", title: "Your tax setup", intro: "These are questions for you and your tax preparer. Not sure? \"Ask my preparer\" uses a safe default and adds the question to a list you can print for them." },
  { id: "tax_income", title: "How income is reported", intro: "Also for your preparer. Each one changes how the profit and loss report adds up." },
  { id: "records", title: "Receipts and estimated taxes", intro: "Leave any of these blank to ask your preparer. balance works without them." },
  { id: "assistance", title: "AI helpers (optional)", intro: "balance works fully without AI. Leave these unchecked to skip it; you can turn any of them on later in Settings, AI, where you'd also add your own AI key." },
  { id: "review", title: "Check your answers", intro: "Change anything here, or later in Settings." },
];

/** Tax questions shown on each step. sales_tax_in_gross_receipts only applies when the business may collect sales tax. */
export const TAX_STEP_QUESTIONS: Record<"tax_setup" | "tax_income", TaxSettingKey[]> = {
  tax_setup: ["entity_type", "accounting_basis", "apply_business_use_pct"],
  tax_income: ["tips_in_gross_receipts", "revenue_presentation", "sales_tax_in_gross_receipts"],
};

const one = (a: Answers, k: string): string | undefined => {
  const v = a[k];
  return Array.isArray(v) ? v[0] : v || undefined;
};
const many = (a: Answers, k: string): string[] => {
  const v = a[k];
  return Array.isArray(v) ? v : v ? [v] : [];
};

/** "no" only when the owner said no; "Not sure yet" keeps the follow-up questions. */
export const saidNo = (a: Answers, profileKey: string) => one(a, `profile.${profileKey}`) === "no";

/** Whether a tax question applies to this business given its earlier answers. */
export function taxQuestionApplies(a: Answers, key: TaxSettingKey): boolean {
  if (key === "sales_tax_in_gross_receipts") return !saidNo(a, "collects_sales_tax");
  return true;
}

/** The words for the business type picked on the first step (wellness until one is picked). */
export const termsFor = (a: Answers): BusinessTerms => businessTypeInfo(one(a, "businessType")).terms;

/** Steps whose wording follows the business type. */
function worded(s: OnboardingStep, t: BusinessTerms): OnboardingStep {
  if (s.id !== "team") return s;
  return {
    ...s,
    title: t.teamQuestion.replace(/\?$/, ""),
    intro: `This decides whether balance tracks ${t.people}, contractor payments, tips or ${t.space} rent.`,
  };
}

export function visibleSteps(a: Answers): OnboardingStep[] {
  const t = termsFor(a);
  return ONBOARDING_STEPS.filter((s) => !s.when || s.when(a)).map((s) => worded(s, t));
}

/** The answers to "Who does the work?", worded for the business type. */
export function teamChoices(t: BusinessTerms): [string, string][] {
  return [
    ["owner_only", "Just me"], ["employees", "Employees"], ["contractors", "Independent contractors"],
    ["room_renters", `${capitalize(t.people)} who rent a ${t.space}`.replace(/ a (studio time|space)$/, " $1")],
    ["mixed", "A mix"], ["unsure", "Not sure yet"],
  ];
}

export interface SummaryLine {
  label: string;
  value: string;
  /** The answer is "Ask my preparer" or "Not sure yet". */
  open?: boolean;
}

const YES_NO_LABEL: Record<string, string> = { yes: "Yes", no: "No", unsure: "Not sure yet" };
const label = (choices: { value: string; label: string }[], v: string | undefined) => choices.find((c) => c.value === v)?.label;

export interface SourceNames {
  cardProcessors: { key: string; label: string }[];
  bookingPlatforms: { key: string; label: string }[];
  historyPrograms?: { key: string; label: string }[];
}

function yesNo(a: Answers, k: string, text: string): SummaryLine {
  const v = one(a, `profile.${k}`) ?? "unsure";
  return { label: text, value: YES_NO_LABEL[v] ?? v, open: v === "unsure" };
}

function pickedSource(v: string | undefined, options: { key: string; label: string }[], otherName?: string): SummaryLine["value"] {
  if (!v || v === UNSURE) return "Not sure yet";
  if (v === OTHER) return otherName ? `${otherName} (import its files)` : "Another one (import its files)";
  return options.find((o) => o.key === v)?.label ?? v;
}

/** Plain-language summary of one step's answers, for the review step. */
export function summarizeStep(stepId: string, a: Answers, names: SourceNames): SummaryLine[] {
  switch (stepId) {
    case "business":
      return [
        { label: "Name", value: one(a, "name") ?? "Not filled in", open: !one(a, "name") },
        { label: "Kind of business", value: BUSINESS_TYPE_INFO[one(a, "businessType") as keyof typeof BUSINESS_TYPE_INFO]?.label ?? "Not picked", open: !one(a, "businessType") },
        {
          label: "Where you work",
          value: many(a, "workLocations").map((w) => WORK_LOCATION_LABELS[w as WorkLocation]?.label ?? w).join("; ") || "Not sure yet",
          open: many(a, "workLocations").length === 0,
        },
        { label: "Time zone", value: (one(a, "timeZone") ?? "").replace(/_/g, " ") },
      ];
    case "offers": {
      const lines = [
        yesNo(a, "sells_retail", "Retail products"),
        yesNo(a, "sells_gift_cards", "Gift cards"),
        yesNo(a, "sells_packages", "Packages or memberships"),
        yesNo(a, "accepts_hsa_fsa", "HSA or FSA cards"),
      ];
      if (!saidNo(a, "sells_gift_cards"))
        lines.splice(2, 0, { label: "Gift card balances", value: label(GIFT_CARD_TRACKING, one(a, "giftCardTracking")) ?? "One total for all cards" });
      return lines;
    }
    case "sales_tax": {
      const lines = [yesNo(a, "collects_sales_tax", "Collects sales tax")];
      if (saidNo(a, "collects_sales_tax")) return lines;
      const rate = one(a, "salesTaxRatePercent");
      const filing = one(a, "salesTaxFiling") ?? ASK;
      lines.push(
        { label: "Rate", value: rate ? `${rate}%` : "Not set yet", open: !rate },
        { label: "Files", value: filing === ASK ? "Ask my preparer" : label(SALES_TAX_FILING, filing) ?? filing, open: filing === ASK },
        { label: "Usually taxable", value: label(TAXABLE_DEFAULTS, one(a, "taxableDefault")) ?? "Neither, I'll tick each line" },
      );
      return lines;
    }
    case "team": {
      const v = one(a, "profile.practitioner_arrangement") ?? "unsure";
      const t = termsFor(a);
      const choices = Object.fromEntries(teamChoices(t));
      return [{ label: t.teamLabel, value: choices[v] ?? v, open: v === "unsure" }];
    }
    case "money": {
      const channels = many(a, "sources.paymentChannels") as PaymentChannel[];
      const lines: SummaryLine[] = [
        {
          label: "Clients pay by",
          value: channels.length ? channels.map((c) => CHANNEL_LABELS[c] ?? c).join("; ") : "Not sure yet",
          open: channels.length === 0,
        },
      ];
      if (channels.includes("card_processor")) {
        const v = one(a, "sources.cardProcessor");
        lines.push({ label: "Card processor", value: pickedSource(v, names.cardProcessors), open: !v || v === UNSURE });
      }
      if (channels.includes("booking_platform")) {
        const v = one(a, "sources.bookingPlatform");
        lines.push({ label: "Booking software", value: pickedSource(v, names.bookingPlatforms, one(a, "sources.bookingPlatformName")), open: !v || v === UNSURE });
      }
      const bank = one(a, "sources.bankFeedMode") ?? UNSURE;
      lines.push({ label: "Bank statements", value: bank === UNSURE ? "Not sure yet" : BANK_FEED_LABELS[bank as BankFeedMode] ?? bank, open: bank === UNSURE });
      const prev = one(a, "sources.previousSoftware") ?? UNSURE;
      lines.push({
        label: "Records from another program",
        value: prev === UNSURE ? "Not sure yet" : prev === NONE ? "No, starting fresh"
          : prev === OTHER ? "Another program or a spreadsheet" : names.historyPrograms?.find((h) => h.key === prev)?.label ?? prev,
        open: prev === UNSURE,
      });
      return lines;
    }
    case "tax_setup":
    case "tax_income":
      return TAX_STEP_QUESTIONS[stepId]
        .filter((k) => taxQuestionApplies(a, k))
        .map((k) => {
          const q = TAX_QUESTIONS.find((t) => t.key === k)!;
          const v = one(a, `answer.${k}`) ?? ASK;
          return { label: q.question, value: v === ASK ? "Ask my preparer" : label(q.choices, v) ?? v, open: v === ASK };
        });
    case "records": {
      const threshold = one(a, "receiptThreshold");
      const setAside = one(a, "setAsidePercent");
      const periods = one(a, "estimatePeriods") ?? ASK;
      return [
        { label: "Flag missing receipts above", value: threshold ? `$${threshold}` : "Ask my preparer (every one is flagged until then)", open: !threshold },
        { label: "Set aside for taxes", value: setAside ? `${setAside}% of profit` : "Ask my preparer", open: !setAside },
        { label: "Estimate periods", value: periods === ASK ? "Ask my preparer" : label(ESTIMATE_PERIOD_CHOICES, periods) ?? periods, open: periods === ASK },
      ];
    }
    case "assistance": {
      const on = AI_FEATURE_KEYS.filter((f) => one(a, `ai.${f}`) === "on").map((f) => AI_FEATURES[f].label);
      return [{ label: "Helpers", value: on.length ? on.join("; ") : "None for now" }];
    }
    default:
      return [];
  }
}

/** How many answers are waiting on the preparer, for the review step. */
export function countForPreparer(a: Answers): number {
  let n = 0;
  for (const q of TAX_QUESTIONS) if (taxQuestionApplies(a, q.key) && (one(a, `answer.${q.key}`) ?? ASK) === ASK) n++;
  if (!saidNo(a, "collects_sales_tax") && (one(a, "salesTaxFiling") ?? ASK) === ASK) n++;
  if (!one(a, "receiptThreshold")) n++;
  if (!one(a, "setAsidePercent")) n++;
  if ((one(a, "estimatePeriods") ?? ASK) === ASK) n++;
  return n;
}
