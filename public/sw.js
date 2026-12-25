// two pans' service worker. Registered by src/components/AppShell.tsx as
// /sw.js?v=<build>, so every deploy installs a fresh copy and clears the last
// one's files.
//
// What it keeps on the device, on purpose:
//   - the app's own code, styles, fonts and icons (/_next/static, /app), which
//     are the same for everyone and hold nothing from anyone's books;
//   - the offline screen (/offline), a static page with no data in it.
// What it never keeps: pages, reports, lists, API answers, receipts, or
// anything else that comes from your books. Those always come from the server,
// so a shared or lost device has nothing to show without signing in.

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const CACHE = `balance-app-${VERSION}`;
const OFFLINE_URL = "/offline";

// Same-origin files that are safe to keep: built assets (named by their
// content, so they never change) and the app icons.
const isAppFile = (url) => url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/app/") || url.pathname === "/icon.svg";

async function precache() {
  const cache = await caches.open(CACHE);
  const res = await fetch(OFFLINE_URL, { cache: "no-store", credentials: "omit" });
  if (!res.ok) throw new Error("offline page unavailable");
  const html = await res.clone().text();
  await cache.put(OFFLINE_URL, res);
  // The offline page's own scripts and styles, and the fonts its styles use.
  const assets = new Set([...html.matchAll(/["'(](\/_next\/static\/[^"'()\s\\]+)/g)].map((m) => m[1]));
  for (const css of [...assets].filter((a) => a.endsWith(".css"))) {
    const text = await (await fetch(css)).text();
    for (const m of text.matchAll(/url\((\/_next\/static\/media\/[^)\s]+)\)/g)) assets.add(m[1]);
  }
  await cache.addAll([...assets, "/app/icon-192.png"]);
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("balance-") && key !== CACHE) await caches.delete(key);
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Pages: always from the server. Only when there's no connection at all,
  // the offline screen instead of the browser's error.
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      try {
        return (await event.preloadResponse) || (await fetch(req));
      } catch {
        return (await caches.match(OFFLINE_URL, { cacheName: CACHE })) || Response.error();
      }
    })());
    return;
  }

  // The app's own files: from the device when we have them, kept once fetched.
  if (isAppFile(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.type === "basic") cache.put(req, res.clone());
      return res;
    })());
  }
  // Everything else (data, server actions, API, receipts) goes straight to the network, untouched.
});

// Notifications (src/lib/push.ts). They say only what kind of thing is
// waiting; tapping one opens that screen, in an open two pans window if there is one.
self.addEventListener("push", (event) => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch {}
  event.waitUntil(self.registration.showNotification(msg.title || "two pans", {
    body: msg.body || "",
    tag: msg.tag,
    icon: "/app/icon-192.png",
    badge: "/app/monochrome-512.png",
    data: { url: typeof msg.url === "string" && msg.url.startsWith("/") ? msg.url : "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (win) { await win.focus(); return win.navigate(url).catch(() => self.clients.openWindow(url)); }
    return self.clients.openWindow(url);
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
});
