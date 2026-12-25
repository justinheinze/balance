// Which sources a business uses, decided by its onboarding answers.
//
// Onboarding asks how clients pay and how bank and card statements should
// come in. The answers pick the connections to offer (from whatever adapters
// are registered, so adding an adapter adds an option with no change here)
// and turn screens on or off. Nothing here names a platform; adapters are
// looked up by the job they declare in `setup.kind`.

import { z } from "zod";
import type { Adapter, SourceSetup } from "./adapter";

export const PAYMENT_CHANNELS = ["card_processor", "booking_platform", "cash", "check", "transfer", "app_store", "reseller", "marketplace"] as const;
export type PaymentChannel = (typeof PAYMENT_CHANNELS)[number];

export const CHANNEL_LABELS: Record<PaymentChannel, string> = {
  card_processor: "Cards, through a card reader or payment app",
  booking_platform: "Through my booking or scheduling software",
  cash: "Cash",
  check: "Checks",
  transfer: "Bank transfers or person-to-person payment apps",
  app_store: "Through an app store",
  reseller: "On my own site, through a reseller that handles the sales tax",
  marketplace: "Through online marketplaces",
};

/**
 * The ways to get paid that onboarding offers, by kind of business. Other
 * kinds of work the business also does add their ways, after the main ones.
 */
export function channelsFor(businessType: string | null | undefined, alsoDoes: readonly string[] = []): PaymentChannel[] {
  const own = (t: string | null | undefined): PaymentChannel[] => t === "software"
    ? ["app_store", "reseller", "card_processor", "transfer", "check"]
    : t === "marketplace"
      ? ["marketplace", "card_processor", "cash", "transfer"]
      : ["card_processor", "booking_platform", "cash", "check", "transfer"];
  const out = own(businessType);
  for (const t of alsoDoes) for (const c of own(t)) if (!out.includes(c)) out.push(c);
  return out;
}

/** A channel's label, worded for the kind of business. */
export function channelLabel(c: PaymentChannel, businessType: string | null | undefined): string {
  if (businessType === "software") {
    if (c === "card_processor") return "On my own site, through a payment processor";
    if (c === "transfer") return "Invoices paid by bank transfer";
  }
  if (businessType === "marketplace") {
    if (c === "card_processor") return "On my own site or at markets, through a payment processor or card reader";
    if (c === "cash") return "Cash, at markets or local pickups";
    if (c === "transfer") return "Person-to-person payment apps";
  }
  return CHANNEL_LABELS[c];
}

/** Store commission choices, in basis points. Not sure yet = UNSURE. */
export const STORE_COMMISSION_CHOICES = [
  { value: "1500", label: "15%, through a small business program or on subscriptions after the first year" },
  { value: "3000", label: "30%, the standard rate" },
] as const;
/** The rate a store starts with when the question is still open. */
export const DEFAULT_STORE_COMMISSION_BPS = 1500;

/** True for a connected store whose months are split with a commission rate kept on its connection. A store whose reports show its fees has none. */
export function usesCommissionRate(a: Adapter): boolean {
  return a.setup?.kind === "app_store" && (a.storeReports?.asks?.includes("commission") ?? true);
}

/** Channels where someone else collects for the business, pays the sales tax, and pays out the rest. */
export const SELLS_FOR_YOU: readonly PaymentChannel[] = ["app_store", "reseller", "marketplace"];
/** True when the business sells only through stores, resellers and marketplaces, which collect and pay the sales tax. */
export function onlyThroughStores(channels: readonly string[] | null | undefined): boolean {
  return !!channels && channels.length > 0 && channels.every((c) => (SELLS_FOR_YOU as readonly string[]).includes(c));
}

export const BANK_FEED_MODES = ["automatic", "statement_upload", "none"] as const;
export type BankFeedMode = (typeof BANK_FEED_MODES)[number];

export const BANK_FEED_LABELS: Record<BankFeedMode, string> = {
  automatic: "Connect my bank and card accounts so transactions come in on their own",
  statement_upload: "I'll download statement files and upload them",
  none: "Not now",
};

/** The value for "mine isn't listed": the business imports that system's export files instead. */
export const OTHER = "other";
/** The value for "not sure yet": nothing is set up, and the question stays open. */
export const UNSURE = "unsure";
/** "No" to bringing records over from another program. */
export const NONE = "none";

/** A program a history adapter can bring records in from, as onboarding lists it. */
export interface HistoryProgramOption {
  key: string;
  label: string;
  howToExport: string;
}

export function historyPrograms(adapters: Adapter[]): HistoryProgramOption[] {
  return adapters.flatMap((a) => (a.history?.programs ?? []).map((p) => ({ key: p.key, label: p.label, howToExport: p.howToExport })));
}

const adapterChoice = z.string().regex(/^[a-z][a-z0-9_-]*$/);

export const SourcesInput = z
  .object({
    paymentChannels: z.array(z.enum(PAYMENT_CHANNELS)).max(PAYMENT_CHANNELS.length),
    cardProcessor: adapterChoice.optional(),
    bookingPlatform: adapterChoice.optional(),
    bookingPlatformName: z.string().trim().max(60).optional(),
    // App stores picked (adapter keys or OTHER). UNSURE or nothing = not answered.
    appStores: z.array(adapterChoice).max(10).default([]),
    reseller: adapterChoice.optional(),
    resellerName: z.string().trim().max(60).optional(),
    storeCommission: z.enum(["1500", "3000", UNSURE]).default(UNSURE),
    // Marketplaces picked (adapter keys or OTHER). UNSURE or nothing = not answered.
    marketplaces: z.array(adapterChoice).max(20).default([]),
    bankFeedMode: z.enum([...BANK_FEED_MODES, UNSURE]),
    // A program key from a history adapter, OTHER, NONE or UNSURE.
    previousSoftware: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/).default(UNSURE),
  })
  .transform((v) => ({
    ...v,
    paymentChannels: [...new Set(v.paymentChannels)],
    // An answer only counts for a channel the business said it uses.
    cardProcessor: v.paymentChannels.includes("card_processor") ? v.cardProcessor ?? UNSURE : undefined,
    bookingPlatform: v.paymentChannels.includes("booking_platform") ? v.bookingPlatform ?? UNSURE : undefined,
    bookingPlatformName: v.paymentChannels.includes("booking_platform") && v.bookingPlatform === OTHER ? v.bookingPlatformName || undefined : undefined,
    appStores: v.paymentChannels.includes("app_store") ? [...new Set(v.appStores.filter((k) => k !== UNSURE))] : [],
    reseller: v.paymentChannels.includes("reseller") ? v.reseller ?? UNSURE : undefined,
    resellerName: v.paymentChannels.includes("reseller") && v.reseller === OTHER ? v.resellerName || undefined : undefined,
    storeCommission: v.paymentChannels.includes("app_store") ? v.storeCommission : UNSURE,
    marketplaces: v.paymentChannels.includes("marketplace") ? [...new Set(v.marketplaces.filter((k) => k !== UNSURE))] : [],
  }));
export type SourcesInput = z.output<typeof SourcesInput>;

/** The answers as stored on business_profiles (NULL = not answered). */
export interface SourcesProfile {
  payment_channels: string[] | null;
  card_processor_key: string | null;
  booking_platform_key: string | null;
  booking_platform_name: string | null;
  bank_feed_mode: BankFeedMode | null;
  previous_software?: string | null;
  app_store_keys?: string[] | null;
  reseller_key?: string | null;
  reseller_name?: string | null;
  store_commission_bps?: number | null;
  marketplace_keys?: string[] | null;
}

export function toProfileColumns(input: SourcesInput) {
  return {
    payment_channels: input.paymentChannels.length ? input.paymentChannels : null,
    card_processor_key: input.cardProcessor && input.cardProcessor !== UNSURE ? input.cardProcessor : null,
    booking_platform_key: input.bookingPlatform && input.bookingPlatform !== UNSURE ? input.bookingPlatform : null,
    booking_platform_name: input.bookingPlatformName ?? null,
    bank_feed_mode: input.bankFeedMode === UNSURE ? null : input.bankFeedMode,
    previous_software: input.previousSoftware === UNSURE ? null : input.previousSoftware,
    app_store_keys: input.appStores.length ? input.appStores : null,
    reseller_key: input.reseller && input.reseller !== UNSURE ? input.reseller : null,
    reseller_name: input.resellerName ?? null,
    store_commission_bps: input.storeCommission === UNSURE ? null : Number(input.storeCommission),
    marketplace_keys: input.marketplaces.length ? input.marketplaces : null,
  };
}

/** A connected source an adapter offers for one job, as onboarding lists it. */
export interface SourceOption {
  key: string;
  label: string;
  description: string;
  /** False until the server has the keys this source needs (see requiredEnv). */
  available: boolean;
}

export function sourceOptions(adapters: Adapter[], kind: SourceSetup["kind"], env: Record<string, string | undefined>): SourceOption[] {
  return adapters
    .filter((a) => a.setup?.kind === kind || (a.storeReports && (a.storeReports.kind ?? "app_store") === kind))
    .map((a) => ({
      key: a.key,
      label: a.displayName,
      description: a.setup?.kind === kind ? a.setup.description : a.storeReports!.description,
      // A store whose reports can be imported is always usable; connecting it needs the server's keys.
      available: a.setup?.kind === kind ? a.setup.requiredEnv.every((k) => Boolean(env[k])) || Boolean(a.storeReports) : true,
    }));
}

/** One step the business should take to get its data in, derived from the answers. */
export type PlannedSource =
  | { purpose: SourceSetup["kind"]; how: "connect"; adapterKey: string; label: string }
  | {
      purpose: "card_processor" | "booking_platform" | "bank_feed" | "history" | "app_store" | "reseller" | "marketplace"; how: "upload"; label: string; hint: string;
      /** The adapter that reads the files, when one does (a store's monthly reports). */
      adapterKey?: string;
    }
  | { purpose: "cash_and_checks" | "transfers"; how: "manual"; label: string; hint: string };

export interface SourcePlan {
  steps: PlannedSource[];
  /** Screens and features this business needs. Unanswered questions keep everything on. */
  features: {
    deposits: boolean; // processor payouts to reconcile
    bank: boolean; // bank and card lines
    connections: boolean; // anything to connect
    history: boolean; // records to bring over from another program
  };
  /** Questions still open, to show as a gentle reminder. */
  unanswered: ("payment_channels" | "card_processor" | "booking_platform" | "bank_feed_mode" | "app_store" | "reseller" | "marketplace")[];
}

export function planSources(p: SourcesProfile, adapters: Adapter[]): SourcePlan {
  const byKey = new Map(adapters.map((a) => [a.key, a]));
  const steps: PlannedSource[] = [];
  const unanswered: SourcePlan["unanswered"] = [];
  const channels = p.payment_channels;
  if (channels === null) unanswered.push("payment_channels");

  const processor = (purpose: "card_processor" | "booking_platform" | "reseller", key: string | null, name: string | null, what: string) => {
    const a = key ? byKey.get(key) : undefined;
    const reports = a?.storeReports && (a.storeReports.kind ?? "app_store") === purpose ? a.storeReports : undefined;
    if (a?.setup?.kind === purpose) steps.push({ purpose, how: "connect", adapterKey: a.key, label: a.displayName });
    if (a && reports)
      steps.push({ purpose: "reseller", how: "upload", adapterKey: a.key, label: `Payout reports from ${a.displayName}`, hint: reports.howToDownload });
    if (a?.setup?.kind === purpose || reports) return;
    if (key === OTHER)
      steps.push({
        purpose, how: "upload", label: name ? `${name} export files` : `${what} export files`,
        hint: `Download payments and deposits from ${name ?? `your ${what}`} as CSV and import them. Save the column mapping once and reuse it.`,
      });
    else if (key === null) unanswered.push(purpose);
  };

  if (channels?.includes("card_processor")) processor("card_processor", p.card_processor_key, null, "card processor");
  if (channels?.includes("booking_platform")) processor("booking_platform", p.booking_platform_key, p.booking_platform_name, "booking software");
  if (channels?.includes("app_store")) {
    const keys = p.app_store_keys ?? [];
    if (keys.length === 0) unanswered.push("app_store");
    for (const key of keys) {
      const a = byKey.get(key);
      if (a?.setup?.kind === "app_store") steps.push({ purpose: "app_store", how: "connect", adapterKey: a.key, label: a.displayName });
      if (a?.storeReports)
        steps.push({ purpose: "app_store", how: "upload", adapterKey: a.key, label: `Monthly reports from ${a.displayName}`, hint: a.storeReports.howToDownload });
      else if (!a && key === OTHER)
        steps.push({
          purpose: "app_store", how: "upload", label: "Store financial reports",
          hint: "Download each month's financial report from the store and import it. two pans matches it to the store's deposit.",
        });
    }
  }
  if (channels?.includes("reseller")) processor("reseller", p.reseller_key ?? null, p.reseller_name ?? null, "reseller");
  if (channels?.includes("marketplace")) {
    const keys = p.marketplace_keys ?? [];
    if (keys.length === 0) unanswered.push("marketplace");
    for (const key of keys) {
      const a = byKey.get(key);
      if (a?.setup?.kind === "marketplace") steps.push({ purpose: "marketplace", how: "connect", adapterKey: a.key, label: a.displayName });
      if (a?.storeReports && a.storeReports.kind === "marketplace")
        steps.push({ purpose: "marketplace", how: "upload", adapterKey: a.key, label: `Sales reports from ${a.displayName}`, hint: a.storeReports.howToDownload });
      else if (!a && key === OTHER)
        steps.push({
          purpose: "marketplace", how: "upload", label: "Marketplace sales reports",
          hint: "Download sales, fees and payouts from the marketplace as CSV and import them. Save the column mapping once and reuse it.",
        });
    }
  }
  if (channels?.includes("cash") || channels?.includes("check"))
    steps.push({ purpose: "cash_and_checks", how: "manual", label: "Cash and checks", hint: "Record them at the front desk with New payment." });
  const bankMode = p.bank_feed_mode;
  if (channels?.includes("transfer"))
    steps.push({
      purpose: "transfers", how: "manual", label: "Transfers and payment apps",
      hint: bankMode === "none"
        ? "Record each one with New payment, paid by transfer."
        : "They show up as money in on your bank lines. Mark each one as a client payment from the inbox.",
    });

  if (bankMode === null) unanswered.push("bank_feed_mode");
  if (bankMode === "automatic") {
    const feeds = adapters.filter((a) => a.setup?.kind === "bank_feed");
    for (const a of feeds) steps.push({ purpose: "bank_feed", how: "connect", adapterKey: a.key, label: a.displayName });
    if (feeds.length === 0)
      steps.push({ purpose: "bank_feed", how: "upload", label: "Bank and card statements", hint: "Download statements as CSV and import them." });
  } else if (bankMode === "statement_upload") {
    steps.push({ purpose: "bank_feed", how: "upload", label: "Bank and card statements", hint: "Download statements as CSV and import them." });
  }

  const previous = p.previous_software ?? null;
  if (previous && previous !== NONE) {
    const program = historyPrograms(adapters).find((h) => h.key === previous);
    steps.push(program
      ? { purpose: "history", how: "upload", label: `Your history from ${program.label}`, hint: program.howToExport }
      : { purpose: "history", how: "upload", label: "Your history from another program",
          hint: "Export QIF files from it if it can, or download OFX or QFX statement files from your bank. A spreadsheet can come in through Import a file as CSV." });
  }

  const takesProcessorPayments =
    channels === null || channels.some((c) => ["card_processor", "booking_platform", "app_store", "reseller", "marketplace"].includes(c));
  return {
    steps,
    features: {
      deposits: takesProcessorPayments,
      bank: bankMode !== "none",
      connections: steps.some((s) => s.how === "connect") || unanswered.length > 0,
      history: previous !== NONE,
    },
    unanswered,
  };
}
