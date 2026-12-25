import { requireMembership } from "@/lib/session";
import { SettingsBack } from "./SettingsBack";
import { SettingsNav } from "./SettingsNav";
import { SETTINGS_GROUP_LABELS, settingsSections, type SettingsGroup } from "./sections";

// Every settings screen gets a way back to the Settings hub on phones, and the
// Settings menu beside it on a computer.
export default async function SettingsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const base = `/b/${businessId}/settings`;
  const sections = settingsSections(`/b/${businessId}`, m.role, { owner: m.realRole === "owner", billing: m.billing !== null });
  const groups = (Object.keys(SETTINGS_GROUP_LABELS) as SettingsGroup[])
    .map((key) => ({ key, label: SETTINGS_GROUP_LABELS[key], items: sections.filter((s) => s.group === key).map(({ group: _g, ...s }) => s) }))
    .filter((g) => g.items.length > 0);
  return (
    <div className="settings-shell">
      <SettingsNav base={base} groups={groups} />
      <div className="settings-pane">
        <SettingsBack href={base} />
        {children}
      </div>
    </div>
  );
}
