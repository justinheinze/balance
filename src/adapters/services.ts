// The outside services that handle people's data on a hosted copy, by name,
// for its privacy page. They are named here, with the other code that knows
// which services two pans can be set up with; the page itself only prints the list.

export interface DataHandler { name: string; does: string }

const set = (env: Record<string, string | undefined>, ...names: string[]) => names.every((n) => Boolean(env[n]?.trim()));
const hostOf = (url: string | undefined) => {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
};

/**
 * The outside services that handle people's data on this copy, worked out
 * from how it is set up, so the privacy page can't drift from what the copy
 * actually uses. LEGAL_OTHER_SERVICES adds any the host knows of that can't
 * be seen from here, as "Name: what it does" separated by semicolons.
 */
export function dataHandlers(env: Record<string, string | undefined> = process.env, opts: { billing?: boolean } = {}): DataHandler[] {
  const out: DataHandler[] = [];
  if (env.VERCEL) out.push({ name: "Vercel", does: "Runs the app and keeps its server logs, which include the internet address a request came from." });
  const db = hostOf(env.DATABASE_URL);
  if (/(^|\.)neon\.(tech|build)$/.test(db)) out.push({ name: "Neon", does: "Keeps the database: your account and everything in your books." });
  if (set(env, "BLOB_READ_WRITE_TOKEN")) out.push({ name: "Vercel Blob", does: "Keeps the files you add: receipts and year-end packages." });
  if (set(env, "AUTH_RESEND_KEY")) out.push({ name: "Resend", does: "Sends email for us: sign-in links, invoices you send to your clients, and the summaries you ask for." });
  if (set(env, "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET")) out.push({ name: "Google", does: "Confirms who you are if you choose Continue with Google. We receive your email address and name, and nothing else from your Google account." });
  if (set(env, "RECEIPTS_EMAIL_DOMAIN")) out.push({ name: "Our inbound email service", does: "Receives the receipts you forward to your business's receipts address and hands them to the app." });
  if (opts.billing) out.push({ name: "Stripe", does: "Takes payment for your subscription. Your card details go to Stripe and never reach us; we keep only a customer number and whether the subscription is paid." });
  if (set(env, "PLAID_CLIENT_ID", "PLAID_SECRET")) out.push({ name: "Plaid", does: "Connects to your bank if you turn on a bank feed, and passes us your transactions. Your bank sign-in goes to Plaid, not to us." });
  const dsn = hostOf(env.ERROR_REPORT_DSN || env.SENTRY_DSN);
  if (dsn) out.push({ name: `Error reporting (${dsn})`, does: "Receives a report when something fails: the error and the page it happened on. Never your books, your sign-in or what you typed." });
  for (const item of (env.LEGAL_OTHER_SERVICES ?? "").split(";")) {
    const at = item.indexOf(":");
    const name = (at < 0 ? item : item.slice(0, at)).trim(), does = at < 0 ? "" : item.slice(at + 1).trim();
    if (name) out.push({ name: name.slice(0, 80), does: (does || "Helps run this copy of two pans.").slice(0, 300) });
  }
  return out;
}
