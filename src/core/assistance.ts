// Assistance settings, the business's own AI keys, the usage log and the
// monthly cap. Platform-agnostic: adapters arrive as a list and are picked by
// capability; keys are stored by adapter key.
//
// Keys are encrypted with the same AES-256-GCM key and format as source
// credentials (connections.ts), bound to their business and adapter so a row
// copied elsewhere won't decrypt. They are decrypted in memory for one call,
// never returned to the browser, and never logged.

import type pg from "pg";
import { DateTime } from "luxon";
import { together, type Statement } from "./ahead";
import { AI_FEATURES, AI_FEATURE_KEYS, AiError, type AiAdapter, type AiCapability, type AiFeature, type AiUsage } from "./assist";
import { decrypt, encrypt, type SecretKey } from "./connections";
import type { Actor, Ledger } from "./ledger";

export { AI_FEATURES, AI_FEATURE_KEYS, type AiFeature } from "./assist";

export interface AssistanceSettings {
  features: Record<AiFeature, boolean>;
  sendPhotos: boolean;
  assistants: boolean;
  capMinor: number;
}

export interface StoredKey {
  adapterKey: string;
  hint: string;
  updatedAt: string;
}

export interface Assistance {
  settings: AssistanceSettings;
  keys: StoredKey[];
  /** Spent this calendar month in the business's time zone, in millionths of a dollar. */
  spentMicros: number;
}

export class AssistanceError extends Error {}

const MICROS_PER_MINOR = 10_000; // one cent is 10,000 millionths of a dollar

export async function loadAssistance(db: pg.ClientBase, businessId: string): Promise<Assistance> {
  return assistanceFrom(await together(db, assistanceQuestions(businessId)));
}

/** What loadAssistance asks, for a caller that sends the questions itself (Ledger.ask). */
export function assistanceQuestions(businessId: string): Statement[] {
  return [
    {
      text: `SELECT ai_receipts, ai_categories, ai_import_mapping, ai_questions, ai_send_photos, ai_assistants, ai_monthly_cap_minor
               FROM business_profiles WHERE business_id = $1`,
      values: [businessId],
    },
    // Bookkeepers can read keys (the helpers they use call the model); others see none.
    { text: "SELECT adapter_key, hint, updated_at FROM ai_keys WHERE business_id = $1 ORDER BY adapter_key", values: [businessId] },
    SPENT_THIS_MONTH(businessId),
  ];
}

/** The answers to assistanceQuestions, in order. */
export function assistanceFrom(answers: Pick<pg.QueryResult, "rows">[]): Assistance {
  const p = answers[0]!.rows[0] ?? {};
  const settings: AssistanceSettings = {
    features: Object.fromEntries(AI_FEATURE_KEYS.map((f) => [f, p[AI_FEATURES[f].column] === true])) as Record<AiFeature, boolean>,
    sendPhotos: p.ai_send_photos === true,
    assistants: p.ai_assistants === true,
    capMinor: p.ai_monthly_cap_minor === undefined ? 1000 : Number(p.ai_monthly_cap_minor),
  };
  const keys = answers[1]!.rows.map((r) => ({ adapterKey: r.adapter_key, hint: r.hint, updatedAt: new Date(r.updated_at).toISOString() }));
  return { settings, keys, spentMicros: Number(answers[2]!.rows[0]!.spent) };
}

export async function saveAssistanceSettings(db: pg.ClientBase, businessId: string, s: AssistanceSettings): Promise<void> {
  if (!Number.isInteger(s.capMinor) || s.capMinor < 0 || s.capMinor > 100_000) throw new AssistanceError("Set a monthly cap between $0 and $1,000.");
  const { rowCount } = await db.query(
    `UPDATE business_profiles SET ai_receipts = $2, ai_categories = $3, ai_import_mapping = $4, ai_questions = $5,
            ai_send_photos = $6, ai_assistants = $7, ai_monthly_cap_minor = $8, updated_by = app.current_user_id()
      WHERE business_id = $1`,
    [businessId, s.features.receipts, s.features.categories, s.features.import_mapping, s.features.questions, s.sendPhotos, s.assistants, s.capMinor],
  );
  if (!rowCount) throw new AssistanceError("Only the owner can change assistance settings.");
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

const aadFor = (businessId: string, adapterKey: string) => `ai-key:${businessId}:${adapterKey}`;

export function keyHint(apiKey: string): string {
  const tail = apiKey.replace(/[^A-Za-z0-9_-]/g, "").slice(-4);
  return tail.padStart(4, "_");
}

function cleanKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length < 12 || trimmed.length > 400 || /\s/.test(trimmed)) throw new AssistanceError("That doesn't look like an API key.");
  return trimmed;
}

/**
 * Checks the key with the provider (outside any transaction), then stores it
 * encrypted, replacing any key the business had for that provider.
 */
export async function checkAndSaveAiKey(deps: Pick<AiDeps, "ledger" | "keys">, actor: Actor, adapter: AiAdapter, apiKey: string): Promise<void> {
  const trimmed = cleanKey(apiKey);
  try {
    await adapter.checkKey(trimmed);
  } catch (e) {
    throw new AssistanceError(e instanceof AiError ? e.message : "The key couldn't be checked.");
  }
  await deps.ledger.tx(actor, (db) => saveAiKey(db, deps.keys, adapter.key, actor.businessId, trimmed));
}

/** Stores a key encrypted. Callers check it with the provider first (checkAndSaveAiKey). */
export async function saveAiKey(db: pg.ClientBase, keys: SecretKey[], adapterKey: string, businessId: string, apiKey: string): Promise<void> {
  const trimmed = cleanKey(apiKey);
  const adapter = { key: adapterKey };
  const key = keys[0];
  if (!key) throw new AssistanceError("Key storage isn't configured.");
  const hint = keyHint(trimmed);
  const had = (await db.query("SELECT 1 FROM ai_keys WHERE business_id = $1 AND adapter_key = $2", [businessId, adapter.key])).rowCount;
  const ciphertext = encrypt(key, trimmed, aadFor(businessId, adapter.key));
  try {
    await db.query(
      `INSERT INTO ai_keys (business_id, adapter_key, key_id, ciphertext, hint) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (business_id, adapter_key) DO UPDATE
         SET key_id = EXCLUDED.key_id, ciphertext = EXCLUDED.ciphertext, hint = EXCLUDED.hint, added_by = app.current_user_id()`,
      [businessId, adapter.key, key.id, ciphertext, hint],
    );
    await db.query("INSERT INTO ai_key_events (business_id, adapter_key, action, hint) VALUES ($1, $2, $3, $4)", [
      businessId, adapter.key, had ? "replaced" : "added", hint,
    ]);
  } catch (e) {
    if ((e as { code?: string }).code === "42501") throw new AssistanceError("Only the owner can add keys.");
    throw e;
  }
}

export async function removeAiKey(db: pg.ClientBase, businessId: string, adapterKey: string): Promise<void> {
  const { rows } = await db.query("DELETE FROM ai_keys WHERE business_id = $1 AND adapter_key = $2 RETURNING hint", [businessId, adapterKey]);
  if (!rows[0]) throw new AssistanceError("Only the owner can remove keys.");
  await db.query("INSERT INTO ai_key_events (business_id, adapter_key, action, hint) VALUES ($1, $2, 'removed', $3)", [
    businessId, adapterKey, rows[0].hint,
  ]);
}

async function readAiKey(db: pg.ClientBase, keys: SecretKey[], businessId: string, adapterKey: string): Promise<string | undefined> {
  const { rows } = await db.query("SELECT key_id, ciphertext FROM ai_keys WHERE business_id = $1 AND adapter_key = $2", [businessId, adapterKey]);
  if (!rows[0]) return undefined;
  const key = keys.find((k) => k.id === rows[0].key_id);
  if (!key) throw new AssistanceError("The key that encrypted this AI key isn't configured.");
  return decrypt(key, rows[0].ciphertext, aadFor(businessId, adapterKey)) as string;
}

// ---------------------------------------------------------------------------
// Usage and the monthly cap
// ---------------------------------------------------------------------------

/** What the helpers have cost since the month began, by the business's own calendar (UTC when it has no time zone to read). */
const SPENT_THIS_MONTH = (businessId: string): Statement => ({
  text: `WITH zone AS (SELECT coalesce((SELECT time_zone FROM businesses WHERE id = $1), 'UTC') AS tz)
         SELECT coalesce(sum(u.cost_micros), 0)::bigint AS spent
           FROM ai_usage u, zone
          WHERE u.business_id = $1 AND u.at >= date_trunc('month', now() AT TIME ZONE zone.tz) AT TIME ZONE zone.tz`,
  values: [businessId],
});

export async function spentThisMonth(db: pg.ClientBase, businessId: string): Promise<number> {
  const q = SPENT_THIS_MONTH(businessId);
  return Number((await db.query(q.text, q.values)).rows[0].spent);
}

async function recordUsage(db: pg.ClientBase, businessId: string, feature: AiFeature | "key_check", adapterKey: string, usage: AiUsage | undefined, ok: boolean) {
  await db.query(
    `INSERT INTO ai_usage (business_id, feature, adapter_key, model, input_tokens, output_tokens, cost_micros, ok)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [businessId, feature, adapterKey, usage?.model ?? "unknown", usage?.inputTokens ?? 0, usage?.outputTokens ?? 0, usage?.costMicros ?? 0, ok],
  );
}

export interface AiDeps {
  ledger: Ledger;
  keys: SecretKey[];
  adapters: AiAdapter[];
}

export type Unavailable = { reason: "off" | "no_key" | "over_cap"; message: string };

/** Why a feature can't run right now, or null when it can. */
export async function whyUnavailable(db: pg.ClientBase, adapters: AiAdapter[], businessId: string, feature: AiFeature, need?: AiCapability): Promise<Unavailable | null> {
  return whyNot(await loadAssistance(db, businessId), adapters, feature, need);
}

/** whyUnavailable for settings already read, so asking about two capabilities reads them once. */
export function whyNot(a: Assistance, adapters: AiAdapter[], feature: AiFeature, need?: AiCapability): Unavailable | null {
  if (!a.settings.features[feature]) return { reason: "off", message: `${AI_FEATURES[feature].label} is turned off in Settings, AI.` };
  const capability = need ?? AI_FEATURES[feature].needs;
  if (!adapters.some((ad) => ad.capabilities.includes(capability) && a.keys.some((k) => k.adapterKey === ad.key))) {
    return { reason: "no_key", message: "Add a key that can do this in Settings, AI." };
  }
  if (a.spentMicros >= a.settings.capMinor * MICROS_PER_MINOR) {
    return { reason: "over_cap", message: "This month's assistance budget is used up. The owner can raise it in Settings, AI." };
  }
  return null;
}

/**
 * Runs one model call for a feature: checks the feature is on, finds a
 * provider with a key that has the capability, checks the monthly cap, and
 * logs usage whether the call worked or not. The key is decrypted in its own
 * short transaction and the model call runs outside any transaction, so a
 * slow provider never holds a database connection.
 */
export async function withAi<T extends { usage: AiUsage }>(
  deps: AiDeps, actor: Actor, feature: AiFeature, need: AiCapability,
  call: (adapter: AiAdapter, apiKey: string) => Promise<T>,
): Promise<T> {
  const { adapter, apiKey } = await deps.ledger.tx(actor, async (db) => {
    const why = await whyUnavailable(db, deps.adapters, actor.businessId, feature, need);
    if (why) throw new AssistanceError(why.message);
    const stored = new Set((await db.query("SELECT adapter_key FROM ai_keys WHERE business_id = $1", [actor.businessId])).rows.map((r) => r.adapter_key));
    const adapter = deps.adapters.find((ad) => ad.capabilities.includes(need) && stored.has(ad.key))!;
    return { adapter, apiKey: (await readAiKey(db, deps.keys, actor.businessId, adapter.key))! };
  });
  try {
    const out = await call(adapter, apiKey);
    await deps.ledger.tx(actor, (db) => recordUsage(db, actor.businessId, feature, adapter.key, out.usage, true));
    return out;
  } catch (e) {
    await deps.ledger.tx(actor, (db) => recordUsage(db, actor.businessId, feature, adapter.key, e instanceof AiError ? e.usage : undefined, false))
      .catch(() => {});
    throw e;
  }
}
