// Settings two pans works out for itself, so a copy made with the Deploy to
// Vercel button needs nothing typed in. The button connects Neon (database)
// and Resend (email) through Vercel, which set their own variables:
//   Neon:   DATABASE_URL (pooled) and DATABASE_URL_UNPOOLED, both as the
//           database owner, plus PGPASSWORD, POSTGRES_URL and similar
//   Resend: RESEND_API_KEY
// A copy set up by hand can instead give DATABASE_URL_OWNER.
//
// From the owner connection's password (random, made by the database host)
// it derives, each with its own label so none reveals another:
//   AUTH_SECRET, CONNECTION_SECRETS_KEY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
//   and DATABASE_URL: the app's own limited login (ledger_app_login) with a
//   derived password, on the same database (Neon's pooled address). The app
//   never runs as the owner, so row-level security always applies.
// `pnpm db:setup` creates that login with that password.
//
// Anything already set wins, so copies that set these by hand (or the Docker
// setup, which makes its own) are unaffected. Changing the owner password
// changes the derived values: sessions end, notifications need turning on
// again, the next deploy resets the app login's password, and saved
// connections and AI keys can't be read until re-entered. To keep them, copy
// the current values into your host's settings first (see docs/setup).
import { createECDH, hkdfSync } from "node:crypto";

const SALT = "balance derived settings v1";
const APP_ROLE = "ledger_app_login";
// Resend's own test sender for accounts without a verified domain: it only
// delivers to the Resend account's address (the Vercel account's email when
// Resend was added through Vercel).
export const DEFAULT_EMAIL_FROM = "two pans <onboarding@resend.dev>";

const bytes = (seed, label, n) => Buffer.from(hkdfSync("sha256", seed, SALT, label, n));
const val = (env, k) => env[k]?.trim() || undefined;
const parse = (url) => {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
};

/** Neon serves a pooled address next to each direct one: ep-x.… and ep-x-pooler.… */
const isNeon = (host) => /\.neon\.tech$/i.test(host);
export function pooledUrl(url) {
  const u = new URL(url);
  if (isNeon(u.hostname) && !u.hostname.split(".")[0].endsWith("-pooler")) {
    const [first, ...rest] = u.hostname.split(".");
    u.hostname = [`${first}-pooler`, ...rest].join(".");
  }
  return u.toString();
}
/** Migrations go to the direct address: they run in one transaction and take a lock. */
export function directUrl(url) {
  const u = new URL(url);
  if (isNeon(u.hostname)) {
    const [first, ...rest] = u.hostname.split(".");
    u.hostname = [first.replace(/-pooler$/, ""), ...rest].join(".");
  }
  return u.toString();
}

/**
 * The database owner's connection: DATABASE_URL_OWNER, or the direct one Neon
 * sets through Vercel (DATABASE_URL_UNPOOLED). A plain DATABASE_URL is never
 * taken for the owner, since copies set up by hand use it for the app login.
 */
export function ownerUrl(env = process.env) {
  const explicit = val(env, "DATABASE_URL_OWNER");
  if (explicit) return explicit;
  const u = parse(val(env, "DATABASE_URL_UNPOOLED") ?? "");
  return u && u.password && decodeURIComponent(u.username) !== APP_ROLE ? u.toString() : undefined;
}

/** True when DATABASE_URL is the app's own login, not the owner (as Neon through Vercel sets it). */
function appUrlIsSet(env, owner) {
  const u = parse(val(env, "DATABASE_URL") ?? "");
  if (!u) return false;
  return !owner || decodeURIComponent(u.username) !== decodeURIComponent(owner.username);
}

function vapidFrom(seed) {
  // A P-256 private key is any number below the curve order; nearly every
  // 32-byte value is, and the counter covers the rare one that isn't.
  for (let i = 0; i < 16; i++) {
    const priv = bytes(seed, `VAPID_PRIVATE_KEY ${i}`, 32);
    try {
      const ecdh = createECDH("prime256v1");
      ecdh.setPrivateKey(priv);
      return { VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString("base64url"), VAPID_PRIVATE_KEY: priv.toString("base64url") };
    } catch {
      // out of range: try the next
    }
  }
  return {};
}

/** The settings `env` doesn't already have that two pans can work out. */
export function derivedEnv(env = process.env) {
  const out = {};
  // Email through Resend added on Vercel.
  if (!val(env, "AUTH_RESEND_KEY") && val(env, "RESEND_API_KEY")) out.AUTH_RESEND_KEY = val(env, "RESEND_API_KEY");
  if (!val(env, "AUTH_EMAIL_FROM") && (out.AUTH_RESEND_KEY || val(env, "AUTH_RESEND_KEY"))) out.AUTH_EMAIL_FROM = DEFAULT_EMAIL_FROM;

  const ownerString = ownerUrl(env);
  const owner = ownerString ? parse(ownerString) : undefined;
  const password = owner ? decodeURIComponent(owner.password) : "";
  if (!owner || !password) return out;
  const seed = Buffer.from(password, "utf8");

  if (!appUrlIsSet(env, owner)) {
    const app = new URL(pooledUrl(ownerString));
    app.username = APP_ROLE;
    app.password = bytes(seed, "DATABASE_URL app role password", 18).toString("hex");
    out.DATABASE_URL = app.toString();
  }
  if (!val(env, "AUTH_SECRET")) out.AUTH_SECRET = bytes(seed, "AUTH_SECRET", 32).toString("base64");
  if (!val(env, "CONNECTION_SECRETS_KEY")) out.CONNECTION_SECRETS_KEY = bytes(seed, "CONNECTION_SECRETS_KEY", 32).toString("base64");
  if (!val(env, "VAPID_PUBLIC_KEY") && !val(env, "VAPID_PRIVATE_KEY")) Object.assign(out, vapidFrom(seed));
  return out;
}

/**
 * For the running app: fills in what's missing, then removes every variable
 * that carries the owner password (DATABASE_URL_OWNER and the ones Neon sets),
 * so no app code can use the owner connection by mistake.
 */
export function applyDerivedEnv(env = process.env) {
  const owner = ownerUrl(env);
  const password = owner ? decodeURIComponent(new URL(owner).password) : "";
  Object.assign(env, derivedEnv(env));
  delete env.DATABASE_URL_OWNER;
  if (password) {
    for (const [k, v] of Object.entries(env)) {
      if (k !== "DATABASE_URL" && typeof v === "string" && (v === password || v.includes(`:${password}@`) || v.includes(`:${encodeURIComponent(password)}@`))) delete env[k];
    }
  }
}
