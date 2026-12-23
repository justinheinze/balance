// Connecting a source, keeping its credentials encrypted, and syncing it.
// Platform-agnostic: it talks to adapters only through the Adapter interface.
//
// Credentials are encrypted with AES-256-GCM before they reach the database,
// with a key that lives only in the server's environment. They are decrypted
// in memory for one sync or disconnect, never returned to the browser, and
// never included in errors or logs.

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import {
  NeedsReauthError, SyncFailedError, type Adapter, type BusinessContext, type Connection, type ConnectOptions, type FinishConnectResult, type SourceAccount,
} from "./adapter";
import { applyAutoRules } from "./bank-actions";
import type { Actor, IngestResult, Ledger } from "./ledger";
import { STORE_COMMISSION_CHOICES, usesCommissionRate } from "./sources";

export interface SecretKey {
  id: string; // stored next to the ciphertext, so keys can be rotated
  key: Buffer; // 32 bytes
}

export class ConnectionError extends Error {}

// ---------------------------------------------------------------------------
// Encryption
// ---------------------------------------------------------------------------

/** iv (12 bytes) + auth tag (16 bytes) + ciphertext. */
export function encrypt(key: SecretKey, value: unknown, aad: string): Buffer {
  if (key.key.length !== 32) throw new Error("Secret key must be 32 bytes");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key.key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

export function decrypt(key: SecretKey, blob: Buffer, aad: string): unknown {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const decipher = createDecipheriv("aes-256-gcm", key.key, iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
  return JSON.parse(pt.toString("utf8"));
}

/** Binds ciphertext to its connection, so a row copied to another connection won't decrypt. */
const aadFor = (businessId: string, connectionId: string) => `connection:${businessId}:${connectionId}`;

async function storeSecret(db: pg.ClientBase, key: SecretKey, businessId: string, connectionId: string, value: unknown) {
  const ciphertext = encrypt(key, value, aadFor(businessId, connectionId));
  const { rows } = await db.query(
    `INSERT INTO connection_secrets (business_id, connection_id, key_id, ciphertext) VALUES ($1, $2, $3, $4)
     ON CONFLICT (connection_id) DO UPDATE SET key_id = EXCLUDED.key_id, ciphertext = EXCLUDED.ciphertext
     RETURNING id`,
    [businessId, connectionId, key.id, ciphertext],
  );
  return rows[0].id as string;
}

async function readSecret(db: pg.ClientBase, keys: SecretKey[], businessId: string, connectionId: string): Promise<unknown | undefined> {
  const { rows } = await db.query("SELECT key_id, ciphertext FROM connection_secrets WHERE connection_id = $1 AND business_id = $2", [
    connectionId, businessId,
  ]);
  if (!rows[0]) return undefined;
  const key = keys.find((k) => k.id === rows[0].key_id);
  if (!key) throw new ConnectionError("The key that encrypted this connection's credentials isn't configured.");
  return decrypt(key, rows[0].ciphertext, aadFor(businessId, connectionId));
}

// ---------------------------------------------------------------------------
// Connecting
// ---------------------------------------------------------------------------

const hashState = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Starts connecting: makes a pending connection, keeps the adapter's pending
 * values encrypted, and returns where to send the owner. The state handed to
 * the source is "<connection id>.<random>"; only its hash is stored.
 */
export async function startConnect(
  db: pg.ClientBase, keys: SecretKey[], adapter: Adapter, business: BusinessContext,
  urls: { callbackUrl: string; webhookUrl?: string },
  /** For sources with setup.signIn: the keys the owner entered, and settings to keep on the connection. */
  extra: { keys?: Record<string, string>; settings?: Record<string, unknown> } = {},
): Promise<{ connectionId: string; redirectUrl: string }> {
  if (!adapter.setup || !adapter.finishConnect) throw new ConnectionError(`${adapter.displayName} isn't a source you connect.`);
  if (adapter.setup.signIn && !extra.keys) throw new ConnectionError(`Enter the keys for ${adapter.displayName} first.`);
  const ownKeys = adapter.setup.signIn ? cleanKeys(adapter, extra.keys!) : undefined;
  const nonce = randomBytes(24).toString("base64url");
  // Signing in again where the sign-in expired reuses that connection, so its place in the feed is kept.
  const again = ownKeys ? (await db.query(
    `UPDATE connections SET status = 'pending', settings = settings || $3::jsonb
      WHERE id = (SELECT id FROM connections WHERE business_id = $1 AND adapter_key = $2 AND status = 'needs_reauth' ORDER BY created_at DESC LIMIT 1)
      RETURNING id`,
    [business.businessId, adapter.key, { stateHash: hashState(nonce) }],
  )).rows[0]?.id as string | undefined : undefined;
  const connectionId = again ?? (await db.query(
    `INSERT INTO connections (business_id, adapter_key, display_name, status, settings)
     VALUES ($1, $2, $3, 'pending', $4) RETURNING id`,
    [business.businessId, adapter.key, adapter.displayName, { ...(extra.settings ?? {}), stateHash: hashState(nonce) }],
  )).rows[0].id as string;
  const options: ConnectOptions = {
    redirectUri: urls.callbackUrl, state: `${connectionId}.${nonce}`, webhookUrl: urls.webhookUrl, ...(ownKeys ? { keys: ownKeys } : {}),
  };
  const result = await adapter.connect(business, options);
  if (!result.redirectUrl) throw new ConnectionError(`${adapter.displayName} didn't return a sign-in link.`);
  if (result.pending !== undefined) {
    const ref = await storeSecret(db, keys[0]!, business.businessId, connectionId, { pending: result.pending });
    await db.query("UPDATE connections SET credentials_ref = $2 WHERE id = $1", [connectionId, ref]);
  }
  return { connectionId, redirectUrl: result.redirectUrl };
}

/** Splits a state value and checks it against the pending connection. Returns the connection id. */
export async function checkState(db: pg.ClientBase, businessId: string, state: string): Promise<string> {
  const [connectionId, nonce] = state.split(".");
  if (!connectionId || !nonce || !/^[0-9a-f-]{36}$/.test(connectionId)) throw new ConnectionError("That sign-in link isn't valid.");
  const { rows } = await db.query(
    "SELECT settings->>'stateHash' AS h FROM connections WHERE id = $1 AND business_id = $2 AND status = 'pending'",
    [connectionId, businessId],
  );
  const want = rows[0]?.h as string | undefined;
  const got = hashState(nonce);
  if (!want || want.length !== got.length || !timingSafeEqual(Buffer.from(want), Buffer.from(got)))
    throw new ConnectionError("That sign-in link has expired or was already used. Start connecting again.");
  return connectionId;
}

/**
 * Finishes connecting: the adapter trades the callback for credentials, the
 * credentials are stored encrypted, any accounts it reports are created, and
 * the connection becomes active.
 */
export async function finishConnect(
  db: pg.ClientBase, keys: SecretKey[], adapter: Adapter, business: BusinessContext, connectionId: string, params: Record<string, string>,
): Promise<void> {
  const pending = ((await readSecret(db, keys, business.businessId, connectionId)) as { pending?: unknown } | undefined)?.pending;
  const done = await adapter.finishConnect!(params, pending, business);
  await activate(db, keys, business, connectionId, done);
}

/**
 * Connects a source with keys the owner made at the source (no sign-in page).
 * The adapter tests them first; nothing is stored if they don't work. Reuses
 * the source's connection when it's waiting for new keys, or was only used for
 * file uploads so far, so earlier imports stay with it. Returns its id.
 */
export async function connectWithKeys(
  db: pg.ClientBase, keys: SecretKey[], adapter: Adapter, business: BusinessContext,
  values: Record<string, string>, settings: Record<string, unknown> = {},
): Promise<string> {
  if (!adapter.setup?.keyFields?.length || !adapter.connectWithKeys) throw new ConnectionError(`${adapter.displayName} isn't connected with keys.`);
  const clean = cleanKeys(adapter, values);
  const done = await adapter.connectWithKeys(clean, business);
  const reuse = (await db.query(
    `SELECT id FROM connections WHERE business_id = $1 AND adapter_key = $2
        AND (status = 'needs_reauth' OR (status = 'active' AND credentials_ref IS NULL))
      ORDER BY (status = 'needs_reauth') DESC, created_at LIMIT 1`,
    [business.businessId, adapter.key],
  )).rows[0]?.id as string | undefined;
  const connectionId = reuse ?? (await db.query(
    `INSERT INTO connections (business_id, adapter_key, display_name, status, settings)
     VALUES ($1, $2, $3, 'pending', '{}') RETURNING id`,
    [business.businessId, adapter.key, adapter.displayName],
  )).rows[0].id as string;
  if (reuse) await db.query("UPDATE connections SET connected_by = app.current_user_id() WHERE id = $1", [reuse]);
  await activate(db, keys, business, connectionId, { ...done, settings: { ...settings, ...(done.settings ?? {}) } });
  return connectionId;
}

/** The adapter's key fields from what the owner typed: trimmed, each one filled in and not too long. */
function cleanKeys(adapter: Adapter, values: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const f of adapter.setup?.keyFields ?? []) {
    const v = (values[f.name] ?? "").trim();
    if (!v) throw new ConnectionError(`Enter the ${f.label.toLowerCase()}.`);
    if (v.length > 10_000) throw new ConnectionError(`The ${f.label.toLowerCase()} is too long.`);
    clean[f.name] = v;
  }
  return clean;
}

/** Stores the credentials encrypted, creates any accounts the source reports, and makes the connection active. */
async function activate(db: pg.ClientBase, keys: SecretKey[], business: BusinessContext, connectionId: string, done: FinishConnectResult) {
  const accountMap = await createAccounts(db, business, done.accounts ?? []);
  const ref = await storeSecret(db, keys[0]!, business.businessId, connectionId, done.credentials);
  try {
    await db.query(
      `UPDATE connections SET status = 'active', credentials_ref = $2, external_account_ref = $3,
              display_name = coalesce($4, display_name),
              settings = (settings - 'stateHash') || $5::jsonb, last_sync_error = NULL
        WHERE id = $1`,
      [connectionId, ref, done.externalAccountRef, done.displayName ?? null, { ...(done.settings ?? {}), accountMap }],
    );
  } catch (e) {
    if ((e as { code?: string }).code === "23505")
      throw new ConnectionError("That account is already connected, to this business or another one. Disconnect it there first.");
    throw e;
  }
}

/** Creates ledger accounts (nickname and last four only) for the source's accounts, reusing any with the same nickname and last four. */
async function createAccounts(db: pg.ClientBase, business: BusinessContext, accounts: SourceAccount[]) {
  const map: Record<string, string> = {};
  for (const a of accounts) {
    const lastFour = a.lastFour && /^\d{4}$/.test(a.lastFour) ? a.lastFour : null;
    const existing = await db.query(
      `SELECT id FROM accounts WHERE business_id = $1 AND archived_at IS NULL AND lower(nickname) = lower($2)
         AND last_four IS NOT DISTINCT FROM $3 LIMIT 1`,
      [business.businessId, a.nickname.slice(0, 60), lastFour],
    );
    map[a.externalId] =
      existing.rows[0]?.id ??
      (await db.query(
        `INSERT INTO accounts (business_id, type, nickname, last_four, currency) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [business.businessId, a.type, a.nickname.slice(0, 60), lastFour, business.currency],
      )).rows[0].id;
  }
  return map;
}

/**
 * Changes the commission rate a connected store's feed uses. Each recorded
 * month keeps the rate it was recorded with, so only later months follow it.
 * The caller checks the member may manage connections: the database also lets
 * a bookkeeper update one, for imports and syncs.
 */
export async function setCommissionRate(
  db: pg.ClientBase, adapterFor: (key: string) => Adapter, businessId: string, connectionId: string, rate: string,
): Promise<void> {
  if (!STORE_COMMISSION_CHOICES.some((c) => c.value === rate)) throw new ConnectionError("Choose one of the commission rates.");
  const { rows } = await db.query(
    `SELECT adapter_key FROM connections
      WHERE id = $1 AND business_id = $2 AND status IN ('active', 'needs_reauth') AND credentials_ref IS NOT NULL`,
    [connectionId, businessId],
  );
  if (!rows[0]) throw new ConnectionError("Connection not found.");
  if (!usesCommissionRate(adapterFor(rows[0].adapter_key))) throw new ConnectionError("That source doesn't use a commission rate.");
  await db.query("UPDATE connections SET settings = settings || $3::jsonb WHERE id = $1 AND business_id = $2", [
    connectionId, businessId, { commissionBps: Number(rate) },
  ]);
}

// ---------------------------------------------------------------------------
// Syncing
// ---------------------------------------------------------------------------

export interface SyncOutcome {
  ok: boolean;
  needsReauth?: boolean;
  error?: string;
  ingest?: Pick<IngestResult, "inserted" | "duplicates" | "retried"> & { failed: number };
  autoApplied?: number;
}

interface SyncDeps {
  ledger: Ledger;
  keys: SecretKey[];
  adapterFor(key: string): Adapter;
  entry: { adapter: Adapter; connection: Connection };
}

/** Pulls everything new from one connection and runs it through the pipeline, as the given member. */
export async function syncConnection(deps: SyncDeps, actor: Actor, connectionId: string): Promise<SyncOutcome> {
  return deps.ledger.tx(actor, async (db) => {
    const { rows } = await db.query(
      `SELECT id, adapter_key, settings, sync_cursor, status FROM connections WHERE id = $1 AND business_id = $2 FOR UPDATE`,
      [connectionId, actor.businessId],
    );
    const row = rows[0];
    if (!row) throw new ConnectionError("Connection not found.");
    if (row.status !== "active") return { ok: false, error: "This connection isn't active." };
    const adapter = deps.adapterFor(row.adapter_key);
    const connection: Connection = {
      id: row.id, businessId: actor.businessId, adapterKey: row.adapter_key, settings: row.settings, syncCursor: row.sync_cursor,
    };
    let result;
    try {
      const credentials = await readSecret(db, deps.keys, actor.businessId, connectionId);
      result = await adapter.sync({ ...connection, credentials }, row.sync_cursor);
    } catch (e) {
      // A refreshed token the source already swapped for the old one is kept even though the sync failed.
      if (e instanceof SyncFailedError && e.credentials !== undefined) await storeSecret(db, deps.keys[0]!, actor.businessId, connectionId, e.credentials);
      const needsReauth = e instanceof NeedsReauthError || (e instanceof SyncFailedError && e.cause instanceof NeedsReauthError);
      const error = needsReauth ? "Authorization expired or was revoked." : safeMessage(e);
      await db.query(
        `UPDATE connections SET last_sync_error = $2, last_synced_at = now(),
                status = CASE WHEN $3 THEN 'needs_reauth'::connection_status ELSE status END WHERE id = $1`,
        [connectionId, error, needsReauth],
      );
      return { ok: false, needsReauth, error };
    }
    if (result.credentials !== undefined) await storeSecret(db, deps.keys[0]!, actor.businessId, connectionId, result.credentials);
    const ingest = await deps.ledger.ingestIn(db as pg.PoolClient, actor, adapter, connection, result.events);
    await db.query(
      "UPDATE connections SET sync_cursor = $2, last_synced_at = now(), last_sync_error = NULL WHERE id = $1",
      [connectionId, JSON.stringify(result.nextCursor ?? null)],
    );
    const autoApplied = await applyAutoRules(db, deps, actor);
    return {
      ok: true, autoApplied,
      ingest: { inserted: ingest.inserted, duplicates: ingest.duplicates, retried: ingest.retried, failed: ingest.failed.length },
    };
  });
}

/** Revokes access at the source, deletes the stored credentials, and marks the connection disconnected. History stays. */
export async function disconnect(deps: Omit<SyncDeps, "entry">, actor: Actor, connectionId: string): Promise<void> {
  await deps.ledger.tx(actor, async (db) => {
    const { rows } = await db.query("SELECT id, adapter_key, settings, sync_cursor FROM connections WHERE id = $1 AND business_id = $2", [
      connectionId, actor.businessId,
    ]);
    if (!rows[0]) throw new ConnectionError("Connection not found.");
    const adapter = deps.adapterFor(rows[0].adapter_key);
    let credentials: unknown;
    try {
      credentials = await readSecret(db, deps.keys, actor.businessId, connectionId);
    } catch {
      credentials = undefined; // can't decrypt: still remove what we hold
    }
    if (credentials !== undefined && !(credentials as { pending?: unknown })?.pending) {
      await adapter
        .disconnect({ id: connectionId, businessId: actor.businessId, adapterKey: adapter.key, settings: rows[0].settings, syncCursor: rows[0].sync_cursor, credentials })
        .catch(() => {}); // revoke is best effort; the credentials are deleted below either way
    }
    await db.query("DELETE FROM connection_secrets WHERE connection_id = $1 AND business_id = $2", [connectionId, actor.businessId]);
    await db.query("UPDATE connections SET status = 'disconnected', credentials_ref = NULL, last_sync_error = NULL WHERE id = $1", [connectionId]);
  });
}

/** Error text safe to store and show: no URLs with query strings, no long tokens. */
export function safeMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw
    .replace(/https?:\/\/\S+/g, "(link)")
    .replace(/[A-Za-z0-9_\-]{24,}/g, "…")
    .slice(0, 300);
}
