import { notFound } from "next/navigation";
import { AI_FEATURE_KEYS, loadAssistance } from "@/core/assistance";
import { listGrants } from "@/core/grants";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { LinkList, PageHeader } from "@/components/ui";

// Every AI setting in one place: the helpers inside two pans, and assistants
// connected from outside. two pans works fully with all of it off.
export default async function AiSettings({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const helpers = can(m.role, "viewAssistance");
  const assistants = can(m.role, "connectAssistants");
  if (!helpers && !assistants) notFound();
  const { on, keys, connected } = await keptRead(m, "/settings/ai#1", [await params], async (db) => {
    const a = helpers ? await loadAssistance(db, businessId) : null;
    return {
      on: a ? AI_FEATURE_KEYS.filter((f) => a.settings.features[f]).length : 0,
      keys: a?.keys.length ?? 0,
      connected: assistants ? (await listGrants(db, businessId)).length : 0,
    };
  });
  const base = `/b/${businessId}/settings/ai`;
  const off = <span className="badge">Off</span>;

  return (
    <>
      <PageHeader
        title="AI"
        description="Optional. Every part of two pans works without AI: you can record, import, sort and report on your books with all of this left off."
      />
      <section className="card">
        <LinkList items={[
          ...(helpers ? [{
            href: `${base}/helpers`,
            title: "Helpers and AI keys",
            description: "Read receipts, suggest categories, guess import columns and answer questions. Each needs your own AI key, and you set a monthly budget.",
            status: on === 0 ? off : <span className={`badge${keys ? " ok" : " warn"}`}>{on} on{keys ? "" : ", no key yet"}</span>,
          }] : []),
          ...(assistants ? [{
            href: `${base}/assistants`,
            title: "Connected assistants",
            description: "Let an AI assistant app read or record in your books, see what it changed and undo it, and download the skills pack. Needs no key in two pans.",
            status: connected === 0 ? <span className="badge">None</span> : <span className="badge ok">{connected} connected</span>,
          }] : []),
        ]} />
      </section>
    </>
  );
}
