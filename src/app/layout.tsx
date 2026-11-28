import type { Metadata, Viewport } from "next";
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
  title: { default: "balance", template: "%s · balance" },
  description: "Tax-ready bookkeeping for small service businesses",
  applicationName: "balance",
  // Added to the Home Screen, balance opens full screen with its own icon and launch screen.
  appleWebApp: { capable: true, title: "balance", statusBarStyle: "default", startupImage },
  // Amounts and dates aren't phone numbers.
  formatDetection: { telephone: false },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfcfd" },
    { media: "(prefers-color-scheme: dark)", color: "#10171f" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <AppShell />
      </body>
    </html>
  );
}
