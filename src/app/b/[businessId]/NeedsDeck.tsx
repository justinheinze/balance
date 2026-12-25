"use client";
import { IntentLink as Link } from "@/components/IntentLink";
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const KEY = "balance.today.card";

/**
 * Today's "needs you" cards on phones: every inbox item, side by side. A swipe
 * only moves between them. A card leaves only when one of its buttons is used,
 * and the page then comes back to the same place, which now holds the next item.
 */
export function NeedsDeck({ cards, href }: { href: string; cards: { key: string; node: React.ReactNode }[] }) {
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const total = cards.length;

  // Back where the last answer was given, if that place still exists.
  useEffect(() => {
    let saved = 0;
    try { saved = Number(sessionStorage.getItem(KEY) ?? 0) || 0; } catch { /* fine without */ }
    const n = Math.min(Math.max(saved, 0), total - 1);
    const el = track.current;
    if (el && n > 0) el.scrollLeft = n * el.clientWidth;
    setAt(n);
  }, [total]);

  // The row of cards is as tall as the card in view, so a long card elsewhere leaves no gap.
  useEffect(() => {
    const el = track.current;
    const card = el?.children[at] as HTMLElement | undefined;
    if (!el || !card) return;
    const fit = () => { el.style.height = `${card.offsetHeight}px`; };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(card);
    return () => ro.disconnect();
  }, [at, total]);

  const onScroll = () => {
    const el = track.current;
    if (!el || !el.clientWidth) return;
    const n = Math.round(el.scrollLeft / el.clientWidth);
    if (n !== at) {
      setAt(n);
      try { sessionStorage.setItem(KEY, String(n)); } catch { /* fine without */ }
    }
  };
  const go = (n: number) => {
    const el = track.current;
    if (!el) return;
    const to = Math.min(Math.max(n, 0), total - 1);
    el.scrollTo({ left: to * el.clientWidth, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  return (
    <div className="needs-deck">
      <div className="needs-heading">
        <h2>Inbox <span className="badge warn" aria-live="polite">{at + 1} of {total}</span></h2>
        <Link href={href}>View all</Link>
        {total > 1 && <button type="button" className="link" onClick={() => go((at + 1) % total)}>
          {at === total - 1 ? "First" : "Next"}<ChevronRight size={16} aria-hidden />
        </button>}
      </div>
      <div className="needs-track" ref={track} onScroll={onScroll} tabIndex={0} role="group" aria-roledescription="carousel" aria-label="Things that need you"
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "ArrowRight") { e.preventDefault(); go(at + 1); }
          if (e.key === "ArrowLeft") { e.preventDefault(); go(at - 1); }
        }}>
        {cards.map((c, n) => (
          <div className="needs-slide" key={c.key} role="group" aria-roledescription="card" aria-label={`${n + 1} of ${total}`} inert={n !== at ? true : undefined}>
            <article className="needs-card">
              {c.node}
            </article>
          </div>
        ))}
      </div>
    </div>
  );
}
