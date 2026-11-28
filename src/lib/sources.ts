import "server-only";
import { listAdapters } from "@/adapters/registry";
import { historyPrograms, planSources, sourceOptions, SourcesInput, type HistoryProgramOption, type SourceOption, type SourcesProfile } from "@/core/sources";

export interface SourceChoices {
  cardProcessors: SourceOption[];
  bookingPlatforms: SourceOption[];
  bankFeeds: SourceOption[];
  historyPrograms: HistoryProgramOption[];
}

/** The sources this server offers, by job, read from the adapter registry. */
export function sourceChoices(): SourceChoices {
  const adapters = listAdapters();
  return {
    cardProcessors: sourceOptions(adapters, "card_processor", process.env),
    bookingPlatforms: sourceOptions(adapters, "booking_platform", process.env),
    bankFeeds: sourceOptions(adapters, "bank_feed", process.env),
    historyPrograms: historyPrograms(adapters),
  };
}

const UNANSWERED: SourcesProfile = {
  payment_channels: null, card_processor_key: null, booking_platform_key: null, booking_platform_name: null, bank_feed_mode: null, previous_software: null,
};

/** The plan for a business; a missing profile row counts as every question unanswered. */
export function planFor(profile: SourcesProfile | undefined) {
  return planSources(profile ?? UNANSWERED, listAdapters());
}

/** Reads the "how money comes in" questions from a submitted form. */
export function parseSourcesForm(form: FormData) {
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v !== "" ? v : undefined;
  };
  return SourcesInput.safeParse({
    paymentChannels: form.getAll("sources.paymentChannels").map(String),
    cardProcessor: str("sources.cardProcessor"),
    bookingPlatform: str("sources.bookingPlatform"),
    bookingPlatformName: str("sources.bookingPlatformName"),
    bankFeedMode: str("sources.bankFeedMode") ?? "unsure",
    previousSoftware: str("sources.previousSoftware") ?? "unsure",
  });
}

export const PROFILE_SOURCE_COLUMNS = "payment_channels, card_processor_key, booking_platform_key, booking_platform_name, bank_feed_mode, previous_software";
