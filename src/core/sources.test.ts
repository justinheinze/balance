import { describe, expect, it } from "vitest";
import type { Adapter } from "./adapter";
import { channelsFor, planSources, SourcesInput, sourceOptions, toProfileColumns, usesCommissionRate } from "./sources";

const fake = (key: string, kind?: "card_processor" | "booking_platform" | "bank_feed" | "app_store" | "reseller", env: string[] = []): Adapter =>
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

  it("knows which connected sources use a commission rate", () => {
    const store = (asks?: string[]) => ({ ...fake("store_a", "app_store"), storeReports: { asks } } as unknown as Adapter);
    expect(usesCommissionRate(fake("store_a", "app_store"))).toBe(true);
    expect(usesCommissionRate(store())).toBe(true);
    expect(usesCommissionRate(store(["commission"]))).toBe(true);
    expect(usesCommissionRate(store([]))).toBe(false); // its reports show the fees
    expect(usesCommissionRate(fake("proc_a", "card_processor"))).toBe(false);
    expect(usesCommissionRate(fake("csv"))).toBe(false);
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

describe("app business sources", () => {
  const STORES = [...ADAPTERS, fake("store_a", "app_store"), fake("resell_a", "reseller")];

  it("connects the stores and reseller picked, imports reports for an unlisted store, and keeps the commission", () => {
    const input = SourcesInput.parse({
      paymentChannels: ["app_store", "reseller"], appStores: ["store_a", "other", "unsure"], reseller: "resell_a",
      storeCommission: "1500", bankFeedMode: "automatic",
    });
    const cols = toProfileColumns(input);
    expect(cols).toMatchObject({ app_store_keys: ["store_a", "other"], reseller_key: "resell_a", store_commission_bps: 1500 });
    const plan = planSources(cols, STORES);
    expect(plan.steps.slice(0, 3)).toEqual([
      { purpose: "app_store", how: "connect", adapterKey: "store_a", label: "STORE_A" },
      expect.objectContaining({ purpose: "app_store", how: "upload", label: "Store financial reports" }),
      { purpose: "reseller", how: "connect", adapterKey: "resell_a", label: "RESELL_A" },
    ]);
    // Stores and resellers pay out, so deposits are on.
    expect(plan.features.deposits).toBe(true);
  });

  it("offers a store whose monthly reports can be imported, and plans an upload step for it", () => {
    const reports = { ...fake("store_r"), storeReports: { description: "Import its reports.", howToDownload: "Download the month.", fileTypes: [".txt"] } } as unknown as Adapter;
    expect(sourceOptions([...STORES, reports], "app_store", {})).toEqual([
      { key: "store_a", label: "STORE_A", description: "store_a desc", available: true },
      { key: "store_r", label: "STORE_R", description: "Import its reports.", available: true },
    ]);
    const plan = planSources({ ...blank, payment_channels: ["app_store"], app_store_keys: ["store_r"], bank_feed_mode: "none" }, [...STORES, reports]);
    expect(plan.steps).toEqual([
      { purpose: "app_store", how: "upload", adapterKey: "store_r", label: "Monthly reports from STORE_R", hint: "Download the month." },
    ]);
  });

  it("drops store answers for a business that doesn't sell through stores, and flags stores not picked yet", () => {
    const input = SourcesInput.parse({ paymentChannels: ["card_processor"], appStores: ["store_a"], storeCommission: "3000", reseller: "resell_a", bankFeedMode: "none" });
    expect(toProfileColumns(input)).toMatchObject({ app_store_keys: null, reseller_key: null, store_commission_bps: null });
    const open = planSources({ ...blank, payment_channels: ["app_store"], bank_feed_mode: "none" }, STORES);
    expect(open.unanswered).toContain("app_store");
  });
});

describe("ways to get paid for several kinds of work", () => {
  it("adds the other kinds' channels after the main ones", () => {
    expect(channelsFor("creative", ["software"])).toEqual(["card_processor", "booking_platform", "cash", "check", "transfer", "app_store", "reseller"]);
    expect(channelsFor("software")).toEqual(["app_store", "reseller", "card_processor", "transfer", "check"]);
  });
});

describe("marketplaces", () => {
  const market = (key: string) => ({
    ...fake(key), storeReports: { kind: "marketplace", description: `${key} reports`, howToDownload: `Download from ${key}.`, fileTypes: [".csv"] },
  } as unknown as Adapter);

  it("keeps the marketplaces picked and plans an upload for each, with CSV import for an unlisted one", () => {
    const input = SourcesInput.parse({ paymentChannels: ["marketplace"], marketplaces: ["shop_a", "other", "unsure"], bankFeedMode: "none" });
    const cols = toProfileColumns(input);
    expect(cols.marketplace_keys).toEqual(["shop_a", "other"]);
    const plan = planSources({ ...blank, ...cols }, [market("shop_a")]);
    expect(plan.steps).toEqual([
      { purpose: "marketplace", how: "upload", adapterKey: "shop_a", label: "Sales reports from SHOP_A", hint: "Download from shop_a." },
      expect.objectContaining({ purpose: "marketplace", how: "upload", label: "Marketplace sales reports" }),
    ]);
    expect(plan.features.deposits).toBe(true);
    expect(sourceOptions([market("shop_a"), fake("store_a", "app_store")], "marketplace", {})).toEqual([
      { key: "shop_a", label: "SHOP_A", description: "shop_a reports", available: true },
    ]);
  });

  it("drops marketplace answers for a business that doesn't sell there, and flags none picked", () => {
    expect(toProfileColumns(SourcesInput.parse({ paymentChannels: ["cash"], marketplaces: ["shop_a"], bankFeedMode: "none" })).marketplace_keys).toBeNull();
    expect(planSources({ ...blank, payment_channels: ["marketplace"], bank_feed_mode: "none" }, []).unanswered).toContain("marketplace");
  });

  it("offers marketplace ways to get paid", () => {
    expect(channelsFor("marketplace")).toEqual(["marketplace", "card_processor", "cash", "transfer"]);
    expect(channelsFor("software", ["marketplace"])).toEqual(["app_store", "reseller", "card_processor", "transfer", "check", "marketplace", "cash"]);
  });
});
