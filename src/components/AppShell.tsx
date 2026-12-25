"use client";
import { useEffect } from "react";

// Registers the service worker (public/sw.js) that makes two pans an
// installable app: it keeps the app's own code and styles on the device so
// it opens fast, and shows a calm offline screen instead of the browser's
// error. It never keeps pages or anything from your books.
//
// Skipped under `pnpm dev`, where a cached copy would hide your edits.
// Browsers only allow service workers on https or localhost, so a copy
// opened at a plain http network address simply runs without one.
export function AppShell() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register(`/sw.js?v=${process.env.NEXT_PUBLIC_BUILD_ID}`, { scope: "/" }).catch(() => {});
  }, []);
  return null;
}
