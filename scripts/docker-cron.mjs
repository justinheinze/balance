// The Docker setup's stand-in for Vercel Cron (vercel.json): calls the daily
// sync once a day at 11:00 UTC, like the hosted copy does, plus once shortly
// after start in case the machine was off. Only connected feeds (Square,
// Plaid) and unbuilt year-end packages need it; without them it does nothing.
import { existsSync, readFileSync } from "node:fs";

const base = process.env.CRON_TARGET ?? "http://app:3000";
// The app's entrypoint makes the secret on first start; read it from there.
const secretsFile = `${process.env.DATA_DIR ?? "/data"}/secrets.env`;
const generated = existsSync(secretsFile) ? readFileSync(secretsFile, "utf8").match(/^GENERATED_CRON_SECRET=(.+)$/m)?.[1] : undefined;
const secret = process.env.CRON_SECRET || generated;
if (!secret) {
  console.error(`[balance-cron] No CRON_SECRET and none in ${secretsFile} yet; restarting to check again.`);
  setTimeout(() => process.exit(1), 5000);
}

async function run() {
  try {
    const res = await fetch(`${base}/api/cron/sync`, { headers: { authorization: `Bearer ${secret}` } });
    console.log(`[balance-cron] ${new Date().toISOString()} sync: ${res.status} ${await res.text()}`);
  } catch (e) {
    console.log(`[balance-cron] ${new Date().toISOString()} sync failed: ${e.message}`);
  }
}

function msUntilNext() {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 11));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next - now;
}

function schedule() {
  setTimeout(async () => {
    await run();
    schedule();
  }, msUntilNext());
}

if (secret) {
  setTimeout(run, 2 * 60 * 1000);
  schedule();
}
