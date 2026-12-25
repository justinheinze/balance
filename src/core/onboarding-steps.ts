// The order of the onboarding screens, which ones apply, and the plain-language
// summary shown on the review screen. The questions themselves, and what each
// answer saves, live in onboarding.ts and the onboarding action; this file only
// decides how they are walked through.
//
// Each screen asks one thing, so it fits a phone without scrolling. Screens are
// grouped into sections; the progress line and the review list go by section.
// To add a question add an entry to ONBOARDING_STEPS and a matching panel in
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
import { BUSINESS_TYPE_INFO, businessTypeInfo, capitalize, isSellingType, MARKETPLACE_SELLS, type BusinessTerms } from "./business-types";
import { WORK_LOCATION_LABELS, type WorkLocation } from "./home-mileage";
import {
  BANK_FEED_LABELS, channelLabel, NONE, onlyThroughStores, OTHER, STORE_COMMISSION_CHOICES, UNSURE, type BankFeedMode, type PaymentChannel,
} from "./sources";

/** The form's current answers, read with FormData: field name to value (or values, for checkboxes). */
export type Answers = Record<string, string | string[] | undefined>;

export const ONBOARDING_SECTIONS = [
  { id: "business", title: "Your business", short: "Business" },
  { id: "offers", title: "What you offer", short: "Offers" },
  { id: "sales_tax", title: "Sales tax", short: "Sales tax" },
  { id: "team", title: "Who does the treatments", short: "Team" },
  { id: "money", title: "How money comes in", short: "Money in" },
  { id: "tax_setup", title: "Your tax setup", short: "Tax setup" },
  { id: "tax_income", title: "How income is reported", short: "Income" },
  { id: "records", title: "Receipts and estimated taxes", short: "Receipts, estimates" },
  { id: "assistance", title: "AI helpers", short: "AI helpers" },
] as const;
export type SectionId = (typeof ONBOARDING_SECTIONS)[number]["id"];
export interface OnboardingSection { id: SectionId; title: string; /** For the review list. */ short: string }

export interface OnboardingStep {
  id: string;
  /** The section the screen belongs to; null for the welcome, review and finish screens. */
  section: SectionId | null;
  /** The question, as the screen's heading. */
  title: string;
  /** At most one short line under the question. */
  hint?: string;
  /** Leave out to always show the screen. */
  when?: (a: Answers) => boolean;
}

/** The value of the "answer the tax questions now?" screen that leaves them all for the preparer. */
export const TAX_LATER = "later";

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
/** The owner chose to leave every tax question with their preparer. */
export const taxLater = (a: Answers) => one(a, "taxGate") === TAX_LATER;
const taxNow = (a: Answers) => !taxLater(a);
const mayCollect = (a: Answers) => !saidNo(a, "collects_sales_tax");
const paysBy = (a: Answers, c: PaymentChannel) => many(a, "sources.paymentChannels").includes(c);
/** An app business: sells through stores and its own site, with no front desk. */
export const isApps = (a: Answers) => one(a, "businessType") === "software";
/** The other kinds of work this business also does, besides its main type. */
export const alsoDoes = (a: Answers): string[] => many(a, "alsoDoes").filter((t) => t !== one(a, "businessType") && t in BUSINESS_TYPE_INFO);
/** Only apps: no appointment work or marketplace selling alongside. Decides the app wording. */
export const onlyApps = (a: Answers) => isApps(a) && alsoDoes(a).every((t) => t === "software");
/** A marketplace seller: the main type sells on marketplaces. */
export const isMarketplace = (a: Answers) => one(a, "businessType") === "marketplace";
/** Sells on marketplaces, as its main work or beside it. */
export const sellsOnMarketplaces = (a: Answers) => isMarketplace(a) || alsoDoes(a).includes("marketplace");
/** Sells through stores, marketplaces or its own site (apps or marketplace selling). */
export const isSelling = (a: Answers) => isSellingType(one(a, "businessType"));
/** No appointment work at all, so no front-desk questions (gift cards, packages, HSA cards, tips, renters). */
export const noFrontDesk = (a: Answers) => isSelling(a) && alsoDoes(a).every(isSellingType);
const frontDesk = (a: Answers) => !noFrontDesk(a);
/**
 * Sales tax questions apply unless the business sells only through app
 * stores, resellers and marketplaces, which collect and pay it themselves.
 */
export const asksSalesTax = (a: Answers) => !(noFrontDesk(a) && onlyThroughStores(many(a, "sources.paymentChannels")));

const taxStep = (key: TaxSettingKey, section: SectionId, when?: (a: Answers) => boolean): OnboardingStep => {
  const q = TAX_QUESTIONS.find((t) => t.key === key)!;
  return { id: `tax.${key}`, section, title: q.question, hint: q.help, when: when ? (a) => taxNow(a) && when(a) : taxNow };
};

export const ONBOARDING_STEPS: OnboardingStep[] = [
  { id: "welcome", section: null, title: "Let's set up your books",
    hint: "A few short questions, one at a time, so two pans fits how your business works. About three minutes. Anything you're not sure of can wait." },

  { id: "name", section: "business", title: "What's the business called?", hint: "It shows on your reports." },
  { id: "business_type", section: "business", title: "What kind of business is it?", hint: "This sets your starting categories and the words two pans uses." },
  { id: "also_does", section: "business", title: "Does this business do any other kind of work?",
    hint: "Like selling apps alongside photography. Each adds its own categories. A separate company is better set up as its own business later." },
  { id: "work_locations", section: "business", title: "Where do you see clients?", hint: "Pick any that apply, or none if you're not sure yet." },

  { id: "marketplace_sells", section: "offers", title: "What do you sell on marketplaces?",
    hint: "Pick any that apply. two pans keeps what you paid for things you buy or make, so their cost comes off when they sell.", when: sellsOnMarketplaces },
  { id: "personal_items", section: "offers", title: "Do you also sell your own personal things on the same accounts?",
    hint: "Like clearing out a closet. Those sales can be kept off the business's books and listed for your preparer.", when: sellsOnMarketplaces },
  // A marketplace seller's items are its retail: the question above covers it.
  { id: "retail", section: "offers", title: "Do you sell retail products?", when: (a) => !isMarketplace(a) },
  { id: "gift_cards", section: "offers", title: "Do you sell gift cards?", when: frontDesk },
  { id: "gift_card_tracking", section: "offers", title: "How should two pans keep gift card balances?",
    hint: "By code, the payment form asks which card was used. Use the code on the card, never the card number.",
    when: (a) => frontDesk(a) && !saidNo(a, "sells_gift_cards") },
  { id: "packages", section: "offers", title: "Do you sell packages or memberships?", when: frontDesk },
  { id: "hsa_fsa", section: "offers", title: "Do clients ever pay with HSA or FSA cards?", when: frontDesk },
  { id: "invoices", section: "offers", title: "Do you send clients invoices?",
    hint: "For work you bill before or after it's done, like a deposit on a shoot or a finished project. two pans can make, send and keep track of them." },

  { id: "collects_sales_tax", section: "sales_tax", title: "Do you collect sales tax on anything?", hint: "Many businesses charge it on retail products only.", when: asksSalesTax },
  { id: "sales_tax_rate", section: "sales_tax", title: "What's your sales tax rate?",
    hint: "It fills in the sales tax line on payments. Leave it blank if you don't know it yet.", when: (a) => asksSalesTax(a) && mayCollect(a) },
  { id: "sales_tax_filing", section: "sales_tax", title: "How often do you file sales tax?", when: (a) => asksSalesTax(a) && mayCollect(a) },
  { id: "sales_tax_taxable", section: "sales_tax", title: "What's usually taxable?",
    hint: "New payment lines start ticked this way. You can change any line.", when: (a) => asksSalesTax(a) && mayCollect(a) },

  { id: "team", section: "team", title: "Who does the treatments?" },

  { id: "channels", section: "money", title: "How do clients pay you?", hint: "Pick any that apply." },
  { id: "marketplaces", section: "money", title: "Which marketplaces do you sell on?",
    hint: "two pans reads each one's sales, fees, shipping labels and payouts. Pick any that apply.", when: (a) => paysBy(a, "marketplace") },
  { id: "app_stores", section: "money", title: "Which app stores do you sell in?",
    hint: "two pans reads each month's sales, the store's commission and its deposit. Pick any that apply.", when: (a) => paysBy(a, "app_store") },
  { id: "store_commission", section: "money", title: "What commission do the stores take?",
    hint: "Store reports show what customers paid and what you earned. The rate splits the difference into commission and the tax the store kept.",
    when: (a) => paysBy(a, "app_store") },
  { id: "reseller", section: "money", title: "Which reseller sells for you?",
    hint: "A reseller is the seller of record: it collects the sales tax, takes a fee and pays you the rest.", when: (a) => paysBy(a, "reseller") },
  { id: "card_processor", section: "money", title: "Which card processor do you use?",
    hint: "two pans reads payments, fees and deposits from it. It never sees card numbers.", when: (a) => paysBy(a, "card_processor") },
  { id: "booking_platform", section: "money", title: "Which booking software takes your payments?",
    hint: "two pans reads payments and deposits from it, not appointments or client notes.", when: (a) => paysBy(a, "booking_platform") },
  { id: "bank_feed", section: "money", title: "How should bank statements come in?",
    hint: "Bank lines show that deposits arrived and catch spending you haven't recorded." },
  { id: "previous_software", section: "money", title: "Are you bringing records over from another program?",
    hint: "two pans can bring in past years, with the categories you already use." },

  { id: "tax_gate", section: "tax_setup", title: "Next, a few questions for your tax preparer",
    hint: "Answer the ones you know. Anything left for your preparer uses a safe default and goes on a list you can print for them." },
  taxStep("entity_type", "tax_setup"),
  taxStep("accounting_basis", "tax_setup"),
  taxStep("apply_business_use_pct", "tax_setup"),
  taxStep("tips_in_gross_receipts", "tax_income", frontDesk),
  taxStep("revenue_presentation", "tax_income"),
  taxStep("sales_tax_in_gross_receipts", "tax_income", (a) => asksSalesTax(a) && mayCollect(a)),
  { id: "receipt_threshold", section: "records", title: "Flag expenses without a receipt above what amount?",
    hint: "Leave it blank to ask your preparer. Until then, every expense without a receipt is flagged.", when: taxNow },
  { id: "set_aside", section: "records", title: "What share of profit should you set aside for taxes?",
    hint: "The estimate worksheet multiplies profit by this. It isn't a tax calculation. Leave it blank to ask your preparer.", when: taxNow },
  { id: "estimate_periods", section: "records", title: "Which periods do your estimated payments cover?", when: taxNow },

  { id: "assistance", section: "assistance", title: "Would you like any AI helpers?",
    hint: "Optional. two pans works fully without AI. Each helper uses your own AI key, added later in Settings." },

  { id: "review", section: null, title: "Check your answers" },
  { id: "finish", section: null, title: "Ready when you are", hint: "You can change any of this later in Settings." },
];

/** Tax questions shown on each step. sales_tax_in_gross_receipts only applies when the business may collect sales tax. */
export const TAX_STEP_QUESTIONS: Record<"tax_setup" | "tax_income", TaxSettingKey[]> = {
  tax_setup: ["entity_type", "accounting_basis", "apply_business_use_pct"],
  tax_income: ["tips_in_gross_receipts", "revenue_presentation", "sales_tax_in_gross_receipts"],
};

/** Whether a tax question applies to this business given its earlier answers. */
export function taxQuestionApplies(a: Answers, key: TaxSettingKey): boolean {
  if (key === "sales_tax_in_gross_receipts") return asksSalesTax(a) && !saidNo(a, "collects_sales_tax");
  // A business with no front desk has no tips to report.
  if (key === "tips_in_gross_receipts") return frontDesk(a);
  return true;
}

/** The words for the business type picked on the first step (wellness until one is picked). */
export const termsFor = (a: Answers): BusinessTerms => businessTypeInfo(one(a, "businessType")).terms;

/** Screens and sections whose wording follows the business type. */
function worded(s: OnboardingStep, t: BusinessTerms, apps: boolean, selling: boolean): OnboardingStep {
  if (s.id === "team") return { ...s, title: t.teamQuestion };
  if (s.id === "retail")
    return apps ? { ...s, title: "Do you sell anything physical?", hint: `Like ${t.retailExamples}.` } : { ...s, hint: `Like ${t.retailExamples}.` };
  if (selling && !apps) {
    switch (s.id) {
      case "work_locations": return { ...s, title: "Where do you work?" };
      case "channels": return { ...s, title: "Where do customers buy?" };
      case "tax.revenue_presentation":
        return { ...s, title: "How should marketplace fees and processing fees appear?",
          hint: "Reporting what buyers paid, with fees as expenses, matches the 1099-K." };
      default: return s;
    }
  }
  if (!apps) return s;
  switch (s.id) {
    case "work_locations": return { ...s, title: "Where do you work?" };
    case "channels": return { ...s, title: "Where do customers buy?" };
    case "card_processor":
      return { ...s, title: "Which payment processor does your site use?", hint: "two pans reads sales, refunds, fees and payouts from it. It never sees card numbers." };
    case "tax.revenue_presentation":
      return { ...s, title: "How should store commissions and processing fees appear?",
        hint: "Reporting what customers paid, with commissions and fees as expenses, matches the 1099-K." };
    default: return s;
  }
}

/** Sections in the order they're asked. An app business says where customers buy first, since that decides the sales tax questions. */
function sectionOrder(a: Answers): SectionId[] {
  const order = ONBOARDING_SECTIONS.map((s) => s.id) as SectionId[];
  if (!isSelling(a)) return order;
  return ["business", "money", ...order.filter((id) => id !== "business" && id !== "money")];
}

export function visibleSteps(a: Answers): OnboardingStep[] {
  const t = termsFor(a);
  const apps = onlyApps(a);
  const selling = noFrontDesk(a);
  const rank = new Map(sectionOrder(a).map((id, i) => [id, i]));
  // Welcome first, review and finish last; sections in their order; screens within a section as listed.
  const place = (s: OnboardingStep) => (s.section ? rank.get(s.section)! + 1 : s.id === "welcome" ? 0 : 100);
  return ONBOARDING_STEPS.map((s, i) => ({ s, i }))
    .filter(({ s }) => !s.when || s.when(a))
    .sort((x, y) => place(x.s) - place(y.s) || x.i - y.i)
    .map(({ s }) => worded(s, t, apps, selling));
}

/** The sections that have at least one screen showing, in order, worded for the business type. */
export function visibleSections(a: Answers): OnboardingSection[] {
  const t = termsFor(a);
  const shown = new Set(visibleSteps(a).map((s) => s.section));
  const byId = new Map(ONBOARDING_SECTIONS.map((s) => [s.id, s]));
  return sectionOrder(a).map((id) => byId.get(id)!).filter((s) => shown.has(s.id))
    .map((s) => (s.id === "team" ? { ...s, title: t.teamQuestion.replace(/\?$/, ""), short: isSelling(a) ? "Team" : s.short }
      : s.id === "offers" && onlyApps(a) ? { ...s, title: "What else you sell", short: "Physical products" }
      : s.id === "offers" && isMarketplace(a) && noFrontDesk(a) ? { ...s, title: "What you sell", short: "What you sell" }
      : { ...s }));
}

/** The answers to "Who does the work?", worded for the business type. */
export function teamChoices(t: BusinessTerms, apps = false, noFrontDesk = apps): [string, string][] {
  return [
    ["owner_only", "Just me"], ["employees", "Employees"], ["contractors", apps ? "Contractors, like developers or designers" : "Independent contractors"],
    // A business with no front desk has nobody renting space from it.
    ...(noFrontDesk ? [] : [["room_renters", `${capitalize(t.people)} who rent a ${t.space}`.replace(/ a (studio time|space)$/, " $1")] as [string, string]]),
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
  appStores?: { key: string; label: string }[];
  resellers?: { key: string; label: string }[];
  marketplaces?: { key: string; label: string }[];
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
        ...(alsoDoes(a).length ? [{ label: "Also does", value: alsoDoes(a).map((t) => BUSINESS_TYPE_INFO[t as keyof typeof BUSINESS_TYPE_INFO].label).join("; ") }] : []),
        {
          label: "Where you work",
          value: many(a, "workLocations").map((w) => WORK_LOCATION_LABELS[w as WorkLocation]?.label ?? w).join("; ") || "Not sure yet",
          open: many(a, "workLocations").length === 0,
        },
        { label: "Time zone", value: (one(a, "timeZone") ?? "").replace(/_/g, " ") },
      ];
    case "offers": {
      const market: SummaryLine[] = sellsOnMarketplaces(a) ? [
        { label: "Sells on marketplaces", value: marketplaceSellsLabel(a) ?? "Not sure yet", open: !marketplaceSellsLabel(a) },
        yesNo(a, "sells_personal_items", "Personal things too"),
      ] : [];
      if (onlyApps(a)) return [yesNo(a, "sells_retail", "Physical products"), yesNo(a, "sends_invoices", "Sends invoices")];
      if (noFrontDesk(a)) return [...market, ...(isMarketplace(a) ? [] : [yesNo(a, "sells_retail", "Physical products")]), yesNo(a, "sends_invoices", "Sends invoices")];
      const lines = [
        yesNo(a, "sells_retail", "Retail products"),
        yesNo(a, "sells_gift_cards", "Gift cards"),
        yesNo(a, "sells_packages", "Packages or memberships"),
        yesNo(a, "accepts_hsa_fsa", "HSA or FSA cards"),
        yesNo(a, "sends_invoices", "Sends invoices"),
        ...market,
      ];
      if (isMarketplace(a)) lines.shift();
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
      const choices = Object.fromEntries(teamChoices(t, onlyApps(a), noFrontDesk(a)));
      return [{ label: t.teamLabel, value: choices[v] ?? v, open: v === "unsure" }];
    }
    case "money": {
      const channels = many(a, "sources.paymentChannels") as PaymentChannel[];
      const type = one(a, "businessType");
      const lines: SummaryLine[] = [
        {
          label: isSelling(a) ? "Customers buy" : "Clients pay by",
          value: channels.length ? channels.map((c) => channelLabel(c, type)).join("; ") : "Not sure yet",
          open: channels.length === 0,
        },
      ];
      if (channels.includes("marketplace")) {
        const picked = many(a, "sources.marketplaces").filter((k) => k !== UNSURE);
        lines.push({
          label: "Marketplaces",
          value: picked.length ? picked.map((k) => (k === OTHER ? "Another marketplace (import its reports)" : names.marketplaces?.find((s) => s.key === k)?.label ?? k)).join("; ") : "Not sure yet",
          open: picked.length === 0,
        });
      }
      if (channels.includes("app_store")) {
        const picked = many(a, "sources.appStores").filter((k) => k !== UNSURE);
        lines.push({
          label: "App stores",
          value: picked.length ? picked.map((k) => (k === OTHER ? "Another store (import its reports)" : names.appStores?.find((s) => s.key === k)?.label ?? k)).join("; ") : "Not sure yet",
          open: picked.length === 0,
        });
        const rate = one(a, "sources.storeCommission") ?? UNSURE;
        lines.push({ label: "Store commission", value: STORE_COMMISSION_CHOICES.find((c) => c.value === rate)?.label.split(",")[0] ?? "Not sure yet", open: rate === UNSURE });
      }
      if (channels.includes("reseller")) {
        const v = one(a, "sources.reseller");
        lines.push({ label: "Reseller", value: pickedSource(v, names.resellers ?? [], one(a, "sources.resellerName")), open: !v || v === UNSURE });
      }
      if (channels.includes("card_processor")) {
        const v = one(a, "sources.cardProcessor");
        lines.push({ label: isApps(a) ? "Payment processor" : "Card processor", value: pickedSource(v, names.cardProcessors), open: !v || v === UNSURE });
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
      if (taxLater(a)) return [{ label: "Tax questions", value: "All left for your preparer", open: true }];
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

/** What the business sells on marketplaces, in a few words, or undefined when nothing is picked. */
function marketplaceSellsLabel(a: Answers): string | undefined {
  const picked = many(a, "marketplaceSells");
  const words = MARKETPLACE_SELLS.filter((c) => picked.includes(c.value))
    .map((c) => ({ resale: "Things bought to resell", made: "Things made", royalties: "Work paid as royalties" })[c.value]);
  return words.length ? joinList(words) : undefined;
}

/** How many answers are waiting on the preparer, for the review step. */
export function countForPreparer(a: Answers): number {
  let n = 0;
  for (const q of TAX_QUESTIONS) if (taxQuestionApplies(a, q.key) && (one(a, `answer.${q.key}`) ?? ASK) === ASK) n++;
  if (asksSalesTax(a) && !saidNo(a, "collects_sales_tax") && (one(a, "salesTaxFiling") ?? ASK) === ASK) n++;
  if (!one(a, "receiptThreshold")) n++;
  if (!one(a, "setAsidePercent")) n++;
  if ((one(a, "estimatePeriods") ?? ASK) === ASK) n++;
  return n;
}

const SHORT_CHANNEL: Record<PaymentChannel, string> = {
  card_processor: "Cards", booking_platform: "Booking software", cash: "Cash", check: "Checks", transfer: "Transfers and apps",
  app_store: "App stores", reseller: "Reseller", marketplace: "Marketplaces",
};
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const joinList = (xs: string[]) => xs.map((x, i) => (i ? lower(x) : x)).join(", ");

/** One short line for a section on the review screen. The screens behind Change show every answer. */
export function briefSection(id: SectionId, a: Answers, names: SourceNames): string {
  const lines = summarizeStep(id, a, names);
  switch (id) {
    case "business":
      return [one(a, "name"), BUSINESS_TYPE_INFO[one(a, "businessType") as keyof typeof BUSINESS_TYPE_INFO]?.label].filter(Boolean).join(" · ");
    case "offers": {
      const keys: [string, string][] = (noFrontDesk(a)
        ? [["sells_retail", "Physical products"], ["sends_invoices", "Invoices"]] as [string, string][]
        : [["sells_retail", "Retail products"], ["sells_gift_cards", "Gift cards"], ["sells_packages", "Packages or memberships"], ["accepts_hsa_fsa", "HSA or FSA cards"], ["sends_invoices", "Invoices"]] as [string, string][])
        .filter(([k]) => !(k === "sells_retail" && isMarketplace(a)));
      const sells = sellsOnMarketplaces(a) ? marketplaceSellsLabel(a) : null;
      const yes = keys.filter(([k]) => one(a, `profile.${k}`) === "yes").map(([, l]) => l);
      const unsure = keys.filter(([k]) => (one(a, `profile.${k}`) ?? "unsure") === "unsure").length;
      return [sells ?? "", yes.length ? joinList(yes) : unsure === keys.length ? "" : "None of these", unsure ? `${unsure} not sure yet` : ""].filter(Boolean).join(" · ");
    }
    case "sales_tax": {
      const v = one(a, "profile.collects_sales_tax") ?? "unsure";
      if (v === "no") return "Doesn't collect it";
      const rate = one(a, "salesTaxRatePercent");
      const filing = one(a, "salesTaxFiling") ?? ASK;
      return [v === "yes" ? "Collects it" : "Not sure yet", rate ? `${rate}%` : "", filing === ASK ? "" : `files ${lower(label(SALES_TAX_FILING, filing) ?? filing)}`]
        .filter(Boolean).join(" · ");
    }
    case "money": {
      const channels = many(a, "sources.paymentChannels") as PaymentChannel[];
      const short = (c: PaymentChannel) => (isApps(a) && c === "card_processor" ? "Own site" : isApps(a) && c === "transfer" ? "Invoices" : SHORT_CHANNEL[c] ?? c);
      return channels.length ? joinList(channels.map(short)) : "Not sure yet";
    }
    case "tax_setup":
    case "tax_income":
    case "records": {
      if (taxLater(a)) return "All left for your preparer";
      const open = lines.filter((l) => l.open).length;
      if (!open) return "All answered";
      if (open === lines.length) return "All left for your preparer";
      return `${open} of ${lines.length} for your preparer`;
    }
    default:
      return lines.map((l) => l.value).join(" · ");
  }
}
