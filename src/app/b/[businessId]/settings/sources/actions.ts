"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getAdapter } from "@/adapters/registry";
import { AdapterInputError, NeedsReauthError } from "@/core/adapter";
import { ConnectionError, connectWithKeys, disconnect, finishConnect, setCommissionRate, startConnect, syncConnection } from "@/core/connections";
import { LimitError } from "@/core/limits";
import { needRoomToConnect } from "@/lib/limits";
import { can } from "@/core/roles";
import { DEFAULT_STORE_COMMISSION_BPS, toProfileColumns } from "@/core/sources";
import { ledger } from "@/lib/db";
import { appOrigin, CONNECT_COOKIE, feedDeps, secretKeys } from "@/lib/feeds";
import { requireMembership } from "@/lib/session";
import { parseSourcesForm } from "@/lib/sources";

const UUID = /^[0-9a-f-]{36}$/;
const KEY = /^[a-z][a-z0-9_-]*$/;
const page = (b: string, q = "") => `/b/${b}/settings/sources${q ? `?${q}` : ""}`;
const msg = (e: unknown, fallback: string) => (e instanceof ConnectionError || e instanceof AdapterInputError || e instanceof LimitError ? e.message : fallback);

export async function saveSourceAnswers(businessId: string, form: FormData) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageConnections")) return;
  const parsed = parseSourcesForm(form);
  if (!parsed.success) redirect(page(businessId, "error=" + encodeURIComponent(parsed.error.issues[0]?.message ?? "Check your answers.")));
  const s = toProfileColumns(parsed.data);
  await ledger.tx(m.actor, (db) =>
    db.query(
      `UPDATE business_profiles SET payment_channels = $2, card_processor_key = $3, booking_platform_key = $4,
         booking_platform_name = $5, bank_feed_mode = $6::bank_feed_mode, updated_by = $7, previous_software = $8,
         app_store_keys = $9, reseller_key = $10, reseller_name = $11, store_commission_bps = $12, marketplace_keys = $13 WHERE business_id = $1`,
      [businessId, s.payment_channels, s.card_processor_key, s.booking_platform_key, s.booking_platform_name, s.bank_feed_mode, m.actor.userId, s.previous_software,
        s.app_store_keys, s.reseller_key, s.reseller_name, s.store_commission_bps, s.marketplace_keys],
    ),
  );
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(page(businessId, "saved=1"));
}

export async function connectSource(businessId: string, adapterKey: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageConnections") || !KEY.test(adapterKey)) return;
  let url: string;
  try {
    const adapter = getAdapter(adapterKey);
    const origin = await appOrigin();
    await needRoomToConnect(businessId);
    const started = await ledger.tx(m.actor, async (db) =>
      startConnect(db, secretKeys(), adapter, await ledger.businessContext(db, m.actor), {
        callbackUrl: `${origin}/api/connect/${adapter.key}/callback`,
        webhookUrl: adapter.handleSourceWebhook ? `${origin}/api/webhooks/${adapter.key}` : undefined,
      }),
    );
    url = started.redirectUrl;
  } catch (e) {
    redirect(page(businessId, "error=" + encodeURIComponent(msg(e, "Couldn't start connecting. Check the server settings for this source."))));
  }
  (await cookies()).set(CONNECT_COOKIE, businessId, { httpOnly: true, secure: true, sameSite: "lax", maxAge: 60 * 30, path: "/api/connect" });
  redirect(url);
}

/** For sources connected with keys made at the source: checks them, stores them encrypted, and runs the first sync. */
export async function connectKeys(businessId: string, adapterKey: string, form: FormData) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageConnections") || !KEY.test(adapterKey)) return;
  if (getAdapterOrNull(adapterKey)?.setup?.signIn) return signInWithKeys(m, businessId, adapterKey, form);
  let connectionId: string;
  try {
    const adapter = getAdapter(adapterKey);
    const values: Record<string, string> = {};
    for (const f of adapter.setup?.keyFields ?? []) values[f.name] = String(form.get(f.name) ?? "");
    await needRoomToConnect(businessId);
    connectionId = await ledger.tx(m.actor, async (db) => {
      // Keep the commission rate last used for this store, else the one from onboarding.
      const { rows } = await db.query(
        `SELECT coalesce(
            (SELECT (settings->>'commissionBps')::int FROM connections WHERE business_id = $1 AND adapter_key = $2 AND settings ? 'commissionBps'
              ORDER BY updated_at DESC NULLS LAST LIMIT 1),
            (SELECT store_commission_bps FROM business_profiles WHERE business_id = $1)) AS bps,
          (SELECT business_type::text FROM business_profiles WHERE business_id = $1) AS business_type`,
        [businessId, adapter.key],
      );
      // The commission rate for a store; the kind of business for a processor, so its sales land as the right kind.
      const settings = adapter.setup?.kind === "app_store"
        ? { commissionBps: rows[0]?.bps ?? DEFAULT_STORE_COMMISSION_BPS }
        : { businessType: rows[0]?.business_type ?? undefined };
      return connectWithKeys(db, secretKeys(), adapter, await ledger.businessContext(db, m.actor), values, settings);
    });
  } catch (e) {
    redirect(page(businessId, "error=" + encodeURIComponent(e instanceof NeedsReauthError
      ? "Those keys weren't accepted. Check the IDs and paste the private key again."
      : msg(e, "Couldn't connect with those keys. Check them and try again."))));
  }
  await syncConnection(feedDeps(businessId), m.actor, connectionId).catch(() => {});
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(page(businessId, `connected=${connectionId}`));
}

const getAdapterOrNull = (key: string) => {
  try {
    return getAdapter(key);
  } catch {
    return null;
  }
};

/**
 * For sources connected through the owner's own app there (keys, then a
 * sign-in): keeps the keys with the pending connection and sends the owner to
 * sign in. Records already brought in from that source's reports stay; the
 * feed starts the day after the last of them, so nothing comes in twice.
 */
async function signInWithKeys(m: Awaited<ReturnType<typeof requireMembership>>, businessId: string, adapterKey: string, form: FormData) {
  let url: string;
  try {
    const adapter = getAdapter(adapterKey);
    const values: Record<string, string> = {};
    for (const f of adapter.setup?.keyFields ?? []) values[f.name] = String(form.get(f.name) ?? "");
    const origin = await appOrigin();
    await needRoomToConnect(businessId);
    const started = await ledger.tx(m.actor, async (db) => {
      const { rows } = await db.query(
        `SELECT max(payload->>'on') AS through FROM raw_events WHERE business_id = $1 AND source = $2 AND payload->>'on' ~ '^\\d{4}-\\d{2}-\\d{2}$'`,
        [businessId, adapter.key],
      );
      const through = rows[0]?.through as string | null;
      return startConnect(db, secretKeys(), adapter, await ledger.businessContext(db, m.actor), {
        callbackUrl: `${origin}/api/connect/${adapter.key}/callback`,
      }, { keys: values, settings: through ? { uploadedThrough: through } : {} });
    });
    url = started.redirectUrl;
  } catch (e) {
    redirect(page(businessId, "error=" + encodeURIComponent(msg(e, "Couldn't start connecting. Check the keys and try again."))));
  }
  (await cookies()).set(CONNECT_COOKIE, businessId, { httpOnly: true, secure: true, sameSite: "lax", maxAge: 60 * 30, path: "/api/connect" });
  redirect(url);
}

/** For sources whose sign-in page may not send the owner back: check whether it finished. */
export async function finishPending(businessId: string, connectionId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageConnections") || !UUID.test(connectionId)) return;
  try {
    await ledger.tx(m.actor, async (db) => {
      const { rows } = await db.query("SELECT adapter_key FROM connections WHERE id = $1 AND business_id = $2 AND status = 'pending'", [connectionId, businessId]);
      if (!rows[0]) throw new ConnectionError("That connection isn't waiting to finish.");
      await finishConnect(db, secretKeys(), getAdapter(rows[0].adapter_key), await ledger.businessContext(db, m.actor), connectionId, {});
    });
  } catch (e) {
    redirect(page(businessId, "error=" + encodeURIComponent(msg(e, "It hasn't finished yet. Complete the sign-in first."))));
  }
  await syncConnection(feedDeps(businessId), m.actor, connectionId).catch(() => {});
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(page(businessId, `connected=${connectionId}`));
}

export async function syncNow(businessId: string, connectionId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "syncConnections") || !UUID.test(connectionId)) return;
  let q: string;
  try {
    const r = await syncConnection(feedDeps(businessId), m.actor, connectionId);
    q = r.ok
      ? `synced=${r.ingest!.inserted + r.ingest!.retried}&auto=${r.autoApplied ?? 0}&failed=${r.ingest!.failed}`
      : "error=" + encodeURIComponent(r.error ?? "Sync didn't finish.");
  } catch (e) {
    q = "error=" + encodeURIComponent(msg(e, "Sync didn't finish. Try again in a minute."));
  }
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(page(businessId, q));
}

/** Changes the commission rate a connected store's feed uses for the months it records from now on. */
export async function changeCommissionRate(businessId: string, connectionId: string, form: FormData) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageConnections") || !UUID.test(connectionId)) return;
  try {
    await ledger.tx(m.actor, (db) => setCommissionRate(db, getAdapter, businessId, connectionId, String(form.get("commissionBps") ?? "")));
  } catch (e) {
    redirect(page(businessId, "error=" + encodeURIComponent(msg(e, "Couldn't change the commission rate. Try again."))));
  }
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(page(businessId, "rate=1"));
}

export async function disconnectSource(businessId: string, connectionId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageConnections") || !UUID.test(connectionId)) return;
  await disconnect(feedDeps(businessId), m.actor, connectionId);
  revalidatePath(`/b/${businessId}`, "layout");
  redirect(page(businessId, "disconnected=1"));
}
