"use client";
// The app's link. It fetches its screen the moment someone reaches for it,
// and not before.
//
// Next.js's own link asks the server about every link that scrolls into
// view. For screens like ours, which are made fresh for each person, that
// answer holds nothing to show: a list of payments sent a few dozen such
// requests each time it opened and still waited for the whole screen after
// the tap. This link sends none of those. It asks for the whole screen when
// a mouse settles on it, a press begins, or the keyboard arrives, which is a
// beat before the tap ends and often all the server needs.
//
// A screen fetched this way is good for 30 seconds (staleTimes in
// next.config.mjs), and saving anything drops it at once, as it drops
// everything the browser holds.

import Link from "next/link";
import { useEffect, useRef, useState, type ComponentProps } from "react";

/** A mouse crossing a link on its way elsewhere leaves sooner than this; one that means it stays. */
const SETTLE_MS = 65;
/** How long after the reach the link keeps asking; long enough for the tap that follows. */
const HOLD_MS = 4000;

export function IntentLink({ eager = false, onPointerEnter, onPointerLeave, onPointerDown, onFocus, ...props }: Omit<ComponentProps<typeof Link>, "prefetch"> & {
  /**
   * Fetch as soon as a finger lands. For the menu, tabs and buttons, where a
   * touch is a tap. Not for rows of a list, where most touches begin a scroll.
   */
  eager?: boolean;
}) {
  const [reaching, setReaching] = useState(false);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const letGo = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reach = () => {
    clearTimeout(settle.current);
    clearTimeout(letGo.current);
    setReaching(true);
    letGo.current = setTimeout(() => setReaching(false), HOLD_MS);
  };
  useEffect(() => () => { clearTimeout(settle.current); clearTimeout(letGo.current); }, []);
  return (
    <Link
      {...props}
      prefetch={reaching}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") {
          clearTimeout(settle.current);
          settle.current = setTimeout(reach, SETTLE_MS);
        }
        onPointerEnter?.(e);
      }}
      onPointerLeave={(e) => { clearTimeout(settle.current); onPointerLeave?.(e); }}
      onPointerDown={(e) => { if (eager || e.pointerType === "mouse") reach(); onPointerDown?.(e); }}
      onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) reach(); onFocus?.(e); }}
    />
  );
}
