// Settings balance can work out for itself from the database owner's
// connection string, so a copy set up in the browser (the Deploy to Vercel
// button) only needs DATABASE_URL_OWNER pasted in, not five generated secrets.
//
// From the owner password (random, made by the database host) it derives,
// each with its own label so none reveals another:
//   AUTH_SECRET, CONNECTION_SECRETS_KEY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
//   and DATABASE_URL: the app's own limited login (ledger_app_login), with a
//   derived password, on the same database (Neon's pooled address).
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

const bytes = (seed, label, n) => Buffer.from(hkdfSync("sha256", seed, SALT, label, n));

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

/** The derivable settings that `env` doesn't already have. Empty without DATABASE_URL_OWNER. */
export function derivedEnv(env = process.env) {
  const ownerUrl = env.DATABASE_URL_OWNER?.trim();
  if (!ownerUrl) return {};
  let owner;
  try {
    owner = new URL(ownerUrl);
  } catch {
    return {};
  }
  const password = decodeURIComponent(owner.password);
  if (!password) return {};
  const seed = Buffer.from(password, "utf8");

  const app = new URL(pooledUrl(ownerUrl));
  app.username = APP_ROLE;
  app.password = bytes(seed, "DATABASE_URL app role password", 18).toString("hex");

  const all = {
    DATABASE_URL: app.toString(),
    AUTH_SECRET: bytes(seed, "AUTH_SECRET", 32).toString("base64"),
    CONNECTION_SECRETS_KEY: bytes(seed, "CONNECTION_SECRETS_KEY", 32).toString("base64"),
    ...(env.VAPID_PUBLIC_KEY?.trim() || env.VAPID_PRIVATE_KEY?.trim() ? {} : vapidFrom(seed)),
  };
  return Object.fromEntries(Object.entries(all).filter(([k]) => !env[k]?.trim()));
}

/**
 * For the running app: fills in what's missing, then drops the owner
 * connection from the environment so no app code can use it by mistake.
 */
export function applyDerivedEnv(env = process.env) {
  Object.assign(env, derivedEnv(env));
  delete env.DATABASE_URL_OWNER;
}
