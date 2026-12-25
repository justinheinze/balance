// What a page may load and where it may be shown. Everything two pans needs
// comes from its own address: no outside scripts, fonts, frames or trackers.
// Scripts and styles written into the page are allowed because the framework
// writes its own that way; scripts from anywhere else are not.
const dev = process.env.NODE_ENV !== "production";
// Preview deployments carry the host's commenting toolbar, which loads from its own address.
const preview = process.env.VERCEL_ENV === "preview" ? " https://vercel.live" : "";
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}${preview}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws: wss:" : ""}${preview}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  `frame-src 'self'${preview}`,
  "object-src 'none'",
  "base-uri 'self'",
  // Nobody else's page may show two pans inside a frame.
  "frame-ancestors 'none'",
].join("; ");
const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Browsers only act on this over HTTPS, so a copy tried on http://localhost is unaffected.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];

/** @type {import('next').NextConfig} */
const config = {
  // Names the service worker's files for this build, so a deploy replaces them (src/components/AppShell.tsx).
  env: { NEXT_PUBLIC_BUILD_ID: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || String(Date.now()) },
  // The receipt reader loads its WebAssembly engine and language data from disk at run time.
  serverExternalPackages: ["pg", "tesseract.js", "tesseract.js-core", "@tesseract.js-data/eng", "unpdf"],
  // Real paths only: listing a file through pnpm's symlinked node_modules folders breaks the deployment package.
  // The brackets in the route are escaped so they are read as written: left bare, the default bundler takes
  // "[businessId]" for a set of letters, matches no screen, and leaves the engine out of the deployment.
  outputFileTracingIncludes: {
    "/b/\\[businessId\\]/expenses/**": [
      "./node_modules/.pnpm/@tesseract.js-data+eng@*/node_modules/@tesseract.js-data/eng/4.0.0/**",
      "./node_modules/.pnpm/tesseract.js-core@*/node_modules/tesseract.js-core/*.{js,wasm}",
      "./node_modules/.pnpm/tesseract.js@*/node_modules/tesseract.js/src/**",
    ],
  },
  // AI settings moved under Settings, AI; old links keep working.
  async redirects() {
    return [
      { source: "/b/:businessId/settings/assistance", destination: "/b/:businessId/settings/ai/helpers", permanent: true },
      { source: "/b/:businessId/settings/assistants/:path*", destination: "/b/:businessId/settings/ai/assistants/:path*", permanent: true },
    ];
  },
  // Every page, the assistant consent screen included, refuses to be shown inside another site's frame.
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The service worker is checked for updates on every visit.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
    ];
  },
  experimental: {
    serverActions: { bodySizeLimit: "12mb" }, // receipt photos
    // A screen fetched ahead of a tap (src/components/IntentLink.tsx) may be
    // shown for 30 seconds, not the default 5 minutes: these are books, and
    // someone else may be entering things. Screens fetched by a tap are never
    // reused (dynamic stays 0), and any save drops everything held.
    staleTimes: { static: 30 },
  },
};
export default config;
