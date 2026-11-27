/** @type {import('next').NextConfig} */
const config = {
  serverExternalPackages: ["pg"],
  experimental: { serverActions: { bodySizeLimit: "12mb" } }, // receipt photos
};
export default config;
