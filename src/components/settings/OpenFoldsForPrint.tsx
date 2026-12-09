"use client";
import { useEffect } from "react";

/** Opens every `details` with this class before printing, so a folded list prints in full. */
export function OpenFoldsForPrint({ selector }: { selector: string }) {
  useEffect(() => {
    const openAll = () => document.querySelectorAll<HTMLDetailsElement>(selector).forEach((d) => { d.open = true; });
    window.addEventListener("beforeprint", openAll);
    return () => window.removeEventListener("beforeprint", openAll);
  }, [selector]);
  return null;
}
