import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listAdapters } from "./registry";

// The app links each source to its docs page (Settings, Money sources and the
// store reports screen), so every page an adapter names has to exist.
describe("docs pages", () => {
  it("every adapter that names a docs page has one in docs/sources", () => {
    const missing = listAdapters()
      .filter((a) => a.docsPage)
      .filter((a) => !existsSync(join(process.cwd(), "docs", "sources", `${a.docsPage}.md`)))
      .map((a) => `${a.key}: docs/sources/${a.docsPage}.md`);
    expect(missing).toEqual([]);
  });

  it("every source people connect or upload reports for has a docs page", () => {
    const without = listAdapters().filter((a) => (a.setup || a.storeReports || a.history) && !a.docsPage).map((a) => a.key);
    expect(without).toEqual([]);
  });
});
