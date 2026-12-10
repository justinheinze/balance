// The pipeline after the adapter: store raw events, normalize, and write
// canonical records. Platform-agnostic: it only sees the Adapter interface
// and canonical drafts.
//
// Every call runs in one transaction as the signed-in user, with
// app.user_id / app.business_id set for that transaction only, so Postgres
// row-level security applies to everything here. Each raw event gets its own
// savepoint: one bad row is reported and skipped, the rest still import, and
// the bad row's raw event is kept so it can be replayed after a fix.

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
 * Opens a transaction and sets who is asking, as one statement batch. The
 * values are written into the SQL, so they must be ids and nothing else.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function beginAs(userId: string, businessId?: string): string {
  for (const id of [userId, businessId]) if (id !== undefined && !UUID.test(id)) throw new Error("Not an id");
  return businessId === undefined
    ? `BEGIN; SELECT set_config('app.user_id', '${userId}', true)`
    : `BEGIN; SELECT set_config('app.user_id', '${userId}', true), set_config('app.business_id', '${businessId}', true)`;
}
const RECORD_TABLE = {
  party: "parties", gift_card: "gift_cards", payment: "payments", refund: "refunds", fee: "fees", payout: "payouts",
  expense: "expenses", bank_transaction: "bank_transactions",
} as const;

export class Ledger {
  /**
   * onWrite is told the business whenever a transaction changed anything, so
   * whoever keeps answers about that business (src/lib/kept.ts) can drop them.
   */
  constructor(private readonly pool: pg.Pool, private readonly opts: { onWrite?: (businessId: string) => void } = {}) {}

  /** Runs fn in a transaction with the actor's RLS context. */
  async tx<T>(actor: Actor, fn: (db: Db) => Promise<T>): Promise<T> {
    return (await this.txInfo(actor, fn)).out;
  }

  /** tx, and whether the transaction changed anything in the database. */
  async txInfo<T>(actor: Actor, fn: (db: Db) => Promise<T>): Promise<{ out: T; wrote: boolean }> {
    const db = await this.pool.connect();
    try {
      // One trip to the database, not two: every screen opens several of these.
      await db.query(beginAs(actor.userId, actor.businessId));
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
      // An entry dated in a locked period: a named error, so screens can say so.
      throw asBooksLocked(e);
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
    {
      const ctx = { ...(await this.businessContext(db, actor)), connection };
      const result: IngestResult = { inserted: 0, duplicates: 0, retried: 0, failed: [], records: [] };
      for (const input of inputs) {
        if (input.skipIfStored?.length) {
          const stored = await db.query(
            "SELECT 1 FROM raw_events WHERE business_id = $1 AND source = $2 AND external_id = ANY($3) LIMIT 1",
            [actor.businessId, input.source, [...input.skipIfStored]],
          );
          if (stored.rows[0]) {
            result.duplicates++;
            continue;
          }
        }
        const { rows } = await db.query(
          `INSERT INTO raw_events (business_id, connection_id, source, external_id, payload, received_by)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (business_id, source, external_id, payload_hash) DO NOTHING
           RETURNING id, received_at`,
          [actor.businessId, connection.id, input.source, input.externalId, JSON.stringify(input.payload), actor.userId],
        );
        if (!rows[0]) {
          // Already stored. If that copy never normalized (say the mapping or a
          // category was wrong at the time), try it again instead of skipping it.
          const stuck = await db.query(
            `SELECT id, received_at FROM raw_events
              WHERE business_id = $1 AND source = $2 AND external_id = $3 AND payload = $4::jsonb AND normalized_at IS NULL
              LIMIT 1`,
            [actor.businessId, input.source, input.externalId, JSON.stringify(input.payload)],
          );
          if (!stuck.rows[0]) {
            result.duplicates++;
            continue;
          }
          result.retried++;
          rows.push(stuck.rows[0]);
        } else {
          result.inserted++;
        }
        const raw: RawEvent = {
          ...input, id: rows[0].id, businessId: actor.businessId, connectionId: connection.id,
          receivedAt: rows[0].received_at.toISOString(),
        };
        await this.normalizeOne(db, adapter, raw, ctx, result);
      }
      return result;
    }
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
      for (const r of rows) {
        const raw: RawEvent = {
          id: r.id, source: r.source, externalId: r.external_id, payload: r.payload, businessId: actor.businessId,
          connectionId: connection.id, receivedAt: r.received_at.toISOString(),
        };
        await this.normalizeOne(db, adapter, raw, ctx, result);
      }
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

  private async normalizeOne(db: Db, adapter: Adapter, raw: RawEvent, ctx: BusinessContext & { connection: Connection }, result: IngestResult) {
    await db.query("SAVEPOINT normalize");
    try {
      const drafts = adapter.normalize(raw, ctx).map((r) => CanonicalRecord.parse(r));
      const written = [];
      for (const d of drafts) written.push({ type: d.type, externalId: d.externalId, id: await this.write(db, raw, d, adapter.key) });
      // Run the commit-time balance checks now, so a bad record fails here
      // (and only this raw event is skipped) instead of failing the commit.
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SET CONSTRAINTS ALL DEFERRED");
      await db.query("UPDATE raw_events SET normalized_at = now(), normalize_error = NULL WHERE id = $1", [raw.id]);
      await db.query("RELEASE SAVEPOINT normalize");
      result.records.push(...written);
    } catch (e) {
      await db.query("ROLLBACK TO SAVEPOINT normalize");
      await db.query("RELEASE SAVEPOINT normalize");
      const error = e instanceof Error ? e.message : String(e);
      result.failed.push({ externalId: raw.externalId, error });
      // Kept on the raw event so the review inbox can say what went wrong.
      // Only the message: never the payload, which can hold source details.
      await db.query("UPDATE raw_events SET normalize_error = left($2, 500) WHERE id = $1", [raw.id, error]);
    }
  }

  private async write(db: Db, raw: RawEvent, d: CanonicalRecord, adapterKey: string): Promise<string> {
    let id: string;
    const details: Record<string, unknown> = {};
    switch (d.type) {
      case "party": id = await this.writeParty(db, raw, d); break;
      case "gift_card": id = await this.writeGiftCard(db, raw, d); break;
      case "payment":
        id = await this.writePayment(db, raw, d, adapterKey);
        if (d.payoutRef) details.payoutRef = d.payoutRef;
        break;
      case "refund": id = await this.writeRefund(db, raw, d); break;
      case "fee":
        id = await this.writeFee(db, raw, d, adapterKey);
        if (d.payoutRef) details.payoutRef = d.payoutRef;
        break;
      case "payout":
        id = await this.writePayout(db, raw, d, adapterKey);
        if (d.itemRefs) details.itemRefs = d.itemRefs;
        break;
      case "expense": id = await this.writeExpense(db, raw, d); break;
      case "bank_transaction": id = await this.writeBankTransaction(db, raw, d); break;
    }
    if ("review" in d && d.review) details.review = d.review;
    await db.query(
      `INSERT INTO external_refs (business_id, record_table, record_id, source, external_id, raw_event_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (business_id, source, external_id, record_table) DO UPDATE
         SET raw_event_id = EXCLUDED.raw_event_id, details = EXCLUDED.details
         WHERE (external_refs.raw_event_id, external_refs.details) IS DISTINCT FROM (EXCLUDED.raw_event_id, EXCLUDED.details)`,
      [raw.businessId, RECORD_TABLE[d.type], id, raw.source, d.externalId, raw.id, details],
    );
    if (d.type === "payout" && d.itemRefs) await this.linkPayoutItems(db, raw, id, d.itemRefs);
    if (d.type === "payment" || d.type === "refund" || d.type === "fee") await this.linkToListingPayout(db, raw, d.type, d.externalId, id);
    return id;
  }

  /** Links the payments, refunds and fees a payout lists (same source) that are already imported. */
  private async linkPayoutItems(db: Db, raw: RawEvent, payoutId: string, refs: { payments: string[]; refunds: string[]; fees: string[] }) {
    const groups = [["payments", "payment_id", refs.payments], ["refunds", "refund_id", refs.refunds], ["fees", "fee_id", refs.fees]] as const;
    for (const [table, col, ids] of groups) {
      if (ids.length === 0) continue;
      await db.query(
        `INSERT INTO payout_items (business_id, payout_id, ${col})
         SELECT business_id, $2, id FROM ${table}
          WHERE business_id = $1 AND source = $3 AND external_id = ANY($4)
         ON CONFLICT DO NOTHING`,
        [raw.businessId, payoutId, raw.source, ids],
      );
    }
    await db.query(
      `UPDATE fees f SET payout_id = $2 FROM payout_items i
        WHERE f.business_id = $1 AND i.payout_id = $2 AND i.fee_id = f.id AND f.payout_id IS DISTINCT FROM $2`,
      [raw.businessId, payoutId],
    );
  }

  /** A payment, refund or fee arriving after the payout that lists it is linked to that payout. */
  private async linkToListingPayout(db: Db, raw: RawEvent, type: "payment" | "refund" | "fee", externalId: string, id: string) {
    const key = { payment: "payments", refund: "refunds", fee: "fees" }[type];
    const col = { payment: "payment_id", refund: "refund_id", fee: "fee_id" }[type];
    const { rows } = await db.query(
      `SELECT record_id FROM external_refs
        WHERE business_id = $1 AND record_table = 'payouts' AND source = $2
          AND details->'itemRefs'->$3 ? $4
        LIMIT 1`,
      [raw.businessId, raw.source, key, externalId],
    );
    if (!rows[0]) return;
    await db.query(`INSERT INTO payout_items (business_id, payout_id, ${col}) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
      raw.businessId, rows[0].record_id, id,
    ]);
    if (type === "fee") {
      await db.query("UPDATE fees SET payout_id = $2 WHERE id = $1 AND payout_id IS DISTINCT FROM $2", [id, rows[0].record_id]);
    }
  }

  /** Inserts or updates a sourced record; updates only when something changed. */
  private async upsert(db: Db, table: string, raw: RawEvent, externalId: string, cols: Record<string, unknown>): Promise<string> {
    const names = Object.keys(cols);
    const values = Object.values(cols);
    const all = ["business_id", "source", "external_id", "raw_event_id", ...names];
    const params = [raw.businessId, raw.source, externalId, raw.id, ...values];
    const placeholders = all.map((_, i) => `$${i + 1}`).join(", ");
    const set = [...names, "raw_event_id"].map((n) => `${n} = EXCLUDED.${n}`).join(", ");
    const changed = names.map((n) => `${table}.${n} IS DISTINCT FROM EXCLUDED.${n}`).join(" OR ");
    const { rows } = await db.query(
      `INSERT INTO ${table} (${all.join(", ")}) VALUES (${placeholders})
       ON CONFLICT (business_id, source, external_id) DO UPDATE SET ${set} WHERE ${changed}
       RETURNING id`,
      params,
    );
    if (rows[0]) return rows[0].id;
    const existing = await db.query(`SELECT id FROM ${table} WHERE business_id = $1 AND source = $2 AND external_id = $3`, [
      raw.businessId, raw.source, externalId,
    ]);
    return existing.rows[0].id;
  }

  /** Resolves a reference: "db:<uuid>" or the external id of a record from the same source. */
  private async ref(db: Db, table: string, raw: RawEvent, ref: string | undefined, required = true): Promise<string | null> {
    if (!ref) return null;
    if (ref.startsWith("db:")) {
      const { rows } = await db.query(`SELECT id FROM ${table} WHERE id = $1 AND business_id = $2`, [ref.slice(3), raw.businessId]);
      if (!rows[0]) throw new Error(`${table} ${ref} not found`);
      return rows[0].id;
    }
    const { rows } = await db.query(`SELECT id FROM ${table} WHERE business_id = $1 AND source = $2 AND external_id = $3`, [
      raw.businessId, raw.source, ref,
    ]);
    if (!rows[0] && required) throw new Error(`${table} with external id ${ref} not imported yet`);
    return rows[0]?.id ?? null;
  }

  /** Payouts can come from another connection of the same adapter (e.g. a separate deposits file). */
  private async payoutRef(db: Db, raw: RawEvent, adapterKey: string, ref: string | undefined): Promise<string | null> {
    if (!ref) return null;
    const { rows } = await db.query(
      `SELECT id FROM payouts WHERE business_id = $1 AND external_id = $2 AND (source = $3 OR source LIKE $3 || ':%')
       ORDER BY created_at LIMIT 1`,
      [raw.businessId, ref, adapterKey],
    );
    return rows[0]?.id ?? null;
  }

  private async defaultCategory(db: Db, raw: RawEvent, purpose: string): Promise<string | null> {
    const { rows } = await db.query("SELECT category_id FROM category_defaults WHERE business_id = $1 AND purpose = $2", [
      raw.businessId, purpose,
    ]);
    return rows[0]?.category_id ?? null;
  }

  private async writeParty(db: Db, raw: RawEvent, d: PartyDraft) {
    const id = await this.upsert(db, "parties", raw, d.externalId, {
      type: d.partyType, display_name: d.displayName, email: d.email ?? null, phone: d.phone ?? null,
    });
    // How someone is paid is the business's call, made on the Practitioners
    // screen. A source can suggest "contractor" until then, never undo it.
    if (d.is1099Contractor) {
      await db.query("UPDATE parties SET is_1099_contractor = true WHERE id = $1 AND NOT is_1099_contractor AND pay_arrangement IS NULL", [id]);
    }
    return id;
  }

  private async writeGiftCard(db: Db, raw: RawEvent, d: GiftCardDraft) {
    return this.upsert(db, "gift_cards", raw, d.externalId, {
      reference: d.reference, party_id: await this.ref(db, "parties", raw, d.partyRef),
    });
  }

  private async writePayment(db: Db, raw: RawEvent, d: PaymentDraft, adapterKey: string) {
    const ccy = await db.query("SELECT currency FROM businesses WHERE id = $1", [raw.businessId]);
    const id = await this.upsert(db, "payments", raw, d.externalId, {
      occurred_at: d.occurredAt, party_id: await this.ref(db, "parties", raw, d.partyRef), status: d.status,
      currency: ccy.rows[0].currency, gross_minor: d.grossMinor, sold_for_you: d.soldForYou ?? false,
      product_key: d.product ? await this.productApp(db, raw, d.product) : null,
      listing_title: d.listing?.title ?? null, listing_sku: d.listing?.sku ?? null,
    });
    for (const l of d.lines) {
      await this.upsertChild(db, "payment_lines", "payment_id", id, l.key, raw.businessId, {
        kind: l.kind, amount_minor: l.amountMinor, quantity: l.quantity, catalog_item_id: null,
        practitioner_party_id: await this.ref(db, "parties", raw, l.practitionerRef),
        category_id: l.categoryId ?? (await this.defaultCategory(db, raw, `payment_line:${l.kind}`)),
        taxable: l.taxable ?? null, sales_tax_rate_id: l.salesTaxRateId ?? null, tax_region: l.taxRegion ?? null, term_months: l.termMonths ?? null,
        gift_card_id: await this.ref(db, "gift_cards", raw, l.giftCardRef),
      });
      if (l.package) await this.writeClientPackage(db, raw, id, d, l);
    }
    await this.voidMissing(db, "payment_lines", "payment_id", id, d.lines.map((l) => l.key));
    for (const t of d.tenders) {
      await this.upsertChild(db, "payment_tenders", "payment_id", id, t.key, raw.businessId, {
        tender: t.tender, amount_minor: t.amountMinor, card_brand: t.cardBrand ?? null, card_last_four: t.cardLastFour ?? null,
        gift_card_id: await this.ref(db, "gift_cards", raw, t.giftCardRef),
      }, "tender_key");
    }
    await this.voidMissing(db, "payment_tenders", "payment_id", id, d.tenders.map((t) => t.key), "tender_key");
    const payoutId = await this.payoutRef(db, raw, adapterKey, d.payoutRef);
    if (payoutId) {
      await db.query(
        "INSERT INTO payout_items (business_id, payout_id, payment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [raw.businessId, payoutId, id],
      );
    }
    return id;
  }

  /**
   * Registers a product the first time a sale names it: it joins the app the
   * source says it is sold inside, else the app with its name, else a new app
   * of that name. Later sales keep whatever app the owner moved it to. A
   * product still alone in the app made for it moves under its app once the
   * source names one. Returns the product key to store on the sale.
   */
  private async productApp(
    db: Db, raw: RawEvent, product: { key: string; title: string; app?: { key: string; title: string } },
  ): Promise<string> {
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
    if (known && !(product.app && known.untouched)) return product.key;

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
    return product.key;
  }

  /** One client package per package sale line; a re-import updates it in place. */
  private async writeClientPackage(db: Db, raw: RawEvent, paymentId: string, d: PaymentDraft, l: PaymentDraft["lines"][number]) {
    const p = l.package!;
    const line = (await db.query("SELECT id FROM payment_lines WHERE payment_id = $1 AND line_key = $2", [paymentId, l.key])).rows[0];
    await db.query(
      `INSERT INTO client_packages (business_id, kind, name, party_id, payment_line_id, sessions_total, price_minor, currency, sold_at, expires_on)
       VALUES ($1, $2, $3, $4, $5, $6, $7, (SELECT currency FROM businesses WHERE id = $1), $8, $9)
       ON CONFLICT (payment_line_id) DO UPDATE SET kind = EXCLUDED.kind, name = EXCLUDED.name, party_id = EXCLUDED.party_id,
         sessions_total = EXCLUDED.sessions_total, price_minor = EXCLUDED.price_minor, sold_at = EXCLUDED.sold_at, expires_on = EXCLUDED.expires_on
       WHERE (client_packages.kind, client_packages.name, client_packages.party_id, client_packages.sessions_total,
              client_packages.price_minor, client_packages.sold_at, client_packages.expires_on)
         IS DISTINCT FROM (EXCLUDED.kind, EXCLUDED.name, EXCLUDED.party_id, EXCLUDED.sessions_total,
              EXCLUDED.price_minor, EXCLUDED.sold_at, EXCLUDED.expires_on)`,
      [raw.businessId, p.kind, p.name, await this.ref(db, "parties", raw, d.partyRef), line.id, p.sessions, l.amountMinor, d.occurredAt, p.expiresOn ?? null],
    );
  }

  private async writeRefund(db: Db, raw: RawEvent, d: RefundDraft) {
    const paymentId = (await this.ref(db, "payments", raw, d.paymentRef))!;
    const ccy = await db.query("SELECT currency FROM payments WHERE id = $1", [paymentId]);
    const id = await this.upsert(db, "refunds", raw, d.externalId, {
      payment_id: paymentId, occurred_at: d.occurredAt, currency: ccy.rows[0].currency,
      amount_minor: d.amountMinor, tender: d.tender,
    });
    for (const l of d.lines) {
      const line = await db.query("SELECT id FROM payment_lines WHERE payment_id = $1 AND line_key = $2", [paymentId, l.paymentLineKey]);
      if (!line.rows[0]) throw new Error(`Refund names payment line ${l.paymentLineKey}, which does not exist`);
      await this.upsertChild(db, "refund_lines", "refund_id", id, l.key, raw.businessId, {
        payment_line_id: line.rows[0].id, amount_minor: l.amountMinor,
      });
    }
    await this.voidMissing(db, "refund_lines", "refund_id", id, d.lines.map((l) => l.key));
    return id;
  }

  private async writeFee(db: Db, raw: RawEvent, d: FeeDraft, adapterKey: string) {
    const payoutId = await this.payoutRef(db, raw, adapterKey, d.payoutRef);
    const ccy = await db.query("SELECT currency FROM businesses WHERE id = $1", [raw.businessId]);
    const id = await this.upsert(db, "fees", raw, d.externalId, {
      occurred_at: d.occurredAt, payment_id: await this.ref(db, "payments", raw, d.paymentRef), payout_id: payoutId,
      currency: ccy.rows[0].currency, amount_minor: d.amountMinor,
      category_id: d.categoryId ?? (await this.defaultCategory(db, raw, `fee:${d.kind ?? "processor"}`)),
    });
    if (payoutId) {
      await db.query("INSERT INTO payout_items (business_id, payout_id, fee_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
        raw.businessId, payoutId, id,
      ]);
    }
    return id;
  }

  private async writePayout(db: Db, raw: RawEvent, d: PayoutDraft, adapterKey: string) {
    const ccy = await db.query("SELECT currency FROM businesses WHERE id = $1", [raw.businessId]);
    const id = await this.upsert(db, "payouts", raw, d.externalId, {
      arrival_on: d.arrivalOn, status: d.status, destination_account_id: d.destinationAccountId ?? null,
      currency: ccy.rows[0].currency, gross_minor: d.grossMinor, fees_minor: d.feesMinor,
      refunds_minor: d.refundsMinor, net_minor: d.netMinor, sold_for_you: d.soldForYou ?? false,
    });
    // A deposit already matched to its bank line keeps the bank's date when the feed sends it again.
    await db.query(
      `UPDATE payouts p SET arrival_on = t.posted_on FROM bank_transactions t
        WHERE p.id = $2 AND p.business_id = $1 AND p.sold_for_you AND t.matched_payout_id = p.id
          AND t.voided_at IS NULL AND p.arrival_on <> t.posted_on`,
      [raw.businessId, id],
    );
    // Link payments and fees imported earlier that named this payout.
    await db.query(
      `INSERT INTO payout_items (business_id, payout_id, payment_id, fee_id)
       SELECT r.business_id, $2,
              CASE WHEN r.record_table = 'payments' THEN r.record_id END,
              CASE WHEN r.record_table = 'fees' THEN r.record_id END
         FROM external_refs r
        WHERE r.business_id = $1 AND r.record_table IN ('payments', 'fees')
          AND r.details->>'payoutRef' = $3 AND (r.source = $4 OR r.source LIKE $4 || ':%')
       ON CONFLICT DO NOTHING`,
      [raw.businessId, id, d.externalId, adapterKey],
    );
    await db.query(
      `UPDATE fees f SET payout_id = $2 FROM payout_items i
        WHERE f.business_id = $1 AND i.payout_id = $2 AND i.fee_id = f.id AND f.payout_id IS DISTINCT FROM $2`,
      [raw.businessId, id],
    );
    return id;
  }

  private async writeExpense(db: Db, raw: RawEvent, d: ExpenseDraft) {
    const ccy = await db.query("SELECT currency FROM businesses WHERE id = $1", [raw.businessId]);
    const id = await this.upsert(db, "expenses", raw, d.externalId, {
      incurred_on: d.incurredOn, vendor_party_id: await this.ref(db, "parties", raw, d.vendorRef),
      payment_account_id: d.paymentAccountId ?? null, currency: ccy.rows[0].currency,
      amount_minor: d.amountMinor, memo: d.memo ?? null,
    });
    for (const l of d.lines) {
      // No default category: an uncategorized expense line shows up for review.
      await this.upsertChild(db, "expense_lines", "expense_id", id, l.key, raw.businessId, {
        category_id: l.categoryId ?? null, amount_minor: l.amountMinor, business_use_bps: l.businessUseBps,
      });
    }
    await this.voidMissing(db, "expense_lines", "expense_id", id, d.lines.map((l) => l.key));
    return id;
  }

  private async writeBankTransaction(db: Db, raw: RawEvent, d: BankTransactionDraft) {
    const ccy = await db.query("SELECT currency FROM businesses WHERE id = $1", [raw.businessId]);
    return this.upsert(db, "bank_transactions", raw, d.externalId, {
      account_id: d.accountId, posted_on: d.postedOn, currency: ccy.rows[0].currency,
      amount_minor: d.amountMinor, description: d.description,
    });
  }

  /** Child rows (lines, tenders) are keyed by parent + stable key; re-import updates them in place. */
  private async upsertChild(
    db: Db, table: string, parentCol: string, parentId: string, key: string, businessId: string,
    cols: Record<string, unknown>, keyCol = "line_key",
  ) {
    const names = Object.keys(cols);
    const all = ["business_id", parentCol, keyCol, ...names];
    const params = [businessId, parentId, key, ...Object.values(cols)];
    const set = [...names.map((n) => `${n} = EXCLUDED.${n}`), "voided_at = NULL"].join(", ");
    const changed = [...names.map((n) => `${table}.${n} IS DISTINCT FROM EXCLUDED.${n}`), `${table}.voided_at IS NOT NULL`].join(" OR ");
    await db.query(
      `INSERT INTO ${table} (${all.join(", ")}) VALUES (${all.map((_, i) => `$${i + 1}`).join(", ")})
       ON CONFLICT (${parentCol}, ${keyCol}) DO UPDATE SET ${set} WHERE ${changed}`,
      params,
    );
  }

  /** Lines a new version no longer has are voided, never deleted. */
  private async voidMissing(db: Db, table: string, parentCol: string, parentId: string, keys: string[], keyCol = "line_key") {
    await db.query(
      `UPDATE ${table} SET voided_at = now() WHERE ${parentCol} = $1 AND voided_at IS NULL AND NOT (${keyCol} = ANY($2))`,
      [parentId, keys],
    );
  }
}
