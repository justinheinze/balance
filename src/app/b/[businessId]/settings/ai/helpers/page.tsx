import { notFound } from "next/navigation";
import { aiAdapters } from "@/adapters/ai";
import { AI_FEATURE_KEYS, AI_FEATURES, loadAssistance } from "@/core/assistance";
import { formatMoney, minorDigits } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { removeKeyAction, saveKeyAction, saveSettingsAction } from "./actions";

export default async function AiHelpers({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewAssistance")) notFound();
  const q = await searchParams;
  const { a, currency } = await ledger.tx(m.actor, async (db) => ({
    a: await loadAssistance(db, businessId),
    currency: (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0].currency as string,
  }));
  const owner = can(m.role, "manageAssistance");
  const adapters = aiAdapters();
  const has = (capability: string) => adapters.some((ad) => ad.capabilities.includes(capability as never) && a.keys.some((k) => k.adapterKey === ad.key));
  const spentMinor = Math.ceil(a.spentMicros / 10_000);

  return (
    <>
      <PageHeader
        title="Helpers and AI keys"
        description="Optional helpers that fill in forms and suggest choices. They're all off until you turn one on and add a key. Nothing reaches your books until a person accepts it, and totals always come from your records, never from the AI."
      />
      {q.error && <p className="error" role="alert">{q.error}</p>}
      {q.saved && <p className="notice ok" role="status">{q.saved}</p>}

      <section className="card">
        <h2>Helpers</h2>
        <p className="hint">Each helper adds one button where it helps, such as &ldquo;Fill in from the receipt&rdquo; on a new expense. With a helper off, or with no key, its button doesn&apos;t show and everything else works as usual.</p>
        <form action={saveSettingsAction.bind(null, businessId)}>
          <fieldset disabled={!owner}>
            <legend className="visually-hidden">Which helpers are on</legend>
            <div className="options">
              {AI_FEATURE_KEYS.map((f) => (
                <label className="choice" key={f}>
                  <input type="checkbox" name={`feature.${f}`} defaultChecked={a.settings.features[f]} /> {AI_FEATURES[f].label}
                  <span className="hint block">
                    {AI_FEATURES[f].help}
                    {a.settings.features[f] && !has(AI_FEATURES[f].needs) && " Needs a key below."}
                  </span>
                </label>
              ))}
              <label className="choice">
                <input type="checkbox" name="sendPhotos" defaultChecked={a.settings.sendPhotos} /> Send a receipt photo when its text can&apos;t be read
                <span className="hint block">Off by default. When on, a receipt balance can&apos;t read on its own is sent to the AI provider as a photo. Receipts are vendor bills, never client records.</span>
              </label>
            </div>
            <label htmlFor="cap">Monthly budget ({currency})</label>
            <input id="cap" name="cap" inputMode="decimal" defaultValue={(a.settings.capMinor / 10 ** minorDigits(currency)).toFixed(minorDigits(currency))} required />
            <p className="hint">
              The helpers pause when this month&apos;s spending reaches it. Spent so far this month: {formatMoney(spentMinor, currency)}.
              The cost is billed to your own keys, not by balance.
            </p>
          </fieldset>
          {owner ? <div className="submit-bar"><button className="primary" type="submit">Save</button></div> : <p className="hint">Only the owner can change these.</p>}
        </form>
      </section>

      <section className="card">
        <h2>Your AI keys</h2>
        <p className="hint">
          balance uses your own keys, so you pay the provider directly. Keys are encrypted, never shown again after you save them, and
          only names, amounts and categories with client names and account numbers removed are sent.
        </p>
        {adapters.map((ad) => {
          const stored = a.keys.find((k) => k.adapterKey === ad.key);
          return (
            <div className="member" key={ad.key}>
              <div className="who">
                <div className="who-head">
                  <strong>{ad.label}</strong>
                  {stored ? <span className="badge ok">Key ending in {stored.hint}</span> : <span className="badge">No key</span>}
                </div>
                <p className="hint">{ad.description}</p>
              </div>
              {owner && (
                <div className="member-actions">
                  <form action={saveKeyAction.bind(null, businessId, ad.key)} className="role-form stack">
                    <label className="visually-hidden" htmlFor={`key-${ad.key}`}>{ad.label} API key</label>
                    <input id={`key-${ad.key}`} name="apiKey" type="password" autoComplete="off" spellCheck={false} required maxLength={400}
                      placeholder={stored ? "Replace key" : "Paste API key"} />
                    <button type="submit">{stored ? "Replace" : "Check and save"}</button>
                  </form>
                  {stored && (
                    <form action={removeKeyAction.bind(null, businessId, ad.key)}>
                      <button className="danger" type="submit">Remove</button>
                    </form>
                  )}
                  <a className="hint" href={ad.keyUrl} target="_blank" rel="noreferrer">Get a key</a>
                </div>
              )}
            </div>
          );
        })}
      </section>
    </>
  );
}
