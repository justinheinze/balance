/** @type {import('next').NextConfig} */
const config = {
  serverExternalPackages: ["pg"],
  // The assistant consent screen must not be shown inside another site's frame.
  async headers() {
    return [{ source: "/oauth/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] }];
  },
  experimental: { serverActions: { bodySizeLimit: "12mb" } }, // receipt photos
};
export default config;
