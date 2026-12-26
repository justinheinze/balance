import { describe, expect, it } from "vitest";
import { docsUrl, sourceDocsUrl } from "./docs";

describe("docs links", () => {
  it("defaults to the project's docs site", () => {
    expect(docsUrl({})).toBe("https://docs.twopans.app");
  });

  it("uses DOCS_URL without a trailing slash, and ignores anything that isn't a web address", () => {
    expect(docsUrl({ DOCS_URL: "https://docs.example.com/" })).toBe("https://docs.example.com");
    expect(docsUrl({ DOCS_URL: "javascript:alert(1)" })).toBe("https://docs.twopans.app");
  });

  it("links each source to its own page, and others to the overview", () => {
    expect(sourceDocsUrl({ docsPage: "a-source" }, {})).toBe("https://docs.twopans.app/sources/a-source");
    expect(sourceDocsUrl({ purpose: "history" }, {})).toBe("https://docs.twopans.app/sources/history");
    expect(sourceDocsUrl({ purpose: "transfers" }, {})).toBe("https://docs.twopans.app/sources/");
  });
});
