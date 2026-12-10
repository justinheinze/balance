// Links to the docs site (docs/ in the repo, published by .github/workflows/docs.yml).
// DOCS_URL points a copy of balance at another docs address, such as one on its own
// domain; the default is the project's site on GitHub Pages.

const DEFAULT_DOCS_URL = "https://justinheinze.github.io/balance";

/** The docs site's address with no trailing slash. */
export function docsUrl(env: Record<string, string | undefined> = process.env): string {
  const v = env.DOCS_URL?.trim();
  return (v && /^https?:\/\//.test(v) ? v : DEFAULT_DOCS_URL).replace(/\/+$/, "");
}

/**
 * The page explaining a source: the adapter's own docs page (Adapter.docsPage), or
 * by what the source is for when no adapter reads it, or else the overview.
 */
export function sourceDocsUrl(source: { docsPage?: string; purpose?: string }, env?: Record<string, string | undefined>): string {
  const page = source.docsPage
    ?? (source.purpose === "history" ? "history"
      : source.purpose === "bank_feed" || source.purpose === "card_processor" || source.purpose === "booking_platform" ? "bank-files" : undefined);
  return `${docsUrl(env)}/sources/${page ?? ""}`;
}
