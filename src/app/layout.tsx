import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { parseTheme, THEME_COOKIE, THEME_GROUND } from "@/lib/theme";
import { AppShell } from "@/components/AppShell";
import splashScreens from "./splash-screens.json";
import "./globals.css";

// iPhone launch screens, one per screen size and light or dark (scripts/make-app-icons.mjs).
const startupImage = (splashScreens as [number, number, number][]).flatMap(([w, h, r]) =>
  (["light", "dark"] as const).map((scheme) => ({
    url: `/app/splash/${w}x${h}@${r}-${scheme}.png`,
    media: `screen and (device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: portrait) and (prefers-color-scheme: ${scheme})`,
  })),
);

export const metadata: Metadata = {
  title: { default: "two pans", template: "%s · two pans" },
  description: "Tax-ready bookkeeping for small service businesses",
  applicationName: "two pans",
  // Added to the Home Screen, two pans opens full screen with its own icon and launch screen.
  appleWebApp: { capable: true, title: "two pans", statusBarStyle: "default", startupImage },
  // Amounts and dates aren't phone numbers.
  formatDetection: { telephone: false },
};
/** The browser's bars take the page color: the picked look, or the device's when none is picked. */
export async function generateViewport(): Promise<Viewport> {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    themeColor: theme === "system"
      ? [
          { media: "(prefers-color-scheme: light)", color: THEME_GROUND.light },
          { media: "(prefers-color-scheme: dark)", color: THEME_GROUND.dark },
        ]
      : THEME_GROUND[theme],
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Light or dark, when the person picked one (Settings, Appearance); otherwise the device decides.
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="en" data-theme={theme === "system" ? undefined : theme}>
      <body>
        {children}
        <AppShell />
      </body>
    </html>
  );
}
