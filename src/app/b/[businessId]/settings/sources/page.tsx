import { Fragment } from "react";
import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { CheckCircle2, CircleDashed, FileUp, HandCoins, PlugZap, RefreshCw, TriangleAlert, Unplug } from "lucide-react";
import { can } from "@/core/roles";
import { DEFAULT_STORE_COMMISSION_BPS, STORE_COMMISSION_CHOICES, usesCommissionRate, type PlannedSource } from "@/core/sources";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS, sourceChoices } from "@/lib/sources";
import { PageHeader } from "@/components/ui";
import { SourcesQuestions } from "@/components/SourcesQuestions";
import { isDemoBusiness } from "@/core/demo";
import { getAdapter } from "@/adapters/registry";
import type { KeyField } from "@/core/adapter";
import { appOrigin } from "@/lib/feeds";
import { docsUrl, sourceDocsUrl } from "@/core/docs";
import { changeCommissionRate, connectKeys, connectSource, disconnectSource, finishPending, saveSourceAnswers, syncNow } from "./actions";

interface ConnectionRow {
  id: string; adapter_key: string; display_name: string; status: string;
  last_synced_at: Date | null; last_sync_error: string | null; accounts: number; commission_bps: number | null;
}

const when = (d: Date | null, tz: string) =>
  d ? d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz }) : "never";

export default async function Sources({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const { profile, connections, tz, sample } = await keptRead(m, "/settings/sources#1", [await params, await searchParams], async (db) => ({
    sample: await isDemoBusiness(db, businessId),
    profile: (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS}, business_type::text AS business_type, also_does::text[] AS also_does FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0],
    connections: (await db.query(
      `SELECT id, adapter_key, display_name, status, last_synced_at, last_sync_error,
              (SELECT count(*) FROM jsonb_object_keys(coalesce(settings->'accountMap', '{}'))) ::int AS accounts,
              (settings->>'commissionBps')::int AS commission_bps
         FROM connections
        WHERE business_id = $1 AND (status = 'pending' OR (status <> 'disconnected' AND credentials_ref IS NOT NULL))
        ORDER BY created_at`,
      [businessId],
    )).rows as ConnectionRow[],
    tz: (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string,
  }));
  const plan = planFor(profile);
  const origin = await appOrigin();
  const choices = sourceChoices();
  const ready = new Set(
    [...choices.cardProcessors, ...choices.bookingPlatforms, ...choices.bankFeeds, ...choices.appStores, ...choices.resellers, ...choices.marketplaces]
      .filter((o) => o.available).map((o) => o.key),
  );
  const keyFields = (adapterKey: string): readonly KeyField[] | undefined => {
    try {
      return getAdapter(adapterKey).setup?.keyFields;
    } catch {
      return undefined;
    }
  };
  /** The rate a connected store's feed uses, in basis points; null for a source without one. */
  const rateOf = (c: ConnectionRow): number | null => {
    if (c.status === "pending") return null;
    try {
      return usesCommissionRate(getAdapter(c.adapter_key)) ? c.commission_bps ?? DEFAULT_STORE_COMMISSION_BPS : null;
    } catch {
      return null;
    }
  };
  const docsPageOf = (adapterKey: string) => {
    try {
      return getAdapter(adapterKey).docsPage;
    } catch {
      return undefined;
    }
  };
  // Sources connected with keys made at the source: a form instead of a sign-in button.
  const signsIn = (adapterKey: string) => {
    try {
      return Boolean(getAdapter(adapterKey).setup?.signIn);
    } catch {
      return false;
    }
  };
  const keyForm = (adapterKey: string, label: string, fields: readonly KeyField[], again = false) => (
    <details className="key-connect" open={again || undefined}>
      <summary className="button primary"><PlugZap size={18} aria-hidden />{again ? `Enter new keys for ${label}` : `Connect ${label}`}</summary>
      <form action={connectKeys.bind(null, businessId, adapterKey)} autoComplete="off">
        {signsIn(adapterKey) && (
          <p className="hint">
            These keys are your own app at {label}. Where {label} asks where to send you back after signing in, enter{" "}
            <code className="mono">{`${origin}/api/connect/${adapterKey}/callback`}</code>
          </p>
        )}
        {fields.map((f) => (
          <label key={f.name}>
            {f.label}
            {f.multiline
              ? <textarea name={f.name} rows={5} required spellCheck={false} autoComplete="off" className="mono" />
              : <input name={f.name} type={f.secret ? "password" : "text"} required spellCheck={false} autoComplete="off" />}
            {f.hint && <span className="hint">{f.hint}</span>}
          </label>
        ))}
        <p className="hint">
          {signsIn(adapterKey)
            ? `Next you sign in at ${label} to let your app read your sales, fees and payouts. The keys are kept encrypted and never shown again.`
            : "The keys are checked with a test call, then kept encrypted. They're never shown again."}
        </p>
        <div className="submit-bar"><button className="primary" type="submit">{signsIn(adapterKey) ? `Continue to ${label}` : "Check and connect"}</button></div>
      </form>
    </details>
  );
  const owner = can(m.role, "manageConnections");
  const canSync = can(m.role, "syncConnections");
  const base = `/b/${businessId}`;

  // Keyed by the rate, so it closes and shows the new one after saving.
  const rateForm = (c: ConnectionRow, rate: number) => (
    <details className="key-connect" key={rate}>
      <summary className="button small">Change commission rate</summary>
      <form action={changeCommissionRate.bind(null, businessId, c.id)}>
        <fieldset>
          <legend>What commission does {c.display_name} take?</legend>
          <p className="hint">Months recorded from now on use the new rate; months already recorded keep theirs.</p>
          <div className="options">
            {STORE_COMMISSION_CHOICES.map((o) => (
              <label className="choice" key={o.value}>
                <input type="radio" name="commissionBps" value={o.value} defaultChecked={String(rate) === o.value} required /> {o.label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="submit-bar"><button className="primary" type="submit">Save rate</button></div>
      </form>
    </details>
  );

  const connectionRow = (c: ConnectionRow, rate: number | null) => (
    <div className="source-conn">
      <div>
        <strong>{c.display_name}</strong>
        <div className="hint">
          {c.status === "pending" ? "Waiting for you to finish signing in."
            : c.status === "needs_reauth" ? "Needs reconnecting."
            : `Last synced ${when(c.last_synced_at, tz)}${c.accounts ? ` · ${c.accounts} account${c.accounts === 1 ? "" : "s"}` : ""}`}
        </div>
        {rate !== null && <div className="hint">Commission rate: {rate / 100}%</div>}
        {c.last_sync_error && c.status === "active" && <p className="error" role="alert">{c.last_sync_error}</p>}
      </div>
      <div className="actions">
        {c.status === "active" && <span className="badge ok"><CheckCircle2 size={14} aria-hidden />Connected</span>}
        {c.status === "needs_reauth" && <span className="badge warn"><TriangleAlert size={14} aria-hidden />Reconnect</span>}
        {c.status === "active" && canSync && (
          <form action={syncNow.bind(null, businessId, c.id)}><button className="small" type="submit"><RefreshCw size={16} aria-hidden />Sync now</button></form>
        )}
        {c.status === "pending" && owner && (
          <form action={finishPending.bind(null, businessId, c.id)}><button className="small primary" type="submit">I've finished signing in</button></form>
        )}
        {c.status === "needs_reauth" && owner && !keyFields(c.adapter_key) && (
          <form action={connectSource.bind(null, businessId, c.adapter_key)}><button className="small primary" type="submit"><PlugZap size={16} aria-hidden />Reconnect</button></form>
        )}
        {owner && (
          <form action={disconnectSource.bind(null, businessId, c.id)}>
            <button className="small" type="submit"><Unplug size={16} aria-hidden />{c.status === "pending" ? "Cancel" : "Disconnect"}</button>
          </form>
        )}
      </div>
    </div>
  );

  const connectionCard = (c: ConnectionRow) => {
    const rate = rateOf(c);
    return <Fragment key={c.id}>{connectionRow(c, rate)}{rate !== null && owner && rateForm(c, rate)}</Fragment>;
  };

  const howItWorks = (s: PlannedSource) => s.how === "manual" ? null : (
    <a className="source-docs" href={sourceDocsUrl({ docsPage: s.adapterKey ? docsPageOf(s.adapterKey) : undefined, purpose: s.purpose })} target="_blank" rel="noopener noreferrer">
      How {s.how === "connect" ? s.label : "this"} works
    </a>
  );

  const step = (s: PlannedSource, i: number) => {
    if (s.how === "connect") {
      const mine = connections.filter((c) => c.adapter_key === s.adapterKey);
      return (
        <li key={i} className="source-step">
          <PlugZap size={20} aria-hidden />
          <div className="grow">
            <span className="source-title"><strong>{s.label}</strong>{howItWorks(s)}</span>
            {mine.map(connectionCard)}
            {owner && mine.some((c) => c.status === "needs_reauth") && keyFields(s.adapterKey) && keyForm(s.adapterKey, s.label, keyFields(s.adapterKey)!, true)}
            {mine.length === 0 && (
              ready.has(s.adapterKey)
                ? owner
                  ? keyFields(s.adapterKey) ? keyForm(s.adapterKey, s.label, keyFields(s.adapterKey)!) : <form action={connectSource.bind(null, businessId, s.adapterKey)}><button className="primary" type="submit"><PlugZap size={18} aria-hidden />Connect {s.label}</button></form>
                  : <p className="hint">An owner can connect this.</p>
                : <p className="notice">two pans isn't set up to connect to {s.label} yet. Until it is, import its export files from <Link href={`${base}/import`}>Import</Link>.</p>
            )}
            {mine.length > 0 && s.purpose === "bank_feed" && owner && ready.has(s.adapterKey) && (
              <form action={connectSource.bind(null, businessId, s.adapterKey)}><button className="small" type="submit">Connect another bank</button></form>
            )}
          </div>
        </li>
      );
    }
    const Icon = s.how === "upload" ? FileUp : HandCoins;
    return (
      <li key={i} className="source-step">
        <Icon size={20} aria-hidden />
        <div className="grow">
          <span className="source-title"><strong>{s.label}</strong>{howItWorks(s)}</span>
          <p className="hint">{s.hint}</p>
          {s.how === "upload" && (s.purpose === "history"
            ? <Link className="button small" href={`${base}/import/history`}>Bring in your history</Link>
            : (s.purpose === "app_store" || s.purpose === "reseller" || s.purpose === "marketplace") && s.adapterKey
              ? <Link className="button small" href={`${base}/import/store-reports`}>{s.purpose === "app_store" ? "Bring in a month" : "Bring in a report"}</Link>
              : <Link className="button small" href={`${base}/import`}>Import a file</Link>)}
        </div>
      </li>
    );
  };

  return (
    <>
      {q.welcome && <p className="notice ok" role="status">Your business is set up. Connect the sources below, then review the questions for your tax preparer.</p>}
      {q.connected && <p className="notice ok" role="status">Connected. The first sync is running; new items will show in the inbox.</p>}
      {q.synced !== undefined && (
        <p className="notice ok" role="status">
          Synced: {q.synced} new or changed record{q.synced === "1" ? "" : "s"}{q.auto && q.auto !== "0" ? `, ${q.auto} expense${q.auto === "1" ? "" : "s"} added by your rules` : ""}.
          {q.failed && q.failed !== "0" && <> {q.failed} couldn't be added; see the <Link href={`${base}/inbox`}>inbox</Link>.</>}
        </p>
      )}
      {q.saved && <p className="notice ok" role="status">Saved. The list below follows your answers.</p>}
      {q.rate && <p className="notice ok" role="status">Commission rate saved. Months recorded from now on use it.</p>}
      {q.disconnected && <p className="notice ok" role="status">Disconnected. Its stored sign-in was deleted; everything already imported stays.</p>}
      {q.error && <p className="error" role="alert">{q.error}</p>}
      <PageHeader title="Money sources" description="Where two pans gets payments, deposits and bank lines, based on how you said your business takes money." />
      <p className="hint">
        Which sources sync by themselves, which need a report uploaded, and what each one needs:{" "}
        <a href={`${docsUrl()}/sources/`} target="_blank" rel="noopener noreferrer">Money sources in the docs</a>.
      </p>
      {sample && (
        <p className="notice ok" role="status">
          In this sample business, card payments, deposits and bank lines came from made-up sources, so nothing below is connected.
          A real business connects its sources here, and their records then arrive on their own.
        </p>
      )}

      <section className="card">
        <h2>Your sources</h2>
        {plan.steps.length === 0 && <p className="hint">Nothing to set up yet. Answer the questions below.</p>}
        <ul className="source-steps">{plan.steps.map(step)}</ul>
        {connections.filter((c) => !plan.steps.some((s) => s.how === "connect" && s.adapterKey === c.adapter_key)).length > 0 && (
          <>
            <h3>Other connections</h3>
            <p className="hint">Still connected, though your answers no longer use them.</p>
            {connections.filter((c) => !plan.steps.some((s) => s.how === "connect" && s.adapterKey === c.adapter_key)).map(connectionCard)}
          </>
        )}
        {plan.unanswered.length > 0 && (
          <p className="hint"><CircleDashed size={14} aria-hidden /> Some questions are still "Not sure yet", so every screen stays on until you answer them.</p>
        )}
      </section>

      <form action={saveSourceAnswers.bind(null, businessId)}>
        <section className="card">
          <h2>How money comes in</h2>
          <SourcesQuestions
            choices={choices}
            businessType={profile?.business_type ?? null}
            alsoDoes={profile?.also_does ?? []}
            disabled={!owner}
            storeConnected={connections.some((c) => rateOf(c) !== null)}
            defaults={{
              paymentChannels: profile?.payment_channels ?? [],
              cardProcessor: profile?.card_processor_key ?? null,
              bookingPlatform: profile?.booking_platform_key ?? null,
              bookingPlatformName: profile?.booking_platform_name ?? null,
              bankFeedMode: profile?.bank_feed_mode ?? null,
              previousSoftware: profile?.previous_software ?? null,
              appStores: profile?.app_store_keys ?? [],
              reseller: profile?.reseller_key ?? null,
              resellerName: profile?.reseller_name ?? null,
              storeCommissionBps: profile?.store_commission_bps ?? null,
              marketplaces: profile?.marketplace_keys ?? [],
            }}
          />
          {owner ? <div className="submit-bar"><button className="primary" type="submit">Save answers</button></div>
            : <p className="hint">Only an owner can change these.</p>}
        </section>
      </form>

      <p><Link href={`${base}/settings/tax${q.welcome ? "?welcome=1" : ""}`}>Next: questions for your tax preparer</Link></p>
    </>
  );
}
