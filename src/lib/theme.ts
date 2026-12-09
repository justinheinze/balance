// Light, dark, or whatever the device is set to. The pick is kept in a cookie so the
// server can put it on <html> before the page paints (no flash of the other look).
export type Theme = "light" | "dark" | "system";

export const THEME_COOKIE = "theme";
export const THEMES: { value: Theme; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Auto" },
];
/** The page color behind the browser's own bars, per look. Matches --ground in globals.css. */
export const THEME_GROUND = { light: "#f3f6f9", dark: "#0a0f15" } as const;

export function parseTheme(value: string | undefined | null): Theme {
  return value === "light" || value === "dark" ? value : "system";
}
