import { describe, expect, it } from "vitest";
import path from "node:path";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import { manualAdapter } from "./index";
import entries from "./fixtures/entries.json";

async function submit(env: FixtureEnv, bodies: unknown[]) {
  const connection = await env.makeConnection("Manual entry", {});
  const inputs = [];
  for (const body of bodies) {
    inputs.push(
      ...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: env.actor.userId }, connection)),
    );
  }
  return [{ connection, inputs }];
}

runAdapterContract({
  adapter: manualAdapter,
  fixture: (env) => submit(env, entries),
  snapshotFile: path.join(__dirname, "fixtures", "entries.expected.json"),
  refund: {
    fixture: (env) => submit(env, [entries[0], entries[2]]),
    refundExternalId: "0b6f2a8e-5c1d-4f7a-9e3b-1a2c3d4e5f03",
    expected: [
      { paymentLineKey: "4", amountMinor: 2400 },
      { paymentLineKey: "5", amountMinor: 198 },
    ],
  },
});

describe("manual adapter input checks", () => {
  const conn = { id: null, businessId: "b", adapterKey: "manual", settings: {}, syncCursor: null };

  it("refuses a submission the app has not authenticated", async () => {
    await expect(manualAdapter.handleWebhook!({ headers: {}, body: entries[0] }, conn)).rejects.toThrow(/authenticated/);
  });

  it("refuses a payment whose tenders do not cover the lines", async () => {
    const bad = { ...entries[1], tenders: [{ tender: "cash", amountMinor: 100 }] };
    await expect(manualAdapter.handleWebhook!({ headers: {}, body: bad, authenticatedUserId: "u" }, conn)).rejects.toThrow();
  });

  it("refuses reserved redemption line kinds", async () => {
    const bad = { ...entries[1], lines: [{ kind: "gift_card_redemption", amountMinor: 10500 }] };
    await expect(manualAdapter.handleWebhook!({ headers: {}, body: bad, authenticatedUserId: "u" }, conn)).rejects.toThrow();
  });

  it("masks long digit runs in free text before anything is stored", async () => {
    const [raw] = await manualAdapter.handleWebhook!({ headers: {}, body: entries[4], authenticatedUserId: "u" }, conn);
    expect(JSON.stringify(raw!.payload)).not.toMatch(/\d{8,}/);
    expect(JSON.stringify(raw!.payload)).toContain("4567");
  });

  it("uses the form's entry id as the external id, so a double-submit is one record", async () => {
    const a = await manualAdapter.handleWebhook!({ headers: {}, body: entries[1], authenticatedUserId: "u" }, conn);
    const b = await manualAdapter.handleWebhook!({ headers: {}, body: entries[1], authenticatedUserId: "u" }, conn);
    expect(a[0]!.externalId).toBe(entries[1]!.entryId);
    expect(b).toEqual(a);
  });
});
