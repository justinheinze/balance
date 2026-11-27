// Requesting and building year-end packages. Storage is passed in, so the
// app uses the private blob store and tests use memory.
//
// A build runs as the member who asked for it: the package holds exactly
// what that member can see. It claims the row (queued → building), writes the
// zip as a stream, and records the result. A build that dies part way stays
// "building" until the daily job picks it up again (three tries at most).

import { createHash, randomBytes } from "node:crypto";
import type { Actor, Ledger } from "../ledger";
import { periodContext, yearPeriod } from "../reports/period";
import { planPackage } from "./package";
import type { PackageOptions } from "./reports";
import { zipStream, type ZipEntry } from "./zip";

export interface PackageStorage {
  /** The stored file's bytes, or null when it is missing. */
  read(pathname: string): Promise<Uint8Array | null>;
  /** Stores the stream privately at pathname. */
  write(pathname: string, body: ReadableStream<Uint8Array>): Promise<void>;
  remove(pathname: string): Promise<void>;
}

export interface PackageRow {
  id: string;
  year: number;
  status: "queued" | "building" | "ready" | "failed" | "replaced";
  requestedAt: Date;
  finishedAt: Date | null;
  byteSize: number | null;
  fileCount: number | null;
  receiptCount: number | null;
  error: string | null;
  shareExpiresAt: Date | null;
}

const SHARE_DAYS = 7;

/** Asks for a package for the fiscal year starting in `year`. Returns the queued (or already queued) package's id. */
export async function requestPackage(ledger: Ledger, actor: Actor, year: number): Promise<string> {
  return ledger.tx(actor, async (db) => {
    const open = (await db.query(
      "SELECT id FROM year_end_packages WHERE business_id = $1 AND year = $2 AND status IN ('queued', 'building') ORDER BY requested_at DESC LIMIT 1",
      [actor.businessId, year],
    )).rows[0];
    if (open) return open.id as string;
    const period = yearPeriod(year, await periodContext(db, actor.businessId));
    return (await db.query(
      `INSERT INTO year_end_packages (business_id, year, period_from, period_to, requested_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [actor.businessId, year, period.from, period.to, actor.userId],
    )).rows[0].id as string;
  });
}

/** Packages for the business, newest first. Must run as a member who can export. */
export async function listPackages(ledger: Ledger, actor: Actor): Promise<PackageRow[]> {
  return ledger.tx(actor, async (db) => {
    const { rows } = await db.query(
      `SELECT p.id, p.year, p.status, p.requested_at, p.finished_at, p.byte_size, p.file_count, p.receipt_count, p.error,
              CASE WHEN p.share_expires_at > now() THEN p.share_expires_at END AS share_expires_at
         FROM year_end_packages p WHERE p.business_id = $1 AND p.status <> 'replaced'
        ORDER BY p.year DESC, p.requested_at DESC LIMIT 20`,
      [actor.businessId],
    );
    return rows.map((r) => ({
      id: r.id, year: r.year, status: r.status, requestedAt: r.requested_at, finishedAt: r.finished_at,
      byteSize: r.byte_size === null ? null : Number(r.byte_size), fileCount: r.file_count, receiptCount: r.receipt_count,
      error: r.error, shareExpiresAt: r.share_expires_at,
    }));
  });
}

/** Counts bytes as they pass. */
function counter() {
  let n = 0;
  const stream = new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, c) { n += chunk.length; c.enqueue(chunk); } });
  return { stream, bytes: () => n };
}

/**
 * Builds one package as `actor` (the member who asked). Returns the final
 * status. Safe to call twice: only one call can claim a queued package.
 */
export async function buildPackage(
  ledger: Ledger,
  actor: Actor,
  packageId: string,
  storage: PackageStorage,
  opts: PackageOptions,
  now: () => Date = () => new Date(),
): Promise<"ready" | "failed" | "skipped"> {
  const claimed = await ledger.tx(actor, async (db) => (await db.query(
    `UPDATE year_end_packages SET status = 'building', started_at = now(), attempts = attempts + 1, error = NULL
      WHERE id = $1 AND business_id = $2 AND attempts < 3
        AND (status = 'queued' OR (status = 'building' AND started_at < now() - interval '20 minutes'))
      RETURNING year`,
    [packageId, actor.businessId],
  )).rows[0]);
  if (!claimed) return "skipped";

  const pathname = `packages/${actor.businessId}/${packageId}.zip`;
  try {
    const generatedAt = now();
    const plan = await ledger.tx(actor, (db) => planPackage(db, actor.businessId, claimed.year, opts, generatedAt));
    let receiptCount = 0;
    const missing: string[] = [];
    async function* entries(): AsyncGenerator<ZipEntry> {
      yield* plan.files;
      for (const r of plan.receipts) {
        const data = await storage.read(r.blobPathname);
        if (!data) { missing.push(r.path); continue; }
        receiptCount++;
        yield { path: r.path, data, store: true };
      }
      if (missing.length)
        yield { path: "receipts/MISSING.txt", data: new TextEncoder().encode(`These receipts couldn't be read from storage when the package was built:\r\n${missing.join("\r\n")}\r\n`) };
    }
    const count = counter();
    await storage.write(pathname, zipStream(entries(), generatedAt).pipeThrough(count.stream));
    const old = await ledger.tx(actor, async (db) => {
      const replaced = await db.query(
        `UPDATE year_end_packages SET status = 'replaced', share_token_hash = NULL, share_expires_at = NULL
          WHERE business_id = $1 AND year = $2 AND status = 'ready' AND id <> $3 RETURNING blob_pathname`,
        [actor.businessId, claimed.year, packageId],
      );
      await db.query(
        `UPDATE year_end_packages SET status = 'ready', finished_at = now(), blob_pathname = $2, byte_size = $3,
                file_count = $4, receipt_count = $5 WHERE id = $1`,
        [packageId, pathname, count.bytes(), plan.files.length + receiptCount + (missing.length ? 1 : 0), receiptCount],
      );
      return replaced.rows.map((r) => r.blob_pathname as string);
    });
    for (const p of old) await storage.remove(p).catch(() => undefined);
    return "ready";
  } catch (e) {
    await ledger.tx(actor, (db) => db.query(
      "UPDATE year_end_packages SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1",
      [packageId, (e instanceof Error ? e.message : "The package couldn't be built").slice(0, 500)],
    ));
    await storage.remove(pathname).catch(() => undefined);
    return "failed";
  }
}

/** Puts a failed package back in the queue. */
export async function retryPackage(ledger: Ledger, actor: Actor, packageId: string): Promise<boolean> {
  return ledger.tx(actor, async (db) => Boolean((await db.query(
    "UPDATE year_end_packages SET status = 'queued', attempts = 0, error = NULL, requested_at = now() WHERE id = $1 AND status = 'failed' RETURNING id",
    [packageId],
  )).rowCount));
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest();

/** Makes a new share link for a ready package, replacing any earlier one. Returns the token (shown once). */
export async function sharePackage(ledger: Ledger, actor: Actor, packageId: string, now: Date = new Date()): Promise<{ token: string; expiresAt: Date } | null> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SHARE_DAYS * 86_400_000);
  const ok = await ledger.tx(actor, async (db) => (await db.query(
    `UPDATE year_end_packages SET share_token_hash = $2, share_expires_at = $3, shared_by = $4
      WHERE id = $1 AND status = 'ready' RETURNING id`,
    [packageId, hashToken(token), expiresAt, actor.userId],
  )).rowCount);
  return ok ? { token, expiresAt } : null;
}

export async function unsharePackage(ledger: Ledger, actor: Actor, packageId: string): Promise<void> {
  await ledger.tx(actor, (db) => db.query(
    "UPDATE year_end_packages SET share_token_hash = NULL, share_expires_at = NULL WHERE id = $1",
    [packageId],
  ));
}
