import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { ChevronRight, ExternalLink } from "lucide-react";
import { requireMembership } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { FALLBACK_ICON, SETTINGS_ICONS } from "./icons";
import { SETTINGS_GROUP_LABELS, settingsSections, type SettingsGroup } from "./sections";


// The Settings hub: one entry in the side rail, every settings screen here in a few short groups.
export default async function Settings({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const sections = settingsSections(`/b/${businessId}`, m.role, { owner: m.realRole === "owner", billing: m.billing !== null });
  if (sections.length === 0) notFound();
  const groups = (Object.keys(SETTINGS_GROUP_LABELS) as SettingsGroup[])
    .map((g) => ({ g, items: sections.filter((s) => s.group === g) }))
    .filter((x) => x.items.length > 0);
  return (
    <>
      <PageHeader title="Settings" description="How two pans is set up for this business. Most of it comes from your onboarding answers." />
      {groups.map(({ g, items }) => (
        <section key={g} className="settings-group" aria-labelledby={`sg-${g}`}>
          <h2 id={`sg-${g}`} className="settings-group-label">{SETTINGS_GROUP_LABELS[g]}</h2>
          <ul className="card settings-list">
            {items.map((s) => {
              const { icon: Icon, tint } = SETTINGS_ICONS[s.key] ?? FALLBACK_ICON;
              const inner = (
                <>
                  <span className={`settings-icon tint-${tint}`} aria-hidden><Icon size={18} strokeWidth={2} /></span>
                  <span className="settings-text">
                    <span className="title">{s.title}</span>
                    <span className="hint">{s.description}</span>
                  </span>
                  {s.external ? <ExternalLink size={16} aria-label="Opens in a new tab" className="chev" /> : <ChevronRight size={18} aria-hidden className="chev" />}
                </>
              );
              return (
                <li key={s.key}>
                  {s.external
                    ? <a href={s.href} target="_blank" rel="noopener noreferrer">{inner}</a>
                    : <Link href={s.href}>{inner}</Link>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
