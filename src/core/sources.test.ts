import { describe, expect, it } from "vitest";
import type { Adapter } from "./adapter";
import { planSources, SourcesInput, sourceOptions, toProfileColumns } from "./sources";

const fake = (key: string, kind?: "card_processor" | "booking_platform" | "bank_feed", env: string[] = []): Adapter =>
  ({ key, displayName: key.toUpperCase(), capabilities: ["payments"], setup: kind ? { kind, description: `${key} desc`, requiredEnv: env } : undefined } as unknown as Adapter);
const history = { ...fake("hist"), history: { programs: [{ key: "prog_a", label: "Program A", howToExport: "Export from Program A." }], fileTypes: [".x"] } } as unknown as Adapter;
const ADAPTERS = [fake("manual"), fake("csv"), fake("proc_a", "card_processor", ["PROC_A_KEY"]), fake("feed_a", "bank_feed"), history];
const blank = { payment_channels: null, card_processor_key: null, booking_platform_key: null, booking_platform_name: null, bank_feed_mode: null };

describe("source plan from onboarding answers", () => {
  it("lists only adapters for the job, and says which are ready", () => {
    expect(sourceOptions(ADAPTERS, "card_processor", {})).toEqual([{ key: "proc_a", label: "PROC_A", description: "proc_a desc", available: false }]);
    expect(sourceOptions(ADAPTERS, "card_processor", { PROC_A_KEY: "x" })[0]!.available).toBe(true);
    expect(sourceOptions(ADAPTERS, "booking_platform", {})).toEqual([]);
  });

  it("keeps every screen on while questions are unanswered", () => {
    const plan = planSources(blank, ADAPTERS);
    expect(plan.features).toEqual({ deposits: true, bank: true, connections: true, history: true });
    expect(plan.unanswered).toEqual(["payment_channels", "bank_feed_mode"]);
  });

  it("a cash-only business with no bank feed gets no deposit or bank screens", () => {
    const plan = planSources({ ...blank, payment_channels: ["cash", "check"], bank_feed_mode: "none" }, ADAPTERS);
    expect(plan.features).toEqual({ deposits: false, bank: false, connections: false, history: true });
    expect(plan.steps.map((s) => s.purpose)).toEqual(["cash_and_checks"]);
  });

  it("turns on the connections the answers name, and file imports for systems not supported yet", () => {
    const input = SourcesInput.parse({
      paymentChannels: ["card_processor", "booking_platform", "transfer"], cardProcessor: "proc_a",
      bookingPlatform: "other", bookingPlatformName: "Calm Desk", bankFeedMode: "automatic",
    });
    const plan = planSources(toProfileColumns(input), ADAPTERS);
    expect(plan.steps).toEqual([
      { purpose: "card_processor", how: "connect", adapterKey: "proc_a", label: "PROC_A" },
      expect.objectContaining({ purpose: "booking_platform", how: "upload", label: "Calm Desk export files" }),
      expect.objectContaining({ purpose: "transfers", how: "manual" }),
      { purpose: "bank_feed", how: "connect", adapterKey: "feed_a", label: "FEED_A" },
    ]);
    expect(plan.features).toEqual({ deposits: true, bank: true, connections: true, history: true });
  });

  it("ignores a processor answer for a channel the business doesn't use", () => {
    const input = SourcesInput.parse({ paymentChannels: ["cash"], cardProcessor: "proc_a", bankFeedMode: "statement_upload" });
    expect(toProfileColumns(input)).toMatchObject({ card_processor_key: null, bank_feed_mode: "statement_upload" });
  });

  it("an adapter key that isn't for that job is not connected", () => {
    const plan = planSources({ ...blank, payment_channels: ["card_processor"], card_processor_key: "feed_a", bank_feed_mode: "none" }, ADAPTERS);
    expect(plan.steps).toEqual([]);
  });

  it("adds a history step for a business bringing records from another program", () => {
    const input = SourcesInput.parse({ paymentChannels: ["cash"], bankFeedMode: "none", previousSoftware: "prog_a" });
    const plan = planSources(toProfileColumns(input), ADAPTERS);
    expect(plan.steps.at(-1)).toEqual({ purpose: "history", how: "upload", label: "Your history from Program A", hint: "Export from Program A." });
    expect(plan.features.history).toBe(true);
    const other = planSources({ ...blank, previous_software: "other" }, ADAPTERS);
    expect(other.steps.at(-1)).toMatchObject({ purpose: "history", label: "Your history from another program" });
  });

  it("starting fresh turns the history import off, and not answering keeps it on without a step", () => {
    const none = planSources({ ...blank, previous_software: "none" }, ADAPTERS);
    expect(none.features.history).toBe(false);
    expect(none.steps.some((s) => s.purpose === "history")).toBe(false);
    const unanswered = planSources(toProfileColumns(SourcesInput.parse({ paymentChannels: [], bankFeedMode: "unsure" })), ADAPTERS);
    expect(unanswered.features.history).toBe(true);
    expect(unanswered.steps.some((s) => s.purpose === "history")).toBe(false);
  });
});
