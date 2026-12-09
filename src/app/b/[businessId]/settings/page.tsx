import Link from "next/link";
import { notFound } from "next/navigation";
import { Bell, ChevronRight, Coins, FileText, KeyRound, Palette, Sparkles, Store, Tags, Users, type LucideIcon } from "lucide-react";
import { requireMembership } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { SETTINGS_GROUP_LABELS, settingsSections, type SettingsGroup } from "./sections";

// One icon and tint per screen, so the list can be scanned on a phone without reading.
const ICONS: Record<string, { icon: LucideIcon; tint: string }> = {
  business: { icon: Store, tint: "blue" },
  sources: { icon: Coins, tint: "green" },
  tax: { icon: FileText, tint: "amber" },
  categories: { icon: Tags, tint: "violet" },
  members: { icon: Users, tint: "slate" },
  signin: { icon: KeyRound, tint: "slate" },
  appearance: { icon: Palette, tint: "gold" },
  notifications: { icon: Bell, tint: "red" },
  ai: { icon: Sparkles, tint: "blue" },
};

// The Settings hub: one entry in the side rail, every settings screen here in a few short groups.
export default async function Settings({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const sections = settingsSections(`/b/${businessId}`, m.role);
  if (sections.length === 0) notFound();
  const groups = (Object.keys(SETTINGS_GROUP_LABELS) as SettingsGroup[])
    .map((g) => ({ g, items: sections.filter((s) => s.group === g) }))
    .filter((x) => x.items.length > 0);
  return (
    <>
      <PageHeader title="Settings" description="How balance is set up for this business. Most of it comes from your onboarding answers." />
      {groups.map(({ g, items }) => (
        <section key={g} className="settings-group" aria-labelledby={`sg-${g}`}>
          <h2 id={`sg-${g}`} className="settings-group-label">{SETTINGS_GROUP_LABELS[g]}</h2>
          <ul className="card settings-list">
            {items.map((s) => {
              const { icon: Icon, tint } = ICONS[s.key] ?? { icon: Sparkles, tint: "slate" };
              return (
                <li key={s.key}>
                  <Link href={s.href}>
                    <span className={`settings-icon tint-${tint}`} aria-hidden><Icon size={18} strokeWidth={2} /></span>
                    <span className="settings-text">
                      <span className="title">{s.title}</span>
                      <span className="hint">{s.description}</span>
                    </span>
                    <ChevronRight size={18} aria-hidden className="chev" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
