"use client";
import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { parseTheme, THEME_COOKIE, THEME_GROUND, THEMES, type Theme } from "@/lib/theme";

const ICONS = { light: Sun, dark: Moon, system: Monitor };

/** Applies a look right away and remembers it on this device for a year. */
function apply(theme: Theme) {
  const root = document.documentElement;
  if (theme === "system") delete root.dataset.theme; else root.dataset.theme = theme;
  document.cookie = `${THEME_COOKIE}=${theme}; path=/; max-age=31536000; samesite=lax`;
  // The browser's own bars follow the page.
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", dark ? THEME_GROUND.dark : THEME_GROUND.light));
}

/** Light, Dark or Auto (follow the device), as three buttons side by side. */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => { setTheme(parseTheme(document.documentElement.dataset.theme)); }, []);
  return (
    <div className={compact ? "theme-toggle compact" : "theme-toggle"} role="group" aria-label="Appearance">
      {THEMES.map(({ value, label }) => {
        const Icon = ICONS[value];
        return (
          <button key={value} type="button" aria-pressed={theme === value} onClick={() => { apply(value); setTheme(value); }}>
            <Icon size={16} aria-hidden />{label}
          </button>
        );
      })}
    </div>
  );
}
