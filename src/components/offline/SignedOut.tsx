"use client";
import { useEffect, useState } from "react";
import { forgetBusinesses, listEntries } from "@/lib/offline-queue";

// On the sign-in page, so after signing out: forget the business names and
// categories kept for the offline screen, and stop this device's
// notifications (the next person to sign in here turns their own on). Entries saved offline and not yet
// sent stay, and send once the person who saved them signs in again.
export function SignedOut() {
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    forgetBusinesses().catch(() => {});
    navigator.serviceWorker?.getRegistration()
      .then((r) => r?.pushManager?.getSubscription())
      .then((s) => s?.unsubscribe())
      .catch(() => {});
    listEntries().then((e) => setWaiting(e.length)).catch(() => {});
  }, []);
  if (!waiting) return null;
  return (
    <p className="notice" role="status">
      {waiting === 1 ? "An entry" : `${waiting} entries`} saved on this device while offline {waiting === 1 ? "is" : "are"} waiting.
      {" "}{waiting === 1 ? "It sends" : "They send"} when the person who saved {waiting === 1 ? "it" : "them"} signs in.
    </p>
  );
}
