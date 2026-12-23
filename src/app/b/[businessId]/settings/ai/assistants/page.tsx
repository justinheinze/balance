import { notFound } from "next/navigation";
import { listChanges } from "@/core/assistant-changes";
import { canWrite, listGrants, WRITE_ROLES } from "@/core/grants";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { appOrigin } from "@/lib/feeds";
import { requireMembership, keptRead } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { createTokenAction, revokeAction, undoAction } from "./actions";
import { TokenForm } from "./TokenForm";
import { SKILLS } from "@/core/skills";
import { Download } from "lucide-react";

export default async function ConnectedAssistants({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "connectAssistants")) notFound();
  const q = await searchParams;
  const canRecord = WRITE_ROLES.includes(m.role);
  const { grants, changes, timeZone } = await keptRead(m, "/settings/ai/assistants#1", [await params, await searchParams], async (db) => ({
    grants: await listGrants(db, businessId),
    changes: await listChanges(db, businessId, { limit: 50 }),
    timeZone: (await db.query("SELECT time_zone FROM businesses WHERE id = $1", [businessId])).rows[0].time_zone as string,
  }));
  const endpoint = `${await appOrigin()}/api/mcp`;
  const when = (d: Date) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone }).format(d);

  return (
    <>
      <PageHeader
        title="Connected assistants"
        description="Let an AI assistant work on your books, as you. It sees what your role sees and never gets client names. Anything it records shows up below, where you can undo it."
      />
      {q.error && <p className="error" role="alert">{q.error}</p>}
      {q.saved && <p className="notice ok" role="status">{q.saved}</p>}

      <section className="card">
        <h2>Connect an assistant app</h2>
        <p className="hint">
          In your assistant, add a custom connector (also called an MCP server) with this address. It will send you here to
          sign in and pick this business.
        </p>
        <label htmlFor="mcp-url">Connector address</label>
        <input id="mcp-url" readOnly value={endpoint} spellCheck={false} />
      </section>

      <section className="card">
        <h2>Skills</h2>
        <p className="hint">
          Ready-made tasks for a connected assistant. Add the pack to your assistant app, then ask for any of these in your own words.
        </p>
        <ul>
          {SKILLS.map((s) => (
            <li key={s.name}>{s.description}{s.records && <span className="hint"> Needs a connection that can record.</span>}</li>
          ))}
        </ul>
        <a className="button" href={`/b/${businessId}/settings/ai/assistants/skills`} download><Download size={18} aria-hidden />Download the skills pack</a>
      </section>

      <section className="card">
        <h2>Access token for scripts</h2>
        <p className="hint">
          For an agent or script with no browser. Send it as <code>Authorization: Bearer</code> to the address above.
          It works until you remove it.
        </p>
        <TokenForm action={createTokenAction.bind(null, businessId)} canRecord={canRecord} />
      </section>

      <section className="card">
        <h2>Connected now</h2>
        {grants.length === 0 ? (
          <p className="hint">Nothing is connected.</p>
        ) : grants.map((g) => (
          <div className="member" key={g.id}>
            <div className="who">
              <strong>{g.name}</strong>
              <span className="hint block">
                {g.kind === "oauth" ? "Signed in" : `Access token ending in ${g.hint}`}
                {canWrite(g.scope) ? ", can record" : ", read only"}
                {g.userId !== m.actor.userId && `, for ${g.userEmail}`}. Added {when(g.createdAt)}.{" "}
                {g.lastUsedAt ? `Last used ${when(g.lastUsedAt)}.` : "Not used yet."}
              </span>
            </div>
            <div className="member-actions">
              <form action={revokeAction.bind(null, businessId, g.id)}>
                <button className="danger" type="submit">Remove</button>
              </form>
            </div>
          </div>
        ))}
      </section>

      {changes.length > 0 && (
        <section className="card">
          <h2>What assistants changed</h2>
          <p className="hint">The newest 50. Undoing voids a payment, expense or invoice, takes a receipt off its expense, or puts a category back; nothing is deleted.</p>
          {changes.map((ch) => (
            <div className="member" key={ch.id}>
              <div className="who">
                <strong>{ch.summary}</strong>
                <span className="hint block">By {ch.grantName}, {when(ch.createdAt)}.{ch.undoneAt && ` Undone ${when(ch.undoneAt)}.`}</span>
              </div>
              {canRecord && !ch.undoneAt && (
                <div className="member-actions">
                  <form action={undoAction.bind(null, businessId, ch.id)}>
                    <button type="submit">Undo</button>
                  </form>
                </div>
              )}
            </div>
          ))}
        </section>
      )}
    </>
  );
}
