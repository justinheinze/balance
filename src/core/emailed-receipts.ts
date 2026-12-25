// Receipts by email. A business has a private address; what is sent or
// forwarded to it waits until a member attaches it to an expense, records a
// new expense from it, or says it isn't a receipt.
//
// This file is the part that knows nothing about mail services: turning an
// arrived email into files worth keeping, reading a total, date and vendor
// off its text, and the filing itself. Which service delivers the mail is an
// adapter (src/adapters/inbound-email).

import type pg from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { parseAmount } from "./money";
import { receiptCandidates } from "./receipt-candidates";

export const EMAILED_TYPES: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "image/webp": "webp", "application/pdf": "pdf", "text/plain": "txt",
};
export const MAX_EMAILED_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_EMAIL = 5;
/** Images smaller than this in an email are logos and signature art, not receipts. */
const TINY_IMAGE_BYTES = 15 * 1024;

export interface ArrivedAttachment {
  filename: string;
  contentType: string;
  size: number;
  /** True for pictures placed inside the message body. */
  inline?: boolean;
}

export interface ArrivedEmail<A extends ArrivedAttachment = ArrivedAttachment> {
  to: string[];
  from: string;
  subject: string;
  text: string | null;
  html: string | null;
  attachments: A[];
}

/** A new address key: 24 lowercase letters and digits, unguessable. */
export function newAddressKey(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return Array.from(randomBytes(24), (b) => alphabet[b % alphabet.length]).join("");
}

export const addressFor = (key: string, domain: string) => `receipts-${key}@${domain}`;

/** The address keys an email was sent to at our domain. Ignores anything else it was copied to. */
export function keysFrom(recipients: string[], domain: string): string[] {
  const keys = new Set<string>();
  for (const r of recipients) {
    const m = /<?\s*receipts-([a-z0-9]{20,40})@([^>\s]+)\s*>?\s*$/i.exec(r.trim());
    if (m && m[2]!.toLowerCase() === domain.toLowerCase()) keys.add(m[1]!.toLowerCase());
  }
  return [...keys];
}

/** Which attachments to keep: receipt-shaped files, not the sender's logo, at most five. */
export function receiptAttachments<A extends ArrivedAttachment>(attachments: A[]): (A & { contentType: string })[] {
  const type = (a: A) => {
    const t = a.contentType.split(";")[0]!.trim().toLowerCase();
    if (EMAILED_TYPES[t] && t !== "text/plain") return t;
    // Phones often send photos and scans as a generic download; go by the name.
    const ext = /\.([a-z0-9]+)$/i.exec(a.filename)?.[1]?.toLowerCase();
    return ext === "pdf" ? "application/pdf" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "heic" ? "image/heic" : ext === "webp" ? "image/webp" : null;
  };
  return attachments
    .map((a) => ({ a, t: type(a) }))
    .filter(({ a, t }) => t && a.size > 0 && a.size <= MAX_EMAILED_BYTES && !(t.startsWith("image/") && (a.inline || a.size < TINY_IMAGE_BYTES)))
    .slice(0, MAX_FILES_PER_EMAIL)
    .map(({ a, t }) => ({ ...a, contentType: t! }));
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** An email's words as plain text: its text part, or its HTML with the markup taken out. */
export function bodyText(email: Pick<ArrivedEmail, "text" | "html">): string {
  const raw = email.text?.trim()
    ? email.text
    : (email.html ?? "")
        .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
        .replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/li|\/table)\b[^>]*>/gi, "\n")
        .replace(/<\/t[dh]>/gi, "  ")
        .replace(/<[^>]+>/g, "")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
  return raw.replace(/\r/g, "").split("\n").map((l) => l.replace(/[ \t ]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** The email itself as a receipt to keep, when it came with no file. */
export function emailAsText(email: ArrivedEmail): string {
  return [`From: ${email.from}`, `Subject: ${email.subject}`, "", bodyText(email)].join("\n").slice(0, 200_000);
}

export interface Guess { totalMinor: number | null; on: string | null; vendor: string | null }

/** A person's or shop's name from a From line: `"Shop Name" <a@b>` gives Shop Name. Null for a bare address. */
export function senderName(from: string): string | null {
  const m = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(from);
  const name = m?.[1]?.trim();
  return name && !name.includes("@") ? name.slice(0, 120) : null;
}

/**
 * A total, date and vendor read off the email's words. Only suggestions: a
 * member confirms them. A forwarded email's vendor is in its quoted "From:"
 * line, so that wins over whoever forwarded it.
 */
export function guessFrom(email: ArrivedEmail, opts: { today: string; currency: string; monthFirst?: boolean }): Guess {
  const text = bodyText(email);
  if (!text) return { totalMinor: null, on: null, vendor: null };
  const c = receiptCandidates(text, { today: opts.today, monthFirst: opts.monthFirst ?? true });
  let totalMinor: number | null = null;
  try { totalMinor = c.totals[0] ? parseAmount(c.totals[0].value, opts.currency) : null; } catch { totalMinor = null; }
  const forwarded = /^(?:>\s*)?From:\s*(.+)$/im.exec(text)?.[1];
  const vendor = (forwarded && senderName(forwarded)) ?? (forwarded ? null : senderName(email.from));
  return { totalMinor, on: c.dates[0]?.value ?? null, vendor };
}

// ---------------------------------------------------------------------------
// In the books
// ---------------------------------------------------------------------------

/** The business's address key, made the first time someone who can record expenses asks. */
export async function mailboxKey(db: pg.ClientBase, businessId: string, create: boolean): Promise<string | null> {
  const found = (await db.query("SELECT address_key FROM receipt_mailboxes WHERE business_id = $1", [businessId])).rows[0];
  if (found || !create) return found?.address_key ?? null;
  const made = await db.query(
    "INSERT INTO receipt_mailboxes (business_id, address_key) VALUES ($1, $2) ON CONFLICT (business_id) DO NOTHING RETURNING address_key",
    [businessId, newAddressKey()],
  );
  return made.rows[0]?.address_key ?? mailboxKey(db, businessId, false);
}

/** A new address; mail to the old one stops arriving at once. */
export async function replaceMailboxKey(db: pg.ClientBase, businessId: string): Promise<string> {
  const key = newAddressKey();
  const r = await db.query("UPDATE receipt_mailboxes SET address_key = $2 WHERE business_id = $1", [businessId, key]);
  if (r.rowCount !== 1) throw new Error("No address to replace");
  return key;
}

export interface ExpenseMatch { expenseId: string; vendor: string | null; on: string; amountMinor: number }

export interface WaitingReceipt {
  id: string;
  contentType: string;
  sender: string;
  subject: string;
  fileName: string | null;
  receivedAt: Date;
  guess: Guess;
  /** Expenses for the same amount, near the same day, that have no receipt yet. Nearest first. */
  matches: ExpenseMatch[];
}

/** What has arrived and not been dealt with, oldest first, each with the expenses it could belong to. */
export async function waitingReceipts(db: pg.ClientBase, businessId: string, limit = 50): Promise<WaitingReceipt[]> {
  const { rows } = await db.query(
    `SELECT r.id, r.content_type, r.sender, r.subject, r.file_name, r.received_at,
            r.guessed_total_minor::bigint AS total, to_char(r.guessed_on, 'YYYY-MM-DD') AS guessed_on, r.guessed_vendor,
            COALESCE((
              SELECT json_agg(json_build_object('expenseId', m.id, 'vendor', m.vendor, 'on', m.on, 'amountMinor', m.amount) ORDER BY m.gap, m.on)
                FROM (
                  SELECT e.id, pa.display_name AS vendor, to_char(e.incurred_on, 'YYYY-MM-DD') AS on, e.amount_minor::bigint AS amount,
                         abs(e.incurred_on - COALESCE(r.guessed_on, r.received_at::date)) AS gap
                    FROM expenses e LEFT JOIN parties pa ON pa.id = e.vendor_party_id
                   WHERE e.business_id = r.business_id AND e.voided_at IS NULL AND e.amount_minor = r.guessed_total_minor
                     AND e.incurred_on BETWEEN COALESCE(r.guessed_on, r.received_at::date) - 10 AND COALESCE(r.guessed_on, r.received_at::date) + 10
                     AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.expense_id = e.id AND x.voided_at IS NULL)
                   ORDER BY gap, e.incurred_on LIMIT 3
                ) m
            ), '[]'::json) AS matches
       FROM emailed_receipts r
      WHERE r.business_id = $1 AND r.filed_at IS NULL AND r.dismissed_at IS NULL
      ORDER BY r.received_at, r.id LIMIT $2`,
    [businessId, limit],
  );
  return rows.map((r) => ({
    id: r.id, contentType: r.content_type, sender: r.sender, subject: r.subject, fileName: r.file_name, receivedAt: r.received_at,
    guess: { totalMinor: r.total === null ? null : Number(r.total), on: r.guessed_on, vendor: r.guessed_vendor },
    matches: (r.matches as { expenseId: string; vendor: string | null; on: string; amountMinor: number | string }[]).map((m) => ({ ...m, amountMinor: Number(m.amountMinor) })),
  }));
}

export async function waitingCount(db: pg.ClientBase, businessId: string): Promise<number> {
  return Number((await db.query("SELECT count(*) AS n FROM emailed_receipts WHERE business_id = $1 AND filed_at IS NULL AND dismissed_at IS NULL", [businessId])).rows[0].n);
}

export class FilingError extends Error {}

/** Attach a waiting receipt to an expense. The stored file becomes that expense's receipt; nothing is copied. */
export async function fileEmailedReceipt(db: pg.ClientBase, actor: { userId: string; businessId: string }, id: string, expenseId: string): Promise<string> {
  const r = (await db.query(
    "SELECT blob_pathname, content_type, byte_size, sha256 FROM emailed_receipts WHERE id = $1 AND business_id = $2 AND filed_at IS NULL AND dismissed_at IS NULL FOR UPDATE",
    [id, actor.businessId],
  )).rows[0];
  if (!r) throw new FilingError("That receipt has already been dealt with.");
  const found = (await db.query("SELECT 1 FROM expenses WHERE id = $1 AND business_id = $2 AND voided_at IS NULL", [expenseId, actor.businessId])).rowCount;
  if (!found) throw new FilingError("That expense isn't in the books any more.");
  const receiptId = (await db.query(
    `INSERT INTO receipts (business_id, expense_id, blob_pathname, content_type, byte_size, sha256)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [actor.businessId, expenseId, r.blob_pathname, r.content_type, r.byte_size, r.sha256],
  )).rows[0].id as string;
  await db.query("UPDATE emailed_receipts SET expense_id = $2, receipt_id = $3, filed_at = now(), filed_by = $4 WHERE id = $1", [id, expenseId, receiptId, actor.userId]);
  return receiptId;
}

/** Not a receipt (or not wanted). It stops waiting; the file stays until the business is removed. */
export async function dismissEmailedReceipt(db: pg.ClientBase, actor: { userId: string; businessId: string }, id: string): Promise<void> {
  await db.query(
    "UPDATE emailed_receipts SET dismissed_at = now(), dismissed_by = $3 WHERE id = $1 AND business_id = $2 AND filed_at IS NULL AND dismissed_at IS NULL",
    [id, actor.businessId, actor.userId],
  );
}

// ---------------------------------------------------------------------------
// Arrival
// ---------------------------------------------------------------------------

export interface DownloadableAttachment extends ArrivedAttachment { download(): Promise<Uint8Array> }

export interface KeepDeps {
  /** A plain query as the app's own role, with no member set. */
  query(sql: string, params: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  put(pathname: string, bytes: Uint8Array, contentType: string): Promise<void>;
  remove(pathname: string): Promise<void>;
  /** Told the business each time something new was kept for it. */
  changed?(businessId: string): void;
  /**
   * Whether this business may be sent a file of this size right now. A host
   * that charges for its copy answers no for a business that is read-only or
   * has kept all it may (src/lib/emailed-receipts.ts). Yes when not given.
   */
  room?(businessId: string, bytes: number): Promise<boolean>;
}

/**
 * Keep what an arrived email holds for each business it was addressed to:
 * its receipt-shaped attachments, or the email itself when it has none.
 * Returns how many files were kept. Runs with no member: the address key is
 * what lets it in, through the two database functions made for it.
 */
export async function keepEmail(deps: KeepDeps, email: ArrivedEmail<DownloadableAttachment>, domain: string): Promise<number> {
  let kept = 0;
  for (const key of keysFrom(email.to, domain).slice(0, 3)) {
    const biz = (await deps.query(
      "SELECT business_id AS id, currency, time_zone FROM app.receipt_mailbox_for($1)", [key],
    )).rows[0];
    if (!biz) continue;
    const today = DateTime.now().setZone(String(biz.time_zone)).toFormat("yyyy-MM-dd");
    const guess = guessFrom(email, { today, currency: String(biz.currency) });
    const wanted = receiptAttachments(email.attachments);
    const items: { bytes: Uint8Array; contentType: string; fileName: string | null }[] = [];
    for (const a of wanted) {
      try { items.push({ bytes: await a.download(), contentType: a.contentType, fileName: a.filename || null }); } catch { /* one bad attachment shouldn't lose the rest */ }
    }
    if (items.length === 0) items.push({ bytes: new TextEncoder().encode(emailAsText(email)), contentType: "text/plain", fileName: null });
    for (const item of items) {
      if (item.bytes.byteLength === 0) continue;
      if (deps.room && !(await deps.room(String(biz.id), item.bytes.byteLength))) continue;
      const pathname = `receipts/${biz.id}/emailed/${randomUUID()}.${EMAILED_TYPES[item.contentType]}`;
      const sha = createHash("sha256").update(item.bytes).digest();
      // With several files in one email the guess can't say which is which, so it only goes on a lone file.
      const g = items.length === 1 ? guess : { totalMinor: null, on: null, vendor: guess.vendor };
      await deps.put(pathname, item.bytes, item.contentType);
      const id = (await deps.query(
        "SELECT app.save_emailed_receipt($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) AS id",
        [key, pathname, item.contentType, item.bytes.byteLength, sha, email.from, email.subject || "(no subject)", item.fileName, g.totalMinor, g.on, g.vendor],
      )).rows[0]?.id;
      if (id) { kept++; deps.changed?.(String(biz.id)); }
      else await deps.remove(pathname).catch(() => {}); // the same file had already arrived
    }
  }
  return kept;
}
