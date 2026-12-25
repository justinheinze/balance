// First-run onboarding questions. The tax-treatment questions are for the
// owner and their preparer to answer; every one offers "Ask my preparer",
// which keeps the safe default and puts the question on the preparer list.
// The app never decides these.

import { z } from "zod";
import { BUSINESS_TYPES, BUSINESS_TYPE_INFO, isSellingType, type BusinessTerms } from "./business-types";
import { onlyThroughStores } from "./sources";

export const ASK = "ask_preparer" as const;

export interface Choice {
  value: string;
  label: string;
}
export interface TaxQuestion {
  key: TaxSettingKey;
  question: string;
  help: string;
  choices: Choice[];
  safeDefault: string;
}

export type TaxSettingKey =
  | "entity_type"
  | "accounting_basis"
  | "tips_in_gross_receipts"
  | "revenue_presentation"
  | "sales_tax_in_gross_receipts"
  | "apply_business_use_pct";

export const TAX_QUESTIONS: TaxQuestion[] = [
  {
    key: "entity_type",
    question: "How is the business set up?",
    help: "Decides which tax form lines the categories map to.",
    choices: [
      { value: "sole_proprietor", label: "Sole proprietor" },
      { value: "single_member_llc", label: "Single-member LLC" },
      { value: "partnership", label: "Partnership or multi-member LLC" },
      { value: "s_corp", label: "S corporation" },
      { value: "c_corp", label: "C corporation" },
      { value: "other", label: "Other" },
    ],
    safeDefault: "other",
  },
  {
    key: "accounting_basis",
    question: "Do you report on a cash or accrual basis?",
    help: "Decides which month income lands in, and how gift cards and packages are reported.",
    choices: [
      { value: "cash", label: "Cash: income when paid" },
      { value: "accrual", label: "Accrual: income when earned" },
    ],
    safeDefault: "cash",
  },
  {
    key: "tips_in_gross_receipts",
    question: "Do card tips count as business income?",
    help: "Some businesses report tips as income and then pay them out; others pass them straight through.",
    choices: [
      { value: "true", label: "Yes, report tips as income" },
      { value: "false", label: "No, tips pass through to practitioners" },
    ],
    safeDefault: "false",
  },
  {
    key: "revenue_presentation",
    question: "How should card processing fees appear?",
    help: "Reporting gross sales with fees as an expense matches the 1099-K.",
    choices: [
      { value: "gross_with_fee_expense", label: "Gross sales, fees as an expense" },
      { value: "net_of_fees", label: "Sales net of fees" },
    ],
    safeDefault: "gross_with_fee_expense",
  },
  {
    key: "sales_tax_in_gross_receipts",
    question: "Is sales tax you collect included in gross receipts?",
    help: "Only matters if you collect sales tax.",
    choices: [
      { value: "false", label: "No, it's held for the state" },
      { value: "true", label: "Yes, included, then deducted when paid" },
    ],
    safeDefault: "false",
  },
  {
    key: "apply_business_use_pct",
    question: "Should mixed-use expenses count only their business share?",
    help: "For example, a phone used 60% for the business.",
    choices: [
      { value: "true", label: "Yes, count only the business share" },
      { value: "false", label: "No, show the full amount" },
    ],
    safeDefault: "true",
  },
];

/** How often the business files sales tax. A tax rule, so "Ask my preparer" is offered. */
export const SALES_TAX_FILING: Choice[] = [
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
];
/** What the payment form ticks "Taxable" on by default. Only saves typing; each line can be changed. */
export const TAXABLE_DEFAULTS: Choice[] = [
  { value: "products", label: "Products" },
  { value: "services", label: "Services" },
  { value: "both", label: "Both" },
  { value: "none", label: "Neither, I'll tick each line" },
];
/** How the estimate worksheet splits the year. Which periods estimates cover is for the preparer. */
export const ESTIMATE_PERIOD_CHOICES: Choice[] = [
  { value: "quarters", label: "Four quarters of the fiscal year" },
  { value: "uneven", label: "Jan–Mar, Apr–May, Jun–Aug, Sep–Dec" },
];
/** How gift card balances are kept. Not a tax question: it decides whether the payment form asks which card. */
export const GIFT_CARD_TRACKING: Choice[] = [
  { value: "total", label: "One total for all cards" },
  { value: "per_card", label: "Each card by its code" },
];

const yesNoUnknown = z.enum(["yes", "no", "unsure"]).transform((v) => (v === "unsure" ? null : v === "yes"));

export const OnboardingInput = z.object({
  name: z.string().trim().min(1).max(120),
  timeZone: z.string().min(1),
  businessType: z.enum(BUSINESS_TYPES, { message: "pick the kind of business" }),
  answers: z.object(
    Object.fromEntries(TAX_QUESTIONS.map((q) => [q.key, z.enum([ASK, ...q.choices.map((c) => c.value)] as [string, ...string[]])])),
  ),
  salesTaxRatePercent: z
    .string()
    .trim()
    .regex(/^(\d{1,2}(\.\d{1,3})?)?$/, "enter a rate like 8.25")
    .optional(),
  salesTaxFiling: z.enum([ASK, "monthly", "quarterly", "yearly"]).default(ASK),
  taxableDefault: z.enum(["products", "services", "both", "none"]).default("none"),
  giftCardTracking: z.enum(["total", "per_card"]).default("total"),
  /** Share of profit to set aside for taxes, as a percent. Blank = ask my preparer. */
  setAsidePercent: z
    .string()
    .trim()
    .regex(/^((100)|(\d{1,2}(\.\d{1,2})?))?$/, "enter a set-aside rate like 25 or 22.5")
    .optional(),
  estimatePeriods: z.enum([ASK, "quarters", "uneven"]).default(ASK),
  /** Blank = ask my preparer; until then every expense without a receipt is listed. */
  receiptThreshold: z
    .string()
    .trim()
    .regex(/^(\d{1,7}(\.\d{1,2})?)?$/, "enter an amount like 75 or 75.00")
    .optional(),
  profile: z.object({
    sells_retail: yesNoUnknown,
    collects_sales_tax: yesNoUnknown,
    sells_gift_cards: yesNoUnknown,
    sells_packages: yesNoUnknown,
    accepts_hsa_fsa: yesNoUnknown,
    sends_invoices: yesNoUnknown.default(null),
    sells_personal_items: yesNoUnknown.default(null),
    practitioner_arrangement: z.enum(["owner_only", "employees", "contractors", "room_renters", "mixed", "unsure"]),
  }),
});
export type OnboardingInput = z.infer<typeof OnboardingInput>;

/** Resolves answers: "Ask my preparer" becomes the safe default plus a flag. */
export function resolveTaxAnswers(answers: Record<string, string>) {
  const values: Record<string, string> = {};
  const askPreparer: string[] = [];
  for (const q of TAX_QUESTIONS) {
    const a = answers[q.key];
    if (!a || a === ASK) {
      values[q.key] = q.safeDefault;
      askPreparer.push(q.key);
    } else {
      values[q.key] = a;
    }
  }
  return { values, askPreparer };
}

/** Rate percent string ("8.25") to basis points (825), without floats. */
export function percentToBps(p: string | undefined): number | null {
  if (!p) return null;
  const [w, f = ""] = p.split(".");
  return Number(w) * 100 + Number((f + "00").slice(0, 2));
}

/** Basis points (2250) as a percent label ("22.5%"). */
export function formatBps(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** Amount string ("75" or "75.50") to minor units (7500), without floats. Two-decimal currencies only. */
export function amountToMinor(a: string | undefined): number | null {
  if (!a) return null;
  const [w, f = ""] = a.split(".");
  return Number(w) * 100 + Number((f + "00").slice(0, 2));
}

export interface PreparerQuestion {
  topic: string;
  question: string;
  currentSetting?: string;
}

/**
 * Everything the preparer should confirm, built from settings and profile.
 * The tax-treatment questions are always listed, so a confirmed one shows
 * with its date rather than disappearing.
 */
export function preparerQuestions(opts: {
  askPreparer: string[];
  values: Record<string, string>;
  confirmed: Record<string, unknown>;
  profile: { sells_retail: boolean | null; collects_sales_tax: boolean | null; sells_gift_cards: boolean | null;
    sells_packages: boolean | null; practitioner_arrangement: string | null; accepts_hsa_fsa: boolean | null };
  /** The sales tax filing frequency, or null when not set. */
  salesTaxFiling?: string | null;
  /** Minor units, or null when not set. Formatted by the caller for display. */
  receiptThreshold?: { minor: number | null; label: string | null };
  /** The set-aside rate in basis points, or null when not set, and the estimate periods setting. */
  estimates?: { bps: number | null; periods: string };
  /** The business's words; wellness when left out. */
  terms?: BusinessTerms;
  /** Where the work happens (onboarding), and this year's home and mileage facts in plain words. */
  home?: { workLocations: string[] | null; facts: string; miles: number };
  /** The business type and how customers pay (onboarding); questions that can't apply are left out. */
  business?: {
    type: string | null; paymentChannels: string[] | null;
    /** Other kinds of work the business also does. */
    alsoDoes?: string[] | null;
    /** What a marketplace seller sells there, and whether personal things go through the same accounts. */
    marketplaceSells?: string[] | null; sellsPersonalItems?: boolean | null;
  };
}): PreparerQuestion[] {
  const out: PreparerQuestion[] = [];
  const t = opts.terms ?? BUSINESS_TYPE_INFO.wellness.terms;
  const type = opts.business?.type ?? null;
  const kinds = [type, ...(opts.business?.alsoDoes ?? [])];
  const apps = kinds.includes("software");
  const marketplace = kinds.includes("marketplace");
  // No appointment work: no tips, HSA cards or front-desk questions.
  const noDesk = isSellingType(type) && kinds.every(isSellingType);
  const channels = opts.business?.paymentChannels ?? [];
  // Stores, resellers and marketplaces collect and pay the tax on what they sell.
  const storesOnly = noDesk && onlyThroughStores(channels);
  for (const q of TAX_QUESTIONS) {
    if (noDesk && q.key === "tips_in_gross_receipts") continue;
    if (storesOnly && q.key === "sales_tax_in_gross_receipts") continue;
    const current = q.choices.find((c) => c.value === opts.values[q.key])?.label;
    out.push({ topic: q.key, question: q.question, currentSetting: current ? `${current}${opts.askPreparer.includes(q.key) ? " (placeholder)" : ""}` : undefined });
  }
  const p = opts.profile;
  if (p.collects_sales_tax !== false && !storesOnly) {
    out.push({ topic: "sales_tax_taxable_items", question: "Which services and products are taxable, and at what rate?" });
    if (opts.askPreparer.includes("sales_tax_filing_frequency") || !opts.salesTaxFiling)
      out.push({
        topic: "sales_tax_filing_frequency",
        question: "How often do we file sales tax returns?",
        currentSetting: opts.salesTaxFiling ? SALES_TAX_FILING.find((c) => c.value === opts.salesTaxFiling)?.label : "Not set: the sales tax report opens on the month",
      });
  }
  if (p.sells_packages !== false)
    out.push({ topic: "package_revenue", question: "Are packages and memberships income when sold, or as each session is used?" });
  if (p.sells_gift_cards !== false || p.sells_packages !== false)
    out.push({
      topic: "unused_balances",
      question: "When can unused gift card and package balances be counted as income, and do any have to be reported to the state as unclaimed property?",
      currentSetting: "two pans never writes these off on its own. Record an expired balance from Gift cards or Packages when you decide to.",
    });
  if (p.practitioner_arrangement === null || ["contractors", "room_renters", "mixed"].includes(p.practitioner_arrangement))
    out.push({
      topic: "practitioners",
      question: `Are ${t.people} correctly classified, and which need a 1099-NEC? Do card payments or tips paid to them count?`,
      currentSetting: `Each ${t.person}'s page says how they're paid and whether a W-9 is on file. The Contractor payments report lists what each was paid.`,
    });
  if (p.practitioner_arrangement === null || ["room_renters", "mixed"].includes(p.practitioner_arrangement))
    out.push({ topic: "room_rent", question: `How should ${t.rentLabel.toLowerCase()} from ${t.people} be reported, and does it carry sales or rental tax?` });
  if (p.practitioner_arrangement === null || ["employees", "mixed"].includes(p.practitioner_arrangement))
    out.push({ topic: "tip_payouts", question: "Do tips paid out to employees have to go through payroll?" });
  if (p.accepts_hsa_fsa !== false && !noDesk)
    out.push({ topic: "hsa_fsa", question: "Do HSA or FSA card payments need any special handling or documentation?" });
  if (opts.askPreparer.includes("receipt_threshold") || opts.receiptThreshold?.minor === null)
    out.push({
      topic: "receipt_threshold",
      question: "Above what amount does an expense need a receipt kept?",
      currentSetting: opts.receiptThreshold?.label ?? "Not set: every expense without a receipt is flagged",
    });
  if (opts.estimates) {
    const e = opts.estimates;
    if (opts.askPreparer.includes("estimate_set_aside") || e.bps === null)
      out.push({
        topic: "estimate_set_aside",
        question: "Do we need to pay estimated taxes, and what share of profit should we set aside for them?",
        currentSetting: e.bps === null ? "Not set: the estimate worksheet shows profit only" : `${formatBps(e.bps)} of profit`,
      });
    if (opts.askPreparer.includes("estimate_periods"))
      out.push({
        topic: "estimate_periods",
        question: "Which periods do our estimated payments cover, and when is each one due?",
        currentSetting: `${ESTIMATE_PERIOD_CHOICES.find((c) => c.value === e.periods)?.label ?? e.periods} (placeholder)`,
      });
  }
  if (apps) out.push(...appQuestions(channels));
  if (marketplace) out.push(...marketplaceQuestions(opts.business?.marketplaceSells ?? null, opts.business?.sellsPersonalItems ?? null));
  const where = opts.home?.workLocations ?? null;
  if (where?.includes("home"))
    out.push({
      topic: "home_office",
      question: "Does the home workspace qualify for a home office deduction, and should we use the simplified or regular method?",
      currentSetting: `This year: ${opts.home!.facts}. Whole-home costs are recorded in the Home categories, off the profit and loss.`,
    });
  if (where?.includes("home") || where?.includes("clients"))
    out.push({
      topic: "vehicle",
      question: "Should driving use the standard mileage rate or actual vehicle costs, and which trips count as business?",
      currentSetting: `${opts.home!.miles.toLocaleString("en-US")} business miles logged this year.`,
    });
  out.push({ topic: "category_tax_lines", question: "Please review the tax form line assigned to each category (all are placeholders)." });
  return out;
}

/**
 * Questions for a business that sells on online marketplaces. They ask;
 * two pans never picks an inventory method, a reporting threshold or how
 * personal sales are reported.
 */
function marketplaceQuestions(sells: readonly string[] | null, personal: boolean | null): PreparerQuestion[] {
  const out: PreparerQuestion[] = [];
  const goods = sells === null || sells.some((s) => s !== "royalties");
  const royalties = sells === null || sells.includes("royalties");
  if (goods) {
    out.push({
      topic: "marketplace_sales_gross",
      question: "Should marketplace sales be reported at what buyers paid, including shipping they paid, with the marketplace's fees and shipping labels as expenses? Where does the sales tax the marketplace collected go?",
      currentSetting: "Recorded at what buyers paid, with shipping charged as income and fees and labels as expenses. Sales tax the marketplace collected and paid stays off the profit and loss.",
    });
    out.push({
      topic: "inventory_method",
      question: "How should inventory be handled: keep the cost of each item and deduct it when the item sells, or count purchases as costs when they're bought? Which method fits this business?",
      currentSetting: "Inventory purchases are kept off the profit and loss until items sell. two pans doesn't pick a method or apply a gross receipts test on its own.",
    });
    out.push({
      topic: "marketplace_1099k",
      question: "Which marketplaces sent us a 1099-K this year, and how should each one tie to the sales we report?",
      currentSetting: "two pans doesn't assume a reporting threshold. The payouts report shows each marketplace's sales before fees next to what it paid out.",
    });
  }
  if (goods && personal !== false)
    out.push({
      topic: "personal_sales",
      question: "Some sales on these accounts are our own personal things. How should they be reported, especially when they appear on a 1099-K?",
      currentSetting: personal === null ? "Not answered yet in onboarding." : "Personal sales can be marked so they stay off the business's profit and loss and are listed for you.",
    });
  if (royalties)
    out.push({
      topic: "royalty_income",
      question: "Should royalties from books, designs or audio be reported as business income, and on which line? Was any foreign tax withheld from them?",
      currentSetting: "Recorded as business income when each royalty payment arrives.",
    });
  return out;
}

/**
 * Questions for a business that sells apps, software or digital products.
 * They ask; two pans never decides how any of this is reported.
 */
function appQuestions(channels: readonly string[]): PreparerQuestion[] {
  const out: PreparerQuestion[] = [];
  const stores = channels.includes("app_store") || channels.includes("reseller");
  // A card processor on the business's own site, or channels not answered yet.
  const direct = channels.length === 0 || channels.includes("card_processor");
  if (stores || channels.length === 0) {
    out.push({
      topic: "store_sales_gross",
      question: "Should app store and reseller sales be reported at what customers paid, with the store's commission as an expense, or at what the store paid out? Where does tax the store collected go?",
      currentSetting: "Recorded at what customers paid, with the commission as an expense. Tax the store collected and kept stays off the profit and loss. On a cash basis these sales count when the payout arrives.",
    });
    out.push({
      topic: "store_foreign_tax",
      question: "Did a store or reseller withhold any foreign tax from our payouts, and can we claim it?",
      currentSetting: "Anything a store kept beyond its commission is flagged on that month for review.",
    });
  }
  if (direct)
    out.push({
      topic: "digital_sales_tax",
      question: "Where are sales on our own site (downloads, licences, subscriptions) taxable, and do we need to register to collect tax anywhere?",
      currentSetting: "Mark each sale taxable or not when it's recorded; the sales tax report adds them up.",
    });
  if (channels.length === 0 || channels.includes("reseller"))
    out.push({
      topic: "reseller_forms",
      question: "Does our reseller send us a 1099-K or another form, and how should its payouts tie to the income we report?",
      currentSetting: "The payouts report shows each reseller's sales before its fees next to what it paid out.",
    });
  out.push({
    topic: "subscription_revenue",
    question: "When a customer pays for a year's subscription at once, do we report it all when it's paid, or over the year?",
    currentSetting: "On a cash basis it counts when the money comes in. On an accrual basis a subscription whose source gives its length counts a month at a time, and the rest is held as paid ahead.",
  });
  out.push({
    topic: "app_development_costs",
    question: "Are this year's app development costs (our own work, contractors, software and services) deducted now, or capitalized as research and development?",
    currentSetting: "Recorded as expenses in their categories. Nothing is capitalized on its own.",
  });
  out.push({
    topic: "app_equipment",
    question: "Should computers and test devices bought this year be deducted in full or depreciated?",
    currentSetting: "Recorded as expenses in their category.",
  });
  return out;
}
