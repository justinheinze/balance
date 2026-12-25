// The pipeline after the adapter: store raw events, normalize, and write
// canonical records. Platform-agnostic: it only sees the Adapter interface
// and canonical drafts.
//
// Every call runs in one transaction as the signed-in user, with
// app.user_id / app.business_id set for that transaction only, so Postgres
// row-level security applies to everything here. Each raw event gets its own
// savepoint: one bad row is reported and skipped, the rest still import, and
// the bad row's raw event is kept so it can be replayed after a fix.

import { atOnce, sendsAhead, together, type Statement } from "./ahead";
import { asReadOnly } from "./billing";
import { asBooksLocked } from "./books-lock";
import type pg from "pg";
import type { Adapter, BusinessContext, Connection, RawEvent, RawEventInput } from "./adapter";
import {
  CanonicalRecord, type BankTransactionDraft, type ExpenseDraft, type FeeDraft, type GiftCardDraft, type PartyDraft,
  type PaymentDraft, type PayoutDraft, type RefundDraft,
} from "./canonical";

export interface Actor {
  userId: string;
  businessId: string;
}

export interface IngestResult {
  inserted: number; // new raw events stored
  duplicates: number; // identical raw events already stored (no-op)
  retried: number; // identical raw events stored earlier that had failed to normalize, tried again
  failed: { externalId: string; error: string }[];
  records: { type: CanonicalRecord["type"]; externalId: string; id: string }[];
}

export interface PayoutReconciliation {
  payoutId: string;
  reportedNetMinor: number;
  paymentsMinor: number;
  feesMinor: number;
  refundsMinor: number;
  computedNetMinor: number;
  matches: boolean;
}

/** The built-in manual entry connection, which has no database row. */
export function manualConnection(businessId: string): Connection {
  return { id: null, businessId, adapterKey: "manual", settings: {}, syncCursor: null };
}

type Db = pg.PoolClient;

/**
 * One step of writing a record. Most are a statement that needs no answer
 * from an earlier one. `rows` reads what the statement returned once the
 * record is known to be written; `run` is for the rare step that has to see
 * earlier answers before it can go on.
 */
type Step =
  | (Statement & { rows?: (rows: Record<string, unknown>[]) => void; run?: undefined })
  | { run: (db: Db) => Promise<void> };

/** Collects a statement's values and hands out their placeholders. */
class Values {
  readonly list: unknown[] = [];
  add(value: unknown): string {
    this.list.push(value);
    return `$${this.list.length}`;
  }
}
/** A piece of SQL that looks something up where it is used, adding its own values. */
type Lookup = (v: Values) => string;
const statement = (build: (v: Values) => string): Statement => {
  const v = new Values();
  const text = build(v);
  return { text, values: v.list };
};
/** A column's value: a plain value, or a lookup made inside the statement. */
const place = (v: Values, value: unknown): string => (typeof value === "function" ? (value as Lookup)(v) : v.add(value));

/** How many raw events are stored, and then written, before their answers are read. */
const BURST = 64;

/**
 * Opens a transaction and sets who is asking, as one statement batch. The
 * values are written into the SQL, so they must be ids and nothing else.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function beginAs(userId: string, businessId?: string, readOnly = false, billingTrialDays?: number): string {
  for (const id of [userId, businessId]) if (id !== undefined && !UUID.test(id)) throw new Error("Not an id");
  const begin = readOnly ? "BEGIN READ ONLY" : "BEGIN";
  if (businessId === undefined) return `${begin}; SELECT set_config('app.user_id', '${userId}', true)`;
  // With billing on, the database is asked in the same trip whether this
  // business is read-only for now, and makes the transaction read-only if so
  // (app.billing_gate, migration 0046). A transaction opened read-only has nothing to gate.
  let gate = "";
  if (billingTrialDays !== undefined && !readOnly) {
    if (!Number.isInteger(billingTrialDays) || billingTrialDays < 0 || billingTrialDays > 3650) throw new Error("Not a number of days");
    gate = `, app.billing_gate('${businessId}', ${billingTrialDays})`;
  }
  return `${begin}; SELECT set_config('app.user_id', '${userId}', true), set_config('app.business_id', '${businessId}', true)${gate}`;
}
const RECORD_TABLE = {
  party: "parties", gift_card: "gift_cards", payment: "payments", refund: "refunds", fee: "fees", payout: "payouts",
  expense: "expenses", bank_transaction: "bank_transactions",
} as const;

export class Ledger {
  /**
   * onWrite is told the business whenever a transaction changed anything, so
   * whoever keeps answers about that business (src/lib/kept.ts) can drop them.
   * billingTrialDays is set only by a host that charges for its copy
   * (src/core/billing.ts): every transaction then asks the database whether
   * the business is read-only for now.
   */
  constructor(private readonly pool: pg.Pool, private readonly opts: { onWrite?: (businessId: string) => void; billingTrialDays?: number } = {}) {}

  /** Runs fn in a transaction with the actor's RLS context. */
  async tx<T>(actor: Actor, fn: (db: Db) => Promise<T>): Promise<T> {
    return (await this.txInfo(actor, fn)).out;
  }

  /** tx, and whether the transaction changed anything in the database. */
  async txInfo<T>(actor: Actor, fn: (db: Db) => Promise<T>): Promise<{ out: T; wrote: boolean }> {
    const db = await this.pool.connect();
    try {
      // One trip to the database, not two: every screen opens several of these.
      await db.query(beginAs(actor.userId, actor.businessId, false, this.opts.billingTrialDays));
      const out = await fn(db);
      // The database says whether this transaction changed anything (it only
      // hands out a transaction number on the first change), in the same trip as the commit.
      let wrote = false;
      try {
        const done = (await db.query("SELECT txid_current_if_assigned() IS NOT NULL AS wrote; COMMIT")) as unknown as pg.QueryResult[];
        wrote = Boolean(done[0]?.rows[0]?.wrote);
      } catch (e) {
        // fn caught a failed statement itself: the transaction is already
        // lost, and committing it only ends it, as it always has. Nothing was written.
        if ((e as { code?: string }).code !== "25P02") throw e;
        await db.query("COMMIT");
      }
      if (wrote) this.opts.onWrite?.(actor.businessId);
      return { out, wrote };
    } catch (e) {
      await db.query("ROLLBACK").catch(() => {});
      // An entry dated in a locked period, or a business that is read-only
      // until it is paid for: named errors, so screens can say so.
      throw this.opts.billingTrialDays === undefined ? asBooksLocked(e) : asReadOnly(asBooksLocked(e));
    } finally {
      db.release();
    }
  }

  /**
   * Asks the database fixed questions as the actor, in one transaction and,
   * on a connection that sends ahead, one trip: the opening, the questions and
   * the close all go out together. Only for plain reads that are written down
   * before anything is sent: the transaction is opened read-only, so the
   * database refuses anything else. Nothing here waits to hear that the
   * transaction opened, which is safe only because a read that somehow ran
   * outside it has no user set, so row-level security shows it nothing; the
   * failure to open is then what is thrown. Anything that saves, or decides
   * its next statement from an answer, belongs in tx().
   */
  async ask(actor: { userId: string; businessId?: string }, questions: Statement[]): Promise<pg.QueryResult[]> {
    const db = await this.pool.connect();
    try {
      if (!sendsAhead(db)) {
        await db.query(beginAs(actor.userId, actor.businessId, true));
        const answers = await together(db, questions);
        await db.query("COMMIT");
        return answers;
      }
      const [opened, ...rest] = await Promise.allSettled([
        db.query(beginAs(actor.userId, actor.businessId, true)),
        ...questions.map((q) => db.query(q.text, q.values)),
        db.query("COMMIT"),
      ]);
      // The first failure is the cause; what follows it only says the transaction was already lost.
      for (const a of [opened, ...rest]) if (a.status === "rejected") throw a.reason;
      return rest.slice(0, -1).map((a) => (a as PromiseFulfilledResult<pg.QueryResult>).value);
    } catch (e) {
      await db.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      db.release();
    }
  }

  async businessContext(db: Db, actor: Actor): Promise<BusinessContext> {
    const { rows } = await db.query("SELECT currency, time_zone FROM businesses WHERE id = $1", [actor.businessId]);
    if (!rows[0]) throw new Error("Business not found or not a member");
    return { businessId: actor.businessId, currency: rows[0].currency, timeZone: rows[0].time_zone };
  }

  async createConnection(actor: Actor, adapterKey: string, displayName: string, settings: Record<string, unknown>): Promise<Connection> {
    return this.tx(actor, async (db) => {
      const { rows } = await db.query(
        `INSERT INTO connections (business_id, adapter_key, display_name, settings)
         VALUES ($1, $2, $3, $4) RETURNING id, settings, sync_cursor`,
        [actor.businessId, adapterKey, displayName, settings],
      );
      return { id: rows[0].id, businessId: actor.businessId, adapterKey, settings: rows[0].settings, syncCursor: rows[0].sync_cursor };
    });
  }

  async createAccount(actor: Actor, a: { type: string; nickname: string; lastFour?: string }): Promise<string> {
    return this.tx(actor, async (db) => {
      const { rows } = await db.query(
        `INSERT INTO accounts (business_id, type, nickname, last_four, currency)
         SELECT $1, $2, $3, $4, currency FROM businesses WHERE id = $1 RETURNING id`,
        [actor.businessId, a.type, a.nickname, a.lastFour ?? null],
      );
      return rows[0].id;
    });
  }

  /** Stores raw events and normalizes the new ones. */
  async ingest(actor: Actor, adapter: Adapter, connection: Connection, inputs: RawEventInput[]): Promise<IngestResult> {
    return this.tx(actor, (db) => this.ingestIn(db, actor, adapter, connection, inputs));
  }

  /** ingest() inside a transaction the caller already opened with tx(). */
  async ingestIn(db: Db, actor: Actor, adapter: Adapter, connection: Connection, inputs: RawEventInput[]): Promise<IngestResult> {
    const result: IngestResult = { inserted: 0, duplicates: 0, retried: 0, failed: [], records: [] };
    let ctx: (BusinessContext & { connection: Connection }) | undefined;
    for (let from = 0; from < inputs.length || !ctx; ) {
      // A batch ends before an event whose fate could hang on an earlier one
      // in it: the same record again, or one it must not replace. Each batch
      // is stored and normalized before the next is looked at, so those see
      // exactly what they saw when events went in one at a time.
      const inBatch = new Set<string>();
      let upTo = from;
      for (; upTo < inputs.length && upTo - from < BURST; upTo++) {
        const input = inputs[upTo]!;
        if (inBatch.has(`${input.source}\n${input.externalId}`) || input.skipIfStored?.some((id) => inBatch.has(`${input.source}\n${id}`))) break;
        inBatch.add(`${input.source}\n${input.externalId}`);
      }
      const store = () => this.storeRaw(db, actor, connection, inputs.slice(from, upTo), result);
      // The business's currency and time zone are asked for along with the first batch.
      const [context, raws] = ctx ? [ctx, await store()] : await atOnce(db, [async () => ({ ...(await this.businessContext(db, actor)), connection }), store]);
      ctx = context;
      await this.normalizeAll(db, adapter, raws, ctx, result);
      from = upTo;
    }
    return result;
  }

  /**
   * Re-normalizes the latest stored version of every record from this
   * connection, e.g. after a mapping fix. Idempotent.
   */
  async replay(actor: Actor, adapter: Adapter, connection: Connection): Promise<IngestResult> {
    return this.tx(actor, async (db) => {
      const ctx = { ...(await this.businessContext(db, actor)), connection };
      const { rows } = await db.query(
        `SELECT DISTINCT ON (source, external_id) id, source, external_id, payload, received_at
           FROM raw_events
          WHERE business_id = $1
            AND (connection_id = $2 OR ($2::uuid IS NULL AND connection_id IS NULL AND source = $3))
          ORDER BY source, external_id, received_at DESC`,
        [actor.businessId, connection.id, adapter.key],
      );
      const result: IngestResult = { inserted: 0, duplicates: 0, retried: 0, failed: [], records: [] };
      const raws: RawEvent[] = rows.map((r) => ({
        id: r.id, source: r.source, externalId: r.external_id, payload: r.payload, businessId: actor.businessId,
        connectionId: connection.id, receivedAt: r.received_at.toISOString(),
      }));
      await this.normalizeAll(db, adapter, raws, ctx, result);
      return result;
    });
  }

  async reconcilePayout(actor: Actor, payoutId: string): Promise<PayoutReconciliation> {
    return this.tx(actor, async (db) => {
      const { rows } = await db.query(
        `SELECT p.net_minor::bigint AS reported,
                coalesce((SELECT sum(pm.gross_minor) FROM payout_items i JOIN payments pm ON pm.id = i.payment_id
                           WHERE i.payout_id = p.id AND pm.voided_at IS NULL), 0)::bigint AS payments,
                coalesce((SELECT sum(f.amount_minor) FROM payout_items i JOIN fees f ON f.id = i.fee_id
                           WHERE i.payout_id = p.id AND f.voided_at IS NULL), 0)::bigint AS fees,
                coalesce((SELECT sum(r.amount_minor) FROM payout_items i JOIN refunds r ON r.id = i.refund_id
                           WHERE i.payout_id = p.id AND r.voided_at IS NULL), 0)::bigint AS refunds
           FROM payouts p WHERE p.id = $1`,
        [payoutId],
      );
      if (!rows[0]) throw new Error("Payout not found");
      const n = (v: string) => Number(v);
      const computed = n(rows[0].payments) - n(rows[0].fees) - n(rows[0].refunds);
      return {
        payoutId,
        reportedNetMinor: n(rows[0].reported),
        paymentsMinor: n(rows[0].payments),
        feesMinor: n(rows[0].fees),
        refundsMinor: n(rows[0].refunds),
        computedNetMinor: computed,
        matches: computed === n(rows[0].reported),
      };
    });
  }

  // -------------------------------------------------------------------------

  /** Stores the raw events of one batch, and returns the ones that still need normalizing. */
  private async storeRaw(db: Db, actor: Actor, connection: Connection, inputs: RawEventInput[], result: IngestResult): Promise<RawEvent[]> {
    const ask: Statement[] = [];
    const asked = inputs.map((input) => {
      const payload = JSON.stringify(input.payload);
      const row = [actor.businessId, connection.id, input.source, input.externalId, payload, actor.userId];
      const at: { skipped?: number; stored: number; stuck: number } = { stored: 0, stuck: 0 };
      if (input.skipIfStored?.length) {
        const skip = [...input.skipIfStored];
        at.skipped = ask.push({
          text: "SELECT 1 FROM raw_events WHERE business_id = $1 AND source = $2 AND external_id = ANY($3) LIMIT 1",
          values: [actor.businessId, input.source, skip],
        }) - 1;
        // Not stored when one of the records it must not replace is already here.
        at.stored = ask.push({
          text: `INSERT INTO raw_events (business_id, connection_id, source, external_id, payload, received_by)
                 SELECT $1, $2, $3, $4, $5, $6
                  WHERE NOT EXISTS (SELECT 1 FROM raw_events WHERE business_id = $1 AND source = $3 AND external_id = ANY($7))
                 ON CONFLICT (business_id, source, external_id, payload_hash) DO NOTHING
                 RETURNING id, received_at`,
          values: [...row, skip],
        }) - 1;
      } else {
        at.stored = ask.push({
          text: `INSERT INTO raw_events (business_id, connection_id, source, external_id, payload, received_by)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (business_id, source, external_id, payload_hash) DO NOTHING
                 RETURNING id, received_at`,
          values: row,
        }) - 1;
      }
      // Already stored: if that copy never normalized (say the mapping or a
      // category was wrong at the time), it is tried again instead of skipped.
      at.stuck = ask.push({
        text: `SELECT id, received_at FROM raw_events
                WHERE business_id = $1 AND source = $2 AND external_id = $3 AND payload = $4::jsonb AND normalized_at IS NULL
                LIMIT 1`,
        values: [actor.businessId, input.source, input.externalId, payload],
      }) - 1;
      return at;
    });
    const answers = await together(db, ask);
    const raws: RawEvent[] = [];
    inputs.forEach((input, n) => {
      const at = asked[n]!;
      const skipped = at.skipped !== undefined && answers[at.skipped]!.rows.length > 0;
      const stored = answers[at.stored]!.rows[0];
      const row = skipped ? undefined : (stored ?? answers[at.stuck]!.rows[0]);
      if (!row) return void result.duplicates++;
      if (stored) result.inserted++;
      else result.retried++;
      raws.push({ ...input, id: row.id, businessId: actor.businessId, connectionId: connection.id, receivedAt: row.received_at.toISOString() });
    });
    return raws;
  }

  /**
   * Normalizes raw events in order, each inside its own savepoint. On a
   * connection that sends ahead, a run of events goes out before any answer
   * is read. When one of them fails, everything sent behind it was refused by
   * the database, so the failed one is undone and noted and the work picks up
   * at the event after it, sending less ahead for a while.
   */
  private async normalizeAll(db: Db, adapter: Adapter, raws: RawEvent[], ctx: BusinessContext & { connection: Connection }, result: IngestResult) {
    const ahead = sendsAhead(db);
    let size = ahead ? BURST : 1;
    for (let at = 0; at < raws.length; ) {
      const { settled, failed } = await this.normalizeRun(db, adapter, raws.slice(at, at + size), ctx, result);
      at += settled;
      if (ahead) size = failed ? Math.max(1, size >> 1) : Math.min(BURST, size * 2);
    }
  }

  /**
   * Normalizes a run of raw events, up to and including the first that fails.
   * Says how many were settled, written or failed, and whether one failed.
   */
  private async normalizeRun(
    db: Db, adapter: Adapter, raws: RawEvent[], ctx: BusinessContext & { connection: Connection }, result: IngestResult,
  ): Promise<{ settled: number; failed: boolean }> {
    const ahead = sendsAhead(db);
    type Answer = { rows: Record<string, unknown>[] } | { error: unknown };
    const sent: { event: number; answer: Promise<Answer>; rows?: (rows: Record<string, unknown>[]) => void; mustWork?: boolean }[] = [];
    let read = 0;
    // The first statement that failed, in the order they were sent. mustWork:
    // nothing about the event explains it, so it is not the event's failure.
    let stopped: { event: number; error: unknown; mustWork?: boolean } | undefined;

    /** Reads every answer that is owed. False once a statement has failed. */
    const readAnswers = async () => {
      for (; read < sent.length; read++) {
        const s = sent[read]!;
        const answer = await s.answer;
        if ("error" in answer) stopped ??= { event: s.event, error: answer.error, mustWork: s.mustWork };
        else if (!stopped) s.rows?.(answer.rows);
      }
      return !stopped;
    };
    /** Sends a statement. Without sending ahead, waits for its answer too. */
    const send = async (event: number, s: Statement, more: { rows?: (rows: Record<string, unknown>[]) => void; mustWork?: boolean } = {}) => {
      sent.push({ event, ...more, answer: db.query(s.text, s.values).then((r) => ({ rows: r.rows }), (error) => ({ error })) });
      return ahead || readAnswers();
    };

    const events = raws.map(() => ({ written: [] as IngestResult["records"], error: undefined as string | undefined }));
    for (let n = 0; n < raws.length && !stopped; n++) {
      const raw = raws[n]!;
      let steps: Step[];
      try {
        const drafts = adapter.normalize(raw, ctx).map((r) => CanonicalRecord.parse(r));
        steps = drafts.flatMap((d) => this.write(raw, d, adapter.key, ctx.currency, events[n]!.written));
      } catch (e) {
        // Failed before anything was written: nothing to undo, only the reason to keep.
        events[n]!.error = e instanceof Error ? e.message : String(e);
        await send(n, noteFailure(raw, events[n]!.error!), { mustWork: true });
        continue;
      }
      await send(n, { text: "SAVEPOINT normalize", values: [] }, { mustWork: true });
      for (const step of steps) {
        if (stopped) break;
        if (step.run) {
          // This step has to see answers, so everything sent so far is read first.
          if (!(await readAnswers())) break;
          try {
            await step.run(db);
          } catch (error) {
            stopped = { event: n, error };
          }
        } else {
          await send(n, step, { rows: step.rows });
        }
      }
      if (stopped) break;
      // Run the commit-time balance checks now, so a bad record fails here
      // (and only this raw event is skipped) instead of failing the commit.
      for (const s of [
        { text: "SET CONSTRAINTS ALL IMMEDIATE", values: [] },
        { text: "SET CONSTRAINTS ALL DEFERRED", values: [] },
        { text: "UPDATE raw_events SET normalized_at = now(), normalize_error = NULL WHERE id = $1", values: [raw.id] },
        { text: "RELEASE SAVEPOINT normalize", values: [] },
      ]) {
        if (!(await send(n, s)) && !ahead) break;
      }
    }
    await readAnswers();

    const failure = stopped as typeof stopped; // set inside the closures above
    if (failure?.mustWork) throw failure.error;
    const settled = failure ? failure.event + 1 : raws.length;
    for (let n = 0; n < settled; n++) {
      const raw = raws[n]!;
      if (failure?.event === n) {
        // Undo what this event wrote. Its savepoint is the open one: every
        // statement sent after the failure was refused, later savepoints included.
        const error = failure.error instanceof Error ? failure.error.message : String(failure.error);
        await together(db, [
          { text: "ROLLBACK TO SAVEPOINT normalize", values: [] },
          { text: "RELEASE SAVEPOINT normalize", values: [] },
          // Kept on the raw event so the review inbox can say what went wrong.
          // Only the message: never the payload, which can hold source details.
          noteFailure(raw, error),
        ]);
        result.failed.push({ externalId: raw.externalId, error });
      } else if (events[n]!.error !== undefined) {
        result.failed.push({ externalId: raw.externalId, error: events[n]!.error! });
      } else {
        result.records.push(...events[n]!.written);
      }
    }
    return { settled, failed: Boolean(failure) };
  }

  /** The statements that write one record, its link to its source, and its place in a payout. */
  private write(raw: RawEvent, d: CanonicalRecord, adapterKey: string, currency: string, written: IngestResult["records"]): Step[] {
    const steps: Step[] = [];
    const details: Record<string, unknown> = {};
    switch (d.type) {
      case "party": steps.push(...this.writeParty(raw, d)); break;
      case "gift_card": steps.push(...this.writeGiftCard(raw, d)); break;
      case "payment":
        steps.push(...this.writePayment(raw, d, adapterKey, currency));
        if (d.payoutRef) details.payoutRef = d.payoutRef;
        break;
      case "refund": steps.push(...this.writeRefund(raw, d)); break;
      case "fee":
        steps.push(...this.writeFee(raw, d, adapterKey, currency));
        if (d.payoutRef) details.payoutRef = d.payoutRef;
        break;
      case "payout":
        steps.push(...this.writePayout(raw, d, adapterKey, currency));
        if (d.itemRefs) details.itemRefs = d.itemRefs;
        break;
      case "expense": steps.push(...this.writeExpense(raw, d, currency)); break;
      case "bank_transaction": steps.push(...this.writeBankTransaction(raw, d, currency)); break;
    }
    if ("review" in d && d.review) details.review = d.review;
    const table = RECORD_TABLE[d.type];
    const id = idOf(table, raw, d.externalId);
    steps.push(statement((v) =>
      `INSERT INTO external_refs (business_id, record_table, record_id, source, external_id, raw_event_id, details)
       VALUES (${v.add(raw.businessId)}, ${v.add(table)}, ${id(v)}, ${v.add(raw.source)}, ${v.add(d.externalId)}, ${v.add(raw.id)}, ${v.add(details)})
       ON CONFLICT (business_id, source, external_id, record_table) DO UPDATE
         SET raw_event_id = EXCLUDED.raw_event_id, details = EXCLUDED.details
         WHERE (external_refs.raw_event_id, external_refs.details) IS DISTINCT FROM (EXCLUDED.raw_event_id, EXCLUDED.details)`));
    if (d.type === "payout" && d.itemRefs) steps.push(...this.linkPayoutItems(raw, d.externalId, d.itemRefs));
    if (d.type === "payment" || d.type === "refund" || d.type === "fee") steps.push(this.linkToListingPayout(raw, d.type, d.externalId));
    // The record's id, for whoever asked for it to be written.
    steps.push({
      ...statement((v) => `SELECT app.need(${id(v)}, ${v.add(`${table} ${d.externalId} was not written`)}) AS id`),
      rows: (rows) => void written.push({ type: d.type, externalId: d.externalId, id: rows[0]!.id as string }),
    });
    return steps;
  }

  /** Links the payments, refunds and fees a payout lists (same source) that are already imported. */
  private linkPayoutItems(raw: RawEvent, payoutExternalId: string, refs: { payments: string[]; refunds: string[]; fees: string[] }): Statement[] {
    const payout = idOf("payouts", raw, payoutExternalId);
    const groups = [["payments", "payment_id", refs.payments], ["refunds", "refund_id", refs.refunds], ["fees", "fee_id", refs.fees]] as const;
    const steps: Statement[] = [];
    for (const [table, col, ids] of groups) {
      if (ids.length === 0) continue;
      steps.push(statement((v) =>
        `INSERT INTO payout_items (business_id, payout_id, ${col})
         SELECT business_id, ${payout(v)}, id FROM ${table}
          WHERE business_id = ${v.add(raw.businessId)} AND source = ${v.add(raw.source)} AND external_id = ANY(${v.add(ids)})
         ON CONFLICT DO NOTHING`));
    }
    steps.push(feesFollowPayout(raw, payout));
    return steps;
  }

  /** A payment, refund or fee arriving after the payout that lists it is linked to that payout. */
  private linkToListingPayout(raw: RawEvent, type: "payment" | "refund" | "fee", externalId: string): Statement {
    const table = { payment: "payments", refund: "refunds", fee: "fees" }[type];
    const col = { payment: "payment_id", refund: "refund_id", fee: "fee_id" }[type];
    const record = idOf(table, raw, externalId);
    return statement((v) => {
      const business = v.add(raw.businessId);
      const listing =
        `SELECT record_id FROM external_refs
          WHERE business_id = ${business} AND record_table = 'payouts' AND source = ${v.add(raw.source)}
            AND details->'itemRefs'->${v.add(table)} ? ${v.add(externalId)}
          LIMIT 1`;
      const link = `INSERT INTO payout_items (business_id, payout_id, ${col}) SELECT ${business}, listing.record_id, ${record(v)} FROM listing ON CONFLICT DO NOTHING`;
      if (type !== "fee") return `WITH listing AS (${listing}) ${link}`;
      return `WITH listing AS (${listing}), linked AS (${link})
              UPDATE fees SET payout_id = listing.record_id FROM listing
               WHERE fees.id = ${record(v)} AND fees.payout_id IS DISTINCT FROM listing.record_id`;
    });
  }

  /** Inserts or updates a sourced record; updates only when something changed. */
  private upsert(table: string, raw: RawEvent, externalId: string, cols: Record<string, unknown>): Statement {
    const names = Object.keys(cols);
    const all = ["business_id", "source", "external_id", "raw_event_id", ...names];
    const set = [...names, "raw_event_id"].map((n) => `${n} = EXCLUDED.${n}`).join(", ");
    const changed = names.map((n) => `${table}.${n} IS DISTINCT FROM EXCLUDED.${n}`).join(" OR ");
    return statement((v) => {
      const values = [raw.businessId, raw.source, externalId, raw.id, ...Object.values(cols)].map((value) => place(v, value));
      return `INSERT INTO ${table} (${all.join(", ")}) VALUES (${values.join(", ")})
              ON CONFLICT (business_id, source, external_id) DO UPDATE SET ${set} WHERE ${changed}`;
    });
  }

  /**
   * Looks up a reference where it is used: "db:<uuid>" or the external id of a
   * record from the same source. The statement stops if there is no such record.
   */
  private ref(table: string, raw: RawEvent, ref: string | undefined): Lookup | null {
    if (!ref) return null;
    const problem = ref.startsWith("db:") ? `${table} ${ref} not found` : `${table} with external id ${ref} not imported yet`;
    return (v) => `app.need((SELECT id FROM ${table} WHERE ${referred(raw, ref)(v)}), ${v.add(problem)})`;
  }

  /** Payouts can come from another connection of the same adapter (e.g. a separate deposits file). */
  private payoutRef(raw: RawEvent, adapterKey: string, ref: string | undefined): Lookup | null {
    if (!ref) return null;
    return (v) => {
      const adapter = v.add(adapterKey);
      return `(SELECT id FROM payouts WHERE business_id = ${v.add(raw.businessId)} AND external_id = ${v.add(ref)}
                  AND (source = ${adapter} OR source LIKE ${adapter} || ':%')
                ORDER BY created_at LIMIT 1)`;
    };
  }

  private defaultCategory(raw: RawEvent, purpose: string): Lookup {
    return (v) => `(SELECT category_id FROM category_defaults WHERE business_id = ${v.add(raw.businessId)} AND purpose = ${v.add(purpose)})`;
  }

  private writeParty(raw: RawEvent, d: PartyDraft): Step[] {
    const steps: Step[] = [this.upsert("parties", raw, d.externalId, {
      type: d.partyType, display_name: d.displayName, email: d.email ?? null, phone: d.phone ?? null,
    })];
    // How someone is paid is the business's call, made on the Practitioners
    // screen. A source can suggest "contractor" until then, never undo it.
    if (d.is1099Contractor) {
      steps.push(statement((v) =>
        `UPDATE parties SET is_1099_contractor = true
          WHERE ${sourced(raw, d.externalId)(v)} AND NOT is_1099_contractor AND pay_arrangement IS NULL`));
    }
    return steps;
  }

  private writeGiftCard(raw: RawEvent, d: GiftCardDraft): Step[] {
    return [this.upsert("gift_cards", raw, d.externalId, { reference: d.reference, party_id: this.ref("parties", raw, d.partyRef) })];
  }

  private writePayment(raw: RawEvent, d: PaymentDraft, adapterKey: string, currency: string): Step[] {
    const steps: Step[] = [];
    const payment = idOf("payments", raw, d.externalId);
    const product = d.product;
    // Registering a product means asking what is already known about it, so this step waits for answers.
    if (product) steps.push({ run: (db) => this.productApp(db, raw, product) });
    steps.push(this.upsert("payments", raw, d.externalId, {
      occurred_at: d.occurredAt, party_id: this.ref("parties", raw, d.partyRef), status: d.status,
      currency, gross_minor: d.grossMinor, sold_for_you: d.soldForYou ?? false,
      product_key: product?.key ?? null,
      listing_title: d.listing?.title ?? null, listing_sku: d.listing?.sku ?? null,
    }));
    for (const l of d.lines) {
      steps.push(this.upsertChild("payment_lines", "payment_id", payment, l.key, raw.businessId, {
        kind: l.kind, amount_minor: l.amountMinor, quantity: l.quantity, catalog_item_id: null,
        practitioner_party_id: this.ref("parties", raw, l.practitionerRef),
        category_id: l.categoryId ?? this.defaultCategory(raw, `payment_line:${l.kind}`),
        taxable: l.taxable ?? null, sales_tax_rate_id: l.salesTaxRateId ?? null, tax_region: l.taxRegion ?? null, term_months: l.termMonths ?? null,
        gift_card_id: this.ref("gift_cards", raw, l.giftCardRef),
      }));
      if (l.package) steps.push(this.writeClientPackage(raw, d, l));
    }
    steps.push(this.voidMissing("payment_lines", "payment_id", payment, d.lines.map((l) => l.key)));
    for (const t of d.tenders) {
      steps.push(this.upsertChild("payment_tenders", "payment_id", payment, t.key, raw.businessId, {
        tender: t.tender, amount_minor: t.amountMinor, card_brand: t.cardBrand ?? null, card_last_four: t.cardLastFour ?? null,
        gift_card_id: this.ref("gift_cards", raw, t.giftCardRef),
      }, "tender_key"));
    }
    steps.push(this.voidMissing("payment_tenders", "payment_id", payment, d.tenders.map((t) => t.key), "tender_key"));
    const payout = this.payoutRef(raw, adapterKey, d.payoutRef);
    if (payout) {
      steps.push(statement((v) =>
        `INSERT INTO payout_items (business_id, payout_id, payment_id)
         SELECT ${v.add(raw.businessId)}, payout.id, ${payment(v)} FROM ${payout(v)} payout
         ON CONFLICT DO NOTHING`));
    }
    return steps;
  }

  /**
   * Registers a product the first time a sale names it: it joins the app the
   * source says it is sold inside, else the app with its name, else a new app
   * of that name. Later sales keep whatever app the owner moved it to. A
   * product still alone in the app made for it moves under its app once the
   * source names one.
   */
  private async productApp(db: Db, raw: RawEvent, product: { key: string; title: string; app?: { key: string; title: string } }): Promise<void> {
    const known = (await db.query(
      `SELECT ap.app_id,
              (lower(btrim(a.name)) = lower(btrim(ap.title))
               AND NOT EXISTS (SELECT 1 FROM app_products o WHERE o.app_id = a.id AND (o.source, o.product_key) <> (ap.source, ap.product_key))
               AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.app_id = a.id AND e.voided_at IS NULL)
               AND NOT EXISTS (SELECT 1 FROM parties v WHERE v.default_app_id = a.id)) AS untouched
         FROM app_products ap JOIN apps a ON a.id = ap.app_id
        WHERE ap.business_id = $1 AND ap.source = $2 AND ap.product_key = $3`,
      [raw.businessId, raw.source, product.key],
    )).rows[0];
    if (known && !(product.app && known.untouched)) return;

    // The app it is sold inside: where that product already is, else by name.
    const parent = product.app
      ? (await db.query("SELECT app_id FROM app_products WHERE business_id = $1 AND source = $2 AND product_key = $3", [
          raw.businessId, raw.source, product.app.key,
        ])).rows[0]?.app_id as string | undefined
      : undefined;
    const title = product.app?.title ?? product.title;
    const name = title.trim().slice(0, 80) || (product.app?.key ?? product.key).slice(0, 80);
    const appId = parent ?? (await db.query(
      `WITH found AS (
         SELECT id FROM apps WHERE business_id = $1 AND lower(btrim(name)) = lower(btrim($2))
       ), made AS (
         INSERT INTO apps (business_id, name) SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM found) RETURNING id
       )
       SELECT id FROM found UNION ALL SELECT id FROM made`,
      [raw.businessId, name],
    )).rows[0].id as string;

    if (!known) {
      await db.query(
        `INSERT INTO app_products (business_id, source, product_key, title, app_id) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING`,
        [raw.businessId, raw.source, product.key, product.title, appId],
      );
    } else if (known.app_id !== appId) {
      await db.query("UPDATE app_products SET app_id = $4 WHERE business_id = $1 AND source = $2 AND product_key = $3", [
        raw.businessId, raw.source, product.key, appId,
      ]);
      await db.query("UPDATE apps SET archived_at = now() WHERE business_id = $1 AND id = $2 AND archived_at IS NULL", [raw.businessId, known.app_id]);
    }
  }

  /** One client package per package sale line; a re-import updates it in place. */
  private writeClientPackage(raw: RawEvent, d: PaymentDraft, l: PaymentDraft["lines"][number]): Statement {
    const p = l.package!;
    const party = this.ref("parties", raw, d.partyRef);
    return statement((v) => {
      const business = v.add(raw.businessId);
      return `INSERT INTO client_packages (business_id, kind, name, party_id, payment_line_id, sessions_total, price_minor, currency, sold_at, expires_on)
       VALUES (${business}, ${v.add(p.kind)}, ${v.add(p.name)}, ${place(v, party)},
               (SELECT id FROM payment_lines WHERE payment_id = ${idOf("payments", raw, d.externalId)(v)} AND line_key = ${v.add(l.key)}),
               ${v.add(p.sessions)}, ${v.add(l.amountMinor)}, (SELECT currency FROM businesses WHERE id = ${business}),
               ${v.add(d.occurredAt)}, ${v.add(p.expiresOn ?? null)})
       ON CONFLICT (payment_line_id) DO UPDATE SET kind = EXCLUDED.kind, name = EXCLUDED.name, party_id = EXCLUDED.party_id,
         sessions_total = EXCLUDED.sessions_total, price_minor = EXCLUDED.price_minor, sold_at = EXCLUDED.sold_at, expires_on = EXCLUDED.expires_on
       WHERE (client_packages.kind, client_packages.name, client_packages.party_id, client_packages.sessions_total,
              client_packages.price_minor, client_packages.sold_at, client_packages.expires_on)
         IS DISTINCT FROM (EXCLUDED.kind, EXCLUDED.name, EXCLUDED.party_id, EXCLUDED.sessions_total,
              EXCLUDED.price_minor, EXCLUDED.sold_at, EXCLUDED.expires_on)`;
    });
  }

  private writeRefund(raw: RawEvent, d: RefundDraft): Step[] {
    const refund = idOf("refunds", raw, d.externalId);
    const refunded = referred(raw, d.paymentRef);
    const steps: Step[] = [this.upsert("refunds", raw, d.externalId, {
      payment_id: this.ref("payments", raw, d.paymentRef), occurred_at: d.occurredAt,
      currency: (v: Values) => `(SELECT currency FROM payments WHERE ${refunded(v)})`,
      amount_minor: d.amountMinor, tender: d.tender,
    })];
    for (const l of d.lines) {
      steps.push(this.upsertChild("refund_lines", "refund_id", refund, l.key, raw.businessId, {
        payment_line_id: (v: Values) =>
          `app.need((SELECT id FROM payment_lines WHERE payment_id = (SELECT id FROM payments WHERE ${refunded(v)}) AND line_key = ${v.add(l.paymentLineKey)}),
                    ${v.add(`Refund names payment line ${l.paymentLineKey}, which does not exist`)})`,
        amount_minor: l.amountMinor,
      }));
    }
    steps.push(this.voidMissing("refund_lines", "refund_id", refund, d.lines.map((l) => l.key)));
    return steps;
  }

  private writeFee(raw: RawEvent, d: FeeDraft, adapterKey: string, currency: string): Step[] {
    const steps: Step[] = [this.upsert("fees", raw, d.externalId, {
      occurred_at: d.occurredAt, payment_id: this.ref("payments", raw, d.paymentRef), payout_id: this.payoutRef(raw, adapterKey, d.payoutRef),
      currency, amount_minor: d.amountMinor,
      category_id: d.categoryId ?? this.defaultCategory(raw, `fee:${d.kind ?? "processor"}`),
    })];
    if (d.payoutRef) {
      // The fee now names its payout, if that payout is here: list it there too.
      steps.push(statement((v) =>
        `INSERT INTO payout_items (business_id, payout_id, fee_id)
         SELECT business_id, payout_id, id FROM fees WHERE ${sourced(raw, d.externalId)(v)} AND payout_id IS NOT NULL
         ON CONFLICT DO NOTHING`));
    }
    return steps;
  }

  private writePayout(raw: RawEvent, d: PayoutDraft, adapterKey: string, currency: string): Step[] {
    const payout = idOf("payouts", raw, d.externalId);
    return [
      this.upsert("payouts", raw, d.externalId, {
        arrival_on: d.arrivalOn, status: d.status, destination_account_id: d.destinationAccountId ?? null,
        currency, gross_minor: d.grossMinor, fees_minor: d.feesMinor,
        refunds_minor: d.refundsMinor, net_minor: d.netMinor, sold_for_you: d.soldForYou ?? false,
      }),
      // A deposit already matched to its bank line keeps the bank's date when the feed sends it again.
      statement((v) =>
        `UPDATE payouts p SET arrival_on = t.posted_on FROM bank_transactions t
          WHERE p.id = ${payout(v)} AND p.business_id = ${v.add(raw.businessId)} AND p.sold_for_you AND t.matched_payout_id = p.id
            AND t.voided_at IS NULL AND p.arrival_on <> t.posted_on`),
      // Link payments and fees imported earlier that named this payout.
      statement((v) => {
        const adapter = v.add(adapterKey);
        return `INSERT INTO payout_items (business_id, payout_id, payment_id, fee_id)
         SELECT r.business_id, ${payout(v)},
                CASE WHEN r.record_table = 'payments' THEN r.record_id END,
                CASE WHEN r.record_table = 'fees' THEN r.record_id END
           FROM external_refs r
          WHERE r.business_id = ${v.add(raw.businessId)} AND r.record_table IN ('payments', 'fees')
            AND r.details->>'payoutRef' = ${v.add(d.externalId)} AND (r.source = ${adapter} OR r.source LIKE ${adapter} || ':%')
         ON CONFLICT DO NOTHING`;
      }),
      feesFollowPayout(raw, payout),
    ];
  }

  private writeExpense(raw: RawEvent, d: ExpenseDraft, currency: string): Step[] {
    const expense = idOf("expenses", raw, d.externalId);
    const steps: Step[] = [this.upsert("expenses", raw, d.externalId, {
      incurred_on: d.incurredOn, vendor_party_id: this.ref("parties", raw, d.vendorRef),
      payment_account_id: d.paymentAccountId ?? null, currency,
      amount_minor: d.amountMinor, memo: d.memo ?? null,
    })];
    for (const l of d.lines) {
      // No default category: an uncategorized expense line shows up for review.
      steps.push(this.upsertChild("expense_lines", "expense_id", expense, l.key, raw.businessId, {
        category_id: l.categoryId ?? null, amount_minor: l.amountMinor, business_use_bps: l.businessUseBps,
      }));
    }
    steps.push(this.voidMissing("expense_lines", "expense_id", expense, d.lines.map((l) => l.key)));
    return steps;
  }

  private writeBankTransaction(raw: RawEvent, d: BankTransactionDraft, currency: string): Step[] {
    return [this.upsert("bank_transactions", raw, d.externalId, {
      account_id: d.accountId, posted_on: d.postedOn, currency,
      amount_minor: d.amountMinor, description: d.description,
    })];
  }

  /** Child rows (lines, tenders) are keyed by parent + stable key; re-import updates them in place. */
  private upsertChild(
    table: string, parentCol: string, parent: Lookup, key: string, businessId: string,
    cols: Record<string, unknown>, keyCol = "line_key",
  ): Statement {
    const names = Object.keys(cols);
    const all = ["business_id", parentCol, keyCol, ...names];
    const set = [...names.map((n) => `${n} = EXCLUDED.${n}`), "voided_at = NULL"].join(", ");
    const changed = [...names.map((n) => `${table}.${n} IS DISTINCT FROM EXCLUDED.${n}`), `${table}.voided_at IS NOT NULL`].join(" OR ");
    return statement((v) => {
      const values = [businessId, parent, key, ...Object.values(cols)].map((value) => place(v, value));
      return `INSERT INTO ${table} (${all.join(", ")}) VALUES (${values.join(", ")})
              ON CONFLICT (${parentCol}, ${keyCol}) DO UPDATE SET ${set} WHERE ${changed}`;
    });
  }

  /** Lines a new version no longer has are voided, never deleted. */
  private voidMissing(table: string, parentCol: string, parent: Lookup, keys: string[], keyCol = "line_key"): Statement {
    return statement((v) =>
      `UPDATE ${table} SET voided_at = now() WHERE ${parentCol} = ${parent(v)} AND voided_at IS NULL AND NOT (${keyCol} = ANY(${v.add(keys)}))`);
  }
}

/** Where a sourced record is. Every sourced table is unique on these three. */
const sourced = (raw: RawEvent, externalId: string): Lookup => (v) =>
  `business_id = ${v.add(raw.businessId)} AND source = ${v.add(raw.source)} AND external_id = ${v.add(externalId)}`;
/** The id of a sourced record, looked up where it is used. */
const idOf = (table: string, raw: RawEvent, externalId: string): Lookup => (v) => `(SELECT id FROM ${table} WHERE ${sourced(raw, externalId)(v)})`;
/** Where a referenced record is: "db:<uuid>", or the external id of a record from the same source. */
const referred = (raw: RawEvent, ref: string): Lookup =>
  ref.startsWith("db:") ? (v) => `id = ${v.add(ref.slice(3))} AND business_id = ${v.add(raw.businessId)}` : sourced(raw, ref);
/** A fee listed in a payout names that payout itself. */
const feesFollowPayout = (raw: RawEvent, payout: Lookup): Statement =>
  statement((v) =>
    `UPDATE fees f SET payout_id = p.id FROM payout_items i, ${payout(v)} p
      WHERE f.business_id = ${v.add(raw.businessId)} AND i.payout_id = p.id AND i.fee_id = f.id AND f.payout_id IS DISTINCT FROM p.id`);
/** Why an event could not be normalized, kept on the raw event. */
const noteFailure = (raw: RawEvent, error: string): Statement => ({
  text: "UPDATE raw_events SET normalize_error = left($2, 500) WHERE id = $1", values: [raw.id, error],
});
