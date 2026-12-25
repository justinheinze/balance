// What may leave two pans for a model call. The brief's rule: send
// descriptions, amounts and categories only, and strip account identifiers
// and client names first. Every helper runs its input through here before an
// AI adapter sees it.
//
// - Long digit runs (card, account, routing numbers) are masked to the last
//   four, the same as raw events are (maskDigits).
// - Email addresses and phone numbers are replaced.
// - Client names become a stable short code, "Client 4F2A", so answers about
//   the same client still line up without the name ever being sent.
// - Account nicknames become "[account]".

import { createHash } from "node:crypto";
import { maskDigits } from "./mask";

export interface RedactContext {
  clients: { id: string; name: string }[];
  accountNicknames: string[];
}

export const EMPTY_REDACT_CONTEXT: RedactContext = { clients: [], accountNicknames: [] };

/** A stable short code for a client, the same every time for the same party. */
export function clientCode(partyId: string): string {
  return "Client " + createHash("sha256").update(partyId).digest("hex").slice(0, 4).toUpperCase();
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// North American and international numbers with separators, e.g.
// (512) 555-0100, 512.555.0100, +1 512 555 0100. Plain digit runs of 8 or
// more are already handled by maskDigits.
const PHONE = /(?:\+?\d{1,2}[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4}\b/g;

const ISO_DATE = /\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?\b/g;
// Record ids, which can hold digit runs that would otherwise be masked as account numbers.
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const escape =(s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Builds one replacer per context, longest names first so "Ann Lee" wins over "Ann". */
export function redactor(ctx: RedactContext): (text: string) => string {
  const names = ctx.clients
    .filter((c) => c.name.trim().length >= 2)
    .map((c) => ({ re: new RegExp(`(?<![\\p{L}\\p{N}])${escape(c.name.trim()).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "giu"), code: clientCode(c.id), len: c.name.length }))
    .sort((a, b) => b.len - a.len);
  const accounts = ctx.accountNicknames
    .filter((n) => n.trim().length >= 3)
    .map((n) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(n.trim()).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "giu"))
    .sort((a, b) => b.source.length - a.source.length);
  return (text: string) => {
    // Keep record ids and ISO dates out of the number masking, which would read
    // 2026-11-05 as 8 digits. They are put back at the end.
    const kept: string[] = [];
    const keep = (m: string) => `\u0000${String.fromCharCode(0xe000 + kept.push(m) - 1)}\u0000`;
    let out = text.replace(UUID, keep).replace(ISO_DATE, keep);
    out = maskDigits(out.replace(EMAIL, "[email]").replace(PHONE, "[phone]"));
    for (const n of names) out = out.replace(n.re, n.code);
    for (const a of accounts) out = out.replace(a, "[account]");
    return out.replace(/\u0000([\ue000-\uf8ff])\u0000/g, (_, ch: string) => kept[ch.charCodeAt(0) - 0xe000]!);
  };
}

/** Redacts every string in a JSON-like value. Keys are left as they are. */
export function redactValue<T>(value: T, ctx: RedactContext): T {
  const r = redactor(ctx);
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return r(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}
