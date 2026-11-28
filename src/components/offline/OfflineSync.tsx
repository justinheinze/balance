"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  available, listEntries, onQueueChange, removeEntry, retryEntry, saveBusiness, sendWaiting, type OfflineBusiness, type QueuedEntry,
} from "@/lib/offline-queue";
import { sendEntry } from "./send";

// Sits at the top of every business page. Remembers this business for the
// offline screen, sends anything saved on this device while offline (on
// opening, on reconnecting, on coming back to the app), and shows what's
// still waiting or was refused.
export function OfflineSync({ business }: { business: Omit<OfflineBusiness, "savedAt" | "categories"> }) {
  const router = useRouter();
  const { userId } = business;
  const [entries, setEntries] = useState<QueuedEntry[]>([]);
  const [sent, setSent] = useState(0);
  const [sending, setSending] = useState(false);

  const refresh = useCallback(async () => setEntries(await listEntries(userId).catch(() => [])), [userId]);
  const sendNow = useCallback(async () => {
    if (!navigator.onLine) return;
    setSending(true);
    try {
      const n = await sendWaiting(userId, sendEntry);
      if (n > 0) { setSent((s) => s + n); router.refresh(); }
    } catch {} finally {
      setSending(false);
      refresh();
    }
  }, [userId, router, refresh]);

  useEffect(() => {
    if (!available()) return;
    saveBusiness(business).catch(() => {});
    refresh();
    sendNow();
    const visible = () => { if (document.visibilityState === "visible") sendNow(); };
    window.addEventListener("online", sendNow);
    document.addEventListener("visibilitychange", visible);
    const off = onQueueChange(refresh);
    return () => { window.removeEventListener("online", sendNow); document.removeEventListener("visibilitychange", visible); off(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business.businessId, userId]);

  const waiting = entries.filter((e) => !e.error);
  const refused = entries.filter((e) => e.error);
  if (!waiting.length && !refused.length && !sent) return null;
  return (
    <div className="offline-queue" role="status">
      {sent > 0 && !waiting.length && (
        <p className="notice ok">
          Sent {sent === 1 ? "the entry" : `${sent} entries`} saved while you were offline.{" "}
          <button type="button" className="link" onClick={() => setSent(0)}>OK</button>
        </p>
      )}
      {waiting.length > 0 && (
        <p className="notice">
          {waiting.length === 1 ? `${waiting[0]!.summary} is` : `${waiting.length} entries are`} saved on this device
          {sending ? ", sending now…" : ", waiting for a connection to send."}
        </p>
      )}
      {refused.map((e) => (
        <div className="error" role="alert" key={e.entryId}>
          <p><strong>{e.summary}</strong>, saved offline, wasn&apos;t accepted: {e.error}</p>
          <p className="actions">
            <button type="button" className="small" onClick={async () => { await retryEntry(e.entryId); sendNow(); }}>Try again</button>
            <button type="button" className="small danger" onClick={() => removeEntry(e.entryId)}>Discard it</button>
          </p>
        </div>
      ))}
    </div>
  );
}
