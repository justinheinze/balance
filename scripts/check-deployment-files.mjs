// Run after `next build`: checks that the screens which read receipts will be
// deployed with the reader's files.
//
// The reader loads its engine, its worker and its language data from disk at
// run time, where the build can't see them, so next.config.mjs lists them
// (outputFileTracingIncludes). If that list stops matching, the build still
// succeeds and the app still starts; reading a receipt is what fails, and
// only on a host that deploys from the build's file lists. This says so first.
import { existsSync, readFileSync } from "node:fs";

const screens = ["new/page", "[expenseId]/page"];
const needs = {
  "the engine (tesseract.js-core/*.wasm)": /tesseract\.js-core\/[^/]+\.wasm$/,
  "the engine's loader (tesseract.js-core/*.js)": /tesseract\.js-core\/[^/]+\.js$/,
  "the worker (tesseract.js/src/worker-script)": /tesseract\.js\/src\/worker-script\//,
  "the English language data": /@tesseract\.js-data\/eng\/.+\.traineddata\.gz$/,
};

let missing = 0;
for (const screen of screens) {
  const list = `.next/server/app/b/[businessId]/expenses/${screen}.js.nft.json`;
  if (!existsSync(list)) {
    console.error(`[twopans] No file list at ${list}. Run this after \`pnpm build\`.`);
    process.exit(1);
  }
  const files = JSON.parse(readFileSync(list, "utf8")).files;
  for (const [what, pattern] of Object.entries(needs)) {
    if (!files.some((f) => pattern.test(f))) {
      console.error(`[twopans] expenses/${screen} would be deployed without ${what}.`);
      missing++;
    }
  }
}
if (missing) {
  console.error("[twopans] Reading a receipt would fail there. Check outputFileTracingIncludes in next.config.mjs.");
  process.exit(1);
}
console.log("[twopans] The screens that read receipts carry the reader's files.");
