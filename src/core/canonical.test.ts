import { describe, expect, it } from "vitest";
import { FeeDraft, PaymentDraft } from "./canonical";

// A store month for one product, as an app store adapter will send it: what
// customers paid (including the tax the store added) as sale lines plus a
// store_tax line, settled by one transfer from the store.
const storeMonth = {
  type: "payment" as const,
  externalId: "store-2026-11-app",
  occurredAt: "2026-11-29T00:00:00Z",
  grossMinor: 10_900,
  lines: [
    { key: "app", kind: "digital_sale" as const, amountMinor: 5_000 },
    { key: "iap", kind: "in_app_purchase" as const, amountMinor: 2_000 },
    { key: "subs", kind: "subscription" as const, amountMinor: 3_000 },
    { key: "tax", kind: "store_tax" as const, amountMinor: 900 },
  ],
  tenders: [{ key: "t", tender: "transfer" as const, amountMinor: 10_900 }],
};

describe("digital sales", () => {
  it("accepts a store month of app, in-app and subscription sales with the store's tax", () => {
    expect(PaymentDraft.safeParse(storeMonth).success).toBe(true);
  });

  it("lets a direct digital sale be marked taxable, but never the store's tax", () => {
    const taxed = { ...storeMonth, lines: storeMonth.lines.map((l) => (l.kind === "subscription" ? { ...l, taxable: true } : l)) };
    expect(PaymentDraft.safeParse(taxed).success).toBe(true);
    const wrong = { ...storeMonth, lines: storeMonth.lines.map((l) => (l.kind === "store_tax" ? { ...l, taxable: true } : l)) };
    expect(PaymentDraft.safeParse(wrong).success).toBe(false);
  });
});

describe("fee kinds", () => {
  const fee = { type: "fee" as const, externalId: "f1", occurredAt: "2026-11-29T00:00:00Z", amountMinor: 1_500 };
  it("is a processor fee unless the source says otherwise", () => {
    const parsed = FeeDraft.parse(fee);
    expect(parsed.kind ?? "processor").toBe("processor");
  });
  it("takes a store commission, a reseller fee or the store's tax", () => {
    for (const kind of ["store_commission", "reseller", "store_tax"] as const) expect(FeeDraft.parse({ ...fee, kind }).kind).toBe(kind);
    expect(FeeDraft.safeParse({ ...fee, kind: "tip" }).success).toBe(false);
  });
});
