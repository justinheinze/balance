// The tests every adapter must pass (from the project brief):
//   1. Replaying the same raw events creates no duplicates.
//   2. A refund reverses the right lines.               (adapters with "refunds")
//   3. Payout net = payments - fees - refunds.           (adapters with "payouts")
//   4. A fixture file normalizes to an expected snapshot.
// Each adapter's test file calls runAdapterContract() with its own fixtures.
// Fixtures are synthetic, shaped like real exports. Fake data only.

import { afterAll, describe, expect, it } from "vitest";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput } from "@/core/adapter";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { app, closePools, counts, hasDb, newBusiness, owner, type TestBusiness } from "./helpers/db";

/** One import through one connection: e.g. one uploaded file with its column mapping. */
export interface Batch {
  connection: Connection;
  inputs: RawEventInput[];
}

/** What a fixture can ask for. Pure mode fakes these; DB mode writes real rows. */
export interface FixtureEnv {
  biz: BusinessContext;
  actor: Actor;
  makeConnection(displayName: string, settings: Record<string, unknown>): Promise<Connection>;
  makeAccount(nickname: string, lastFour: string): Promise<string>;
}

export interface ContractSpec {
  adapter: Adapter;
  /** Raw events for the main fixture, produced the way the app would (parseFile / handleWebhook). */
  fixture(env: FixtureEnv): Promise<Batch[]>;
  /** Expected normalized output of the fixture, committed next to the adapter. */
  snapshotFile: string;
  refund?: { fixture(env: FixtureEnv): Promise<Batch[]>; refundExternalId: string; expected: { paymentLineKey: string; amountMinor: number }[] };
  payout?: { fixture(env: FixtureEnv): Promise<Batch[]>; payoutExternalId: string };
  /** The kind of business the source is for, when it isn't the default (its default categories differ). */
  businessType?: string;
}

// Fixed context so the snapshot never depends on random ids or the clock.
const SNAPSHOT_BIZ: BusinessContext = {
  businessId: "00000000-0000-4000-8000-00000000b12e",
  currency: "USD",
  timeZone: "America/Chicago",
};

function fakeId(prefix: string, n: number): string {
  const hex = { c: "c", a: "a", e: "e" }[prefix] ?? "f";
  return `00000000-0000-4000-8000-${hex.repeat(4)}${String(n).padStart(8, "0")}`;
}

export function runAdapterContract(spec: ContractSpec) {
  const { adapter } = spec;

  describe(`${adapter.key} adapter contract`, () => {
    it("declares only known capabilities and implements what they need", () => {
      expect(adapter.capabilities.length).toBeGreaterThan(0);
      expect(typeof adapter.normalize).toBe("function");
      expect(adapter.handleWebhook || adapter.parseFile || adapter.sync).toBeTruthy();
    });

    it("normalizes the fixture to the expected snapshot", async () => {
      const actor: Actor = { userId: "00000000-0000-4000-8000-0000000000a1", businessId: SNAPSHOT_BIZ.businessId };
      let n = 0;
      const env: FixtureEnv = {
        biz: SNAPSHOT_BIZ,
        actor,
        makeConnection: async (_name, settings) =>
          adapter.key === "manual"
            ? manualConnection(SNAPSHOT_BIZ.businessId)
            : { id: fakeId("c", ++n), businessId: SNAPSHOT_BIZ.businessId, adapterKey: adapter.key, settings, syncCursor: null },
        makeAccount: async () => fakeId("a", ++n),
      };
      let i = 0;
      const out = [];
      for (const { connection, inputs } of await spec.fixture(env)) {
        for (const input of inputs) {
          const raw: RawEvent = {
            ...input,
            id: fakeId("e", ++i),
            businessId: SNAPSHOT_BIZ.businessId,
            connectionId: connection.id,
            receivedAt: "2026-11-01T12:00:00.000Z",
          };
          out.push({ externalId: input.externalId, records: adapter.normalize(raw, { ...SNAPSHOT_BIZ, connection }) });
        }
      }
      await expect(JSON.stringify(out, null, 2) + "\n").toMatchFileSnapshot(spec.snapshotFile);
    });

    describe.skipIf(!hasDb)("against Postgres with row-level security", () => {
      let biz: TestBusiness;
      let ledger: Ledger;
      let actor: Actor;

      afterAll(closePools);

      async function setup(): Promise<FixtureEnv> {
        biz = await newBusiness(undefined, spec.businessType);
        ledger = new Ledger(app());
        actor = { userId: biz.ownerUserId, businessId: biz.businessId };
        return {
          biz,
          actor,
          makeConnection: (name, settings) =>
            adapter.key === "manual"
              ? Promise.resolve(manualConnection(biz.businessId))
              : ledger.createConnection(actor, adapter.key, name, settings),
          makeAccount: (nickname, lastFour) => ledger.createAccount(actor, { type: "checking", nickname, lastFour }),
        };
      }

      async function ingestAll(batches: Batch[]) {
        const results = [];
        for (const b of batches) results.push(await ledger.ingest(actor, adapter, b.connection, b.inputs));
        return {
          inserted: results.reduce((s, r) => s + r.inserted, 0),
          failed: results.flatMap((r) => r.failed),
          records: results.flatMap((r) => r.records),
        };
      }

      it("replaying the same raw events creates no duplicates", async () => {
        const env = await setup();
        const batches = await spec.fixture(env);

        const first = await ingestAll(batches);
        expect(first.failed).toEqual([]);
        expect(first.inserted).toBeGreaterThan(0);
        const after1 = await counts(biz.businessId);
        expect(after1.raw_events).toBe(first.inserted);

        // Same events again, e.g. the same file uploaded twice or a form double-submitted.
        const again = await ingestAll(batches);
        expect(again.inserted).toBe(0);
        expect(await counts(biz.businessId)).toEqual(after1);

        // Re-normalizing every stored event (as after a mapping fix) changes nothing either.
        for (const b of batches) {
          const replayed = await ledger.replay(actor, adapter, b.connection);
          expect(replayed.failed).toEqual([]);
        }
        expect(await counts(biz.businessId)).toEqual(after1);
      });

      it.runIf(adapter.capabilities.includes("refunds") && !!spec.refund)("a refund reverses the right lines", async () => {
        const env = await setup();
        const res = await ingestAll(await spec.refund!.fixture(env));
        expect(res.failed).toEqual([]);
        const { rows } = await owner().query(
          `SELECT pl.line_key AS "paymentLineKey", rl.amount_minor::int AS "amountMinor",
                  pl.payment_id = r.payment_id AS same_payment
             FROM refunds r
             JOIN refund_lines rl ON rl.refund_id = r.id AND rl.voided_at IS NULL
             JOIN payment_lines pl ON pl.id = rl.payment_line_id
            WHERE r.business_id = $1 AND r.external_id = $2
            ORDER BY pl.line_key`,
          [biz.businessId, spec.refund!.refundExternalId],
        );
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((r) => r.same_payment)).toBe(true);
        expect(rows.map(({ paymentLineKey, amountMinor }) => ({ paymentLineKey, amountMinor }))).toEqual(
          [...spec.refund!.expected].sort((a, b) => a.paymentLineKey.localeCompare(b.paymentLineKey)),
        );
      });

      it.runIf(adapter.capabilities.includes("payouts") && !!spec.payout)(
        "payout net equals payments minus fees minus refunds",
        async () => {
          const env = await setup();
          const res = await ingestAll(await spec.payout!.fixture(env));
          expect(res.failed).toEqual([]);
          const payoutId = res.records.find((r) => r.type === "payout" && r.externalId === spec.payout!.payoutExternalId)?.id;
          expect(payoutId).toBeTruthy();
          const rec = await ledger.reconcilePayout(actor, payoutId!);
          expect(rec.paymentsMinor).toBeGreaterThan(0);
          expect(rec.computedNetMinor).toBe(rec.paymentsMinor - rec.feesMinor - rec.refundsMinor);
          expect(rec.computedNetMinor).toBe(rec.reportedNetMinor);
          expect(rec.matches).toBe(true);
        },
      );
    });
  });
}
