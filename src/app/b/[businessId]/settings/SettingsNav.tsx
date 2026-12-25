"use client";
import { IntentLink as Link } from "@/components/IntentLink";
import { usePathname } from "next/navigation";
import { FALLBACK_ICON, SETTINGS_ICONS } from "./icons";
import type { SettingsGroup, SettingsSection } from "./sections";

/**
 * The Settings menu beside each settings screen on a computer (hidden on phones,
 * where the Settings hub is the menu). One click moves between screens.
 */
export function SettingsNav({ base, groups }: { base: string; groups: { key: SettingsGroup; label: string; items: Omit<SettingsSection, "group">[] }[] }) {
  const path = usePathname();
  if (path === base) return null; // the hub lists everything itself
  return (
    <nav className="settings-nav no-print" aria-label="Settings">
      <Link href={base} className="settings-nav-title">Settings</Link>
      {groups.map((g) => (
        <div key={g.key}>
          <p className="settings-nav-group">{g.label}</p>
          {g.items.map((s) => {
            const { icon: Icon, tint } = SETTINGS_ICONS[s.key] ?? FALLBACK_ICON;
            const label = (
              <>
                <span className={`settings-icon small tint-${tint}`} aria-hidden><Icon size={14} strokeWidth={2.2} /></span>
                {s.title.replace(/ \(optional\)$/, "")}
              </>
            );
            if (s.external) return <a key={s.key} href={s.href} target="_blank" rel="noopener noreferrer">{label}</a>;
            const on = path === s.href || path.startsWith(s.href + "/");
            return <Link key={s.key} href={s.href} aria-current={on ? "page" : undefined}>{label}</Link>;
          })}
        </div>
      ))}
    </nav>
  );
}
