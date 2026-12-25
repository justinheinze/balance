import { defineConfig } from "vitepress";
import llmstxt from "vitepress-plugin-llms";

// The site is served from GitHub Pages at https://balance.marluni.com. The domain is
// set under the repo's Settings, Pages (a CNAME file does nothing when Pages is
// published by a workflow). To publish a copy at <you>.github.io/<repo>/, build
// with DOCS_BASE=/<repo>/ instead.
const base = process.env.DOCS_BASE ?? "/";
const repo = "https://github.com/justinheinze/twopans";

const sources = [
  ["Overview", "/sources/"],
  ["Square", "/sources/square"],
  ["Bank and card feed (Plaid)", "/sources/bank-feed"],
  ["Bank and card files (CSV)", "/sources/bank-files"],
  ["Receipts by email", "/sources/receipts-by-email"],
  ["Stripe", "/sources/stripe"],
  ["Paddle", "/sources/paddle"],
  ["Apple App Store", "/sources/app-store"],
  ["Google Play", "/sources/google-play"],
  ["Amazon KDP", "/sources/amazon-kdp"],
  ["Amazon Seller Central", "/sources/amazon-seller"],
  ["eBay", "/sources/ebay"],
  ["Etsy", "/sources/etsy"],
  ["Poshmark", "/sources/poshmark"],
  ["Mercari", "/sources/mercari"],
  ["Money, Quicken, QuickBooks", "/sources/history"],
].map(([text, link]) => ({ text, link }));

export default defineConfig({
  title: "two pans docs",
  description: "How to set up and use two pans, open source bookkeeping for small businesses.",
  base,
  lang: "en-US",
  cleanUrls: true,
  lastUpdated: true,
  ignoreDeadLinks: "localhostLinks",
  srcExclude: ["**/README.md", "node_modules/**"],
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: `${base}favicon.svg` }],
    ["link", { rel: "apple-touch-icon", href: `${base}apple-touch-icon.png` }],
    ["meta", { name: "theme-color", content: "#2b6aa6" }],
  ],
  // llms.txt (an index for AI agents), llms-full.txt (every page in one file) and
  // a .md copy of each page, built next to the HTML.
  vite: {
    plugins: [
      llmstxt({
        title: "two pans docs",
        description: "Open source bookkeeping for small businesses: setup guides and how each money source works (feed or upload, what it needs, how often).",
        ignoreFiles: ["index.md"],
      }),
    ],
  },
  markdown: {
    // Links that leave docs/ (the README, .env.example, code) go to GitHub.
    config(md) {
      const render = md.renderer.rules.link_open ?? ((t, i, o, _e, s) => s.renderToken(t, i, o));
      md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
        const href = tokens[idx].attrGet("href");
        if (href?.startsWith("../../") || (href?.startsWith("../") && !href.includes(".md"))) {
          const path = href.replace(/^(\.\.\/)+/, "");
          tokens[idx].attrSet("href", `${repo}/blob/main/${path}`);
          tokens[idx].attrSet("target", "_blank");
        }
        return render(tokens, idx, options, env, self);
      };
    },
  },
  themeConfig: {
    logo: { light: "/logo-light.svg", dark: "/logo-dark.svg", alt: "" },
    siteTitle: "two pans",
    nav: [
      { text: "Get started", link: "/setup/host-it-online" },
      { text: "Money sources", link: "/sources/" },
      { text: "GitHub", link: repo },
    ],
    sidebar: [
      {
        text: "Get started",
        items: [
          { text: "Put two pans online", link: "/setup/host-it-online" },
          { text: "Run it on your own computer", link: "/setup/run-on-your-computer" },
          { text: "Your first steps", link: "/setup/first-steps" },
          { text: "Updating two pans", link: "/setup/updating" },
          { text: "Charging for a hosted copy", link: "/setup/charge-for-it" },
        ],
      },
      { text: "Money sources", items: sources },
      {
        text: "Reference",
        items: [
          { text: "The books: balance sheet, ledger and journal", link: "/the-books" },
          { text: "Default categories", link: "/default-categories" },
        ],
      },
    ],
    search: { provider: "local" },
    outline: { level: [2, 3], label: "On this page" },
    editLink: { pattern: `${repo}/edit/main/docs/:path`, text: "Suggest a change to this page" },
    footer: { message: `two pans is open source under the MIT license. For AI agents: <a href="${base}llms.txt">llms.txt</a>.` },
  },
});
