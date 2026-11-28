/** @type {import('next').NextConfig} */
const config = {
  // The receipt reader loads its WebAssembly engine and language data from disk at run time.
  serverExternalPackages: ["pg", "tesseract.js", "tesseract.js-core", "@tesseract.js-data/eng", "unpdf"],
  // Real paths only: listing a file through pnpm's symlinked node_modules folders breaks the deployment package.
  outputFileTracingIncludes: {
    "/b/[businessId]/expenses/**": [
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
  // The assistant consent screen must not be shown inside another site's frame.
  async headers() {
    return [{ source: "/oauth/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] }];
  },
  experimental: { serverActions: { bodySizeLimit: "12mb" } }, // receipt photos
};
export default config;
