"use client";
import { useEffect, useState } from "react";

const KEY = "balance.inbox.skipped";

/**
 * Phones and tablets: the inbox one item at a time. The server renders every
 * item (question, detail and its form); this shows the first one that hasn't
 * been skipped. Skips last for the browser session, so answering an item and
 * landing back here carries on with the next one rather than returning to
 * something just skipped. Once everything left has been skipped, the skipped
 * ones come round again.
 */
export function InboxDeck({ items }: { items: { key: string; node: React.ReactNode }[] }) {
  const [skipped, setSkipped] = useState<string[]>([]);
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
      if (Array.isArray(saved)) setSkipped(saved.filter((k): k is string => typeof k === "string"));
    } catch { /* no storage: skips just don't persist */ }
  }, []);
  const save = (next: string[]) => {
    setSkipped(next);
    try { sessionStorage.setItem(KEY, JSON.stringify(next)); } catch { /* fine without */ }
  };

  if (items.length === 0) return null;
  const open = items.filter((i) => !skipped.includes(i.key));
  // Everything left was skipped: start the round again.
  const current = open[0] ?? items[0]!;
  const skip = () => save(open.length <= 1 ? [] : [...skipped.filter((k) => items.some((i) => i.key === k)), current.key]);

  return (
    <div className="inbox-deck">
      <div className="deck-top">
        <span aria-live="polite">{items.length === 1 ? "The last one" : `${items.length} to go`}</span>
        {items.length > 1 && <button type="button" className="link" onClick={skip}>Skip for now</button>}
      </div>
      {/* Every item stays mounted so a half-filled form survives a skip and return. */}
      {items.map((i) => <div key={i.key} hidden={i.key !== current.key}>{i.node}</div>)}
    </div>
  );
}
