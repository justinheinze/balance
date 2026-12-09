"use client";
import { useEffect } from "react";

/** Folds a long list on phones only: opens every `details` with this class on a computer and before printing. */
export function OpenFoldsOnWide({ selector }: { selector: string }) {
  useEffect(() => {
    const openAll = () => document.querySelectorAll<HTMLDetailsElement>(selector).forEach((d) => { d.open = true; });
    if (window.matchMedia("(min-width: 960px)").matches) openAll();
    window.addEventListener("beforeprint", openAll);
    return () => window.removeEventListener("beforeprint", openAll);
  }, [selector]);
  return null;
}
