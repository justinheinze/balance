// `pnpm env:init` creates .env.local from .env.example and fills in the
// secrets you'd otherwise generate by hand: AUTH_SECRET,
// CONNECTION_SECRETS_KEY, CRON_SECRET and the VAPID keys for notifications.
//
// `pnpm env:init --local` also points the app at the Postgres started by
// `docker compose up -d db`, keeps receipts in .data/files and turns demo mode on, for trying two pans on your
// own machine, with sign-up open to any address. It never overwrites a value you've already set.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { vapidKeys } from "./vapid-keys.mjs";

const local = process.argv.includes("--local");
const target = ".env.local";
const text = readFileSync(existsSync(target) ? target : ".env.example", "utf8");

const fill = {
  AUTH_SECRET: randomBytes(32).toString("base64"),
  CONNECTION_SECRETS_KEY: randomBytes(32).toString("base64"),
  CRON_SECRET: randomBytes(24).toString("hex"),
};
const vapid = vapidKeys();
fill.VAPID_PUBLIC_KEY = vapid.publicKey;
fill.VAPID_PRIVATE_KEY = vapid.privateKey;
if (local) {
  const pw = randomBytes(18).toString("hex");
  fill.DATABASE_URL_OWNER = "postgres://balance:balance@localhost:5432/balance";
  fill.DATABASE_URL = `postgres://ledger_app_login:${pw}@localhost:5432/balance`;
  fill.DEMO_MODE = "on";
  fill.FILE_STORAGE_DIR = ".data/files"; // receipts on this disk instead of a blob store
  fill.SIGNUP = "open"; // any address works on your own machine
}

const set = [];
const out = text.replace(/^([A-Z0-9_]+)=(.*)$/gm, (line, key, value) => {
  if (fill[key] && value.trim() === "") {
    set.push(key);
    return `${key}=${fill[key]}`;
  }
  return line;
});
writeFileSync(target, out);
console.log(set.length ? `Wrote ${target}, filled in: ${set.join(", ")}` : `${target} already has those values; nothing changed.`);
