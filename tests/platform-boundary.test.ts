// Rule from the brief: nothing outside src/adapters/ may reference a specific
// platform, including AI providers. This test fails the build if a platform name or SDK shows up in
// core code, the app, the database migrations or other tests.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const PLATFORMS = /\b(square|squareup|stripe|plaid|vagaro|mindbody|janeapp|jane\.app|paypal|venmo|zelle|quickbooks|intuit|clover|toast|shopify|anthropic|claude|typesafe|jev|openai|gpt|quicken|microsoft money|msmoney|app store connect|itunes|google play|paddle|lemon ?squeezy|amazon|kindle|kdp|audible|acx|poshmark|ebay|etsy|mercari|depop|whatnot)\b/i;
const SCAN = ["src", "db", "tests", "app"];
const SKIP_DIRS = new Set(["node_modules", ".next", "adapters", "meta"]);
const EXTENSIONS = /\.(ts|tsx|js|mjs|sql|json)$/;

function* files(dir: string): Generator<string> {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // Only src/adapters is exempt, not every folder named "adapters".
      if (SKIP_DIRS.has(entry.name) && !(entry.name === "adapters" && full !== path.join(ROOT, "src", "adapters"))) continue;
      yield* files(full);
    } else if (EXTENSIONS.test(entry.name) && full !== __filename) {
      yield full;
    }
  }
}

describe("platform boundary", () => {
  it("no platform names outside src/adapters/", () => {
    const hits: string[] = [];
    for (const dir of SCAN) {
      for (const f of files(path.join(ROOT, dir))) {
        fs.readFileSync(f, "utf8").split("\n").forEach((line, i) => {
          if (PLATFORMS.test(line)) hits.push(`${path.relative(ROOT, f)}:${i + 1}: ${line.trim()}`);
        });
      }
    }
    expect(hits).toEqual([]);
  });

});
