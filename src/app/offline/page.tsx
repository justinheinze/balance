import type { Metadata } from "next";
import { BrandMark } from "@/components/ui";
import { OfflineRetry } from "./OfflineRetry";

// Shown by the service worker (public/sw.js) in place of any page that can't
// load because there's no connection. It is the same static page for
// everyone and holds nothing from anyone's books, so the app can keep it on
// the device.
export const dynamic = "force-static";
export const metadata: Metadata = { title: "Offline", robots: { index: false } };

export default function Offline() {
  return (
    <main className="signin offline">
      <div className="brand standalone"><BrandMark />balance</div>
      <h1>You&apos;re offline</h1>
      <p className="hint">balance needs a connection to open your books. This page will pick up where you were as soon as you&apos;re back online.</p>
      <OfflineRetry />
    </main>
  );
}
