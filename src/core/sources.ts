// Which sources a business uses, decided by its onboarding answers.
//
// Onboarding asks how clients pay and how bank and card statements should
// come in. The answers pick the connections to offer (from whatever adapters
// are registered, so adding an adapter adds an option with no change here)
// and turn screens on or off. Nothing here names a platform; adapters are
// looked up by the job they declare in `setup.kind`.

import { z } from "zod";
import type { Adapter, SourceSetup } from "./adapter";

export const PAYMENT_CHANNELS = ["card_processor", "booking_platform", "cash", "check", "transfer"] as const;
export type PaymentChannel = (typeof PAYMENT_CHANNELS)[number];

export const CHANNEL_LABELS: Record<PaymentChannel, string> = {
  card_processor: "Cards, through a card reader or payment app",
  booking_platform: "Through my booking or scheduling software",
  cash: "Cash",
  check: "Checks",
  transfer: "Bank transfers or person-to-person payment apps",
};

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
}

export function toProfileColumns(input: SourcesInput) {
  return {
    payment_channels: input.paymentChannels.length ? input.paymentChannels : null,
    card_processor_key: input.cardProcessor && input.cardProcessor !== UNSURE ? input.cardProcessor : null,
    booking_platform_key: input.bookingPlatform && input.bookingPlatform !== UNSURE ? input.bookingPlatform : null,
    booking_platform_name: input.bookingPlatformName ?? null,
    bank_feed_mode: input.bankFeedMode === UNSURE ? null : input.bankFeedMode,
    previous_software: input.previousSoftware === UNSURE ? null : input.previousSoftware,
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
    .filter((a) => a.setup?.kind === kind)
    .map((a) => ({
      key: a.key,
      label: a.displayName,
      description: a.setup!.description,
      available: a.setup!.requiredEnv.every((k) => Boolean(env[k])),
    }));
}

/** One step the business should take to get its data in, derived from the answers. */
export type PlannedSource =
  | { purpose: SourceSetup["kind"]; how: "connect"; adapterKey: string; label: string }
  | { purpose: "card_processor" | "booking_platform" | "bank_feed" | "history"; how: "upload"; label: string; hint: string }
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
  unanswered: ("payment_channels" | "card_processor" | "booking_platform" | "bank_feed_mode")[];
}

export function planSources(p: SourcesProfile, adapters: Adapter[]): SourcePlan {
  const byKey = new Map(adapters.map((a) => [a.key, a]));
  const steps: PlannedSource[] = [];
  const unanswered: SourcePlan["unanswered"] = [];
  const channels = p.payment_channels;
  if (channels === null) unanswered.push("payment_channels");

  const processor = (purpose: "card_processor" | "booking_platform", key: string | null, name: string | null, what: string) => {
    const a = key ? byKey.get(key) : undefined;
    if (a?.setup?.kind === purpose) steps.push({ purpose, how: "connect", adapterKey: a.key, label: a.displayName });
    else if (key === OTHER)
      steps.push({
        purpose, how: "upload", label: name ? `${name} export files` : `${what} export files`,
        hint: `Download payments and deposits from ${name ?? `your ${what}`} as CSV and import them. Save the column mapping once and reuse it.`,
      });
    else if (key === null) unanswered.push(purpose);
  };

  if (channels?.includes("card_processor")) processor("card_processor", p.card_processor_key, null, "card processor");
  if (channels?.includes("booking_platform")) processor("booking_platform", p.booking_platform_key, p.booking_platform_name, "booking software");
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
    channels === null || channels.includes("card_processor") || channels.includes("booking_platform");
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
