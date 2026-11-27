// Reads a receipt into a suggested total, date and vendor.
//
// 1. Balance reads the text itself (a TextReader adapter: OCR for photos, the
//    text layer for PDFs). The photo stays on Balance's side.
// 2. The text is redacted, and Balance lists the amounts, dates and names on it.
// 3. A "choose" model picks which amount is the total, which date is the
//    receipt's and which name is the vendor, with a confidence for each.
// 4. Anything it isn't sure of goes to an "extract" model with the same
//    redacted text, and with the photo only when the owner allowed photos.
// 5. The result is stored as a suggestion. It reaches the books only when a
//    person saves the expense with it, or confirms it against an expense.

import type pg from "pg";
import { DateTime } from "luxon";
import { z } from "zod";
import { AiError, type ChooseRequest, type TextReader } from "./assist";
import { AssistanceError, loadAssistance, whyUnavailable, withAi, type AiDeps } from "./assistance";
import type { Actor } from "./ledger";
import { minorDigits, parseAmount } from "./money";
import { receiptCandidates, sameVendor, type Candidate } from "./receipt-candidates";
import { redactor } from "./redact";

export const RECEIPT_PROMPT_VERSION = "receipt-1";
/** At or above this, a pick from the choose model is used as is. */
export const SURE = 0.7;
const MAX_TEXT = 6000;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export interface ReceiptDeps extends AiDeps {
  reader: TextReader;
}

export interface ReceiptFile {
  data: Buffer;
  contentType: string;
}

type Field = "total" | "date" | "vendor";
export interface FieldReading {
  /** 0 to 1 from the choose model; null when the extract model filled it in. */
  confidence: number | null;
  by: "choose" | "extract";
}

export interface ReceiptReading {
  suggestionId: string;
  currency: string;
  totalMinor: number | null;
  /** ISO date. */
  date: string | null;
  vendor: string | null;
  /** An existing vendor with the same name, if there is one. */
  vendorId: string | null;
  fields: Record<Field, FieldReading | null>;
  /** True when the photo itself was sent, because the owner allowed it. */
  sentPhoto: boolean;
}

interface Context {
  currency: string;
  today: string;
  sendPhotos: boolean;
  canChoose: boolean;
  canExtract: boolean;
  redact: (s: string) => string;
  vendors: { id: string; name: string }[];
}

async function loadContext(db: pg.ClientBase, deps: ReceiptDeps, businessId: string): Promise<Context> {
  const why = await whyUnavailable(db, deps.adapters, businessId, "receipts", "choose");
  const whyExtract = await whyUnavailable(db, deps.adapters, businessId, "receipts", "extract");
  if (why && whyExtract) throw new AssistanceError(why.message);
  const b = (await db.query(
    "SELECT currency, to_char(now() AT TIME ZONE time_zone, 'YYYY-MM-DD') AS today FROM businesses WHERE id = $1", [businessId],
  )).rows[0];
  const clients = (await db.query("SELECT id, display_name FROM parties WHERE business_id = $1 AND type = 'client'", [businessId])).rows;
  const accounts = (await db.query("SELECT nickname FROM accounts WHERE business_id = $1 AND nickname IS NOT NULL", [businessId])).rows;
  const vendors = (await db.query(
    "SELECT id, display_name FROM parties WHERE business_id = $1 AND type IN ('vendor', 'practitioner') AND voided_at IS NULL", [businessId],
  )).rows;
  return {
    currency: b.currency,
    today: b.today,
    sendPhotos: (await loadAssistance(db, businessId)).settings.sendPhotos,
    canChoose: !why,
    canExtract: !whyExtract,
    redact: redactor({ clients: clients.map((c) => ({ id: c.id, name: c.display_name })), accountNicknames: accounts.map((a) => a.nickname) }),
    vendors: vendors.map((v) => ({ id: v.id, name: v.display_name })),
  };
}

function question(instructions: string, cands: Candidate[], none: string) {
  return {
    instructions,
    options: { ...Object.fromEntries(cands.map((c, i) => [`o${i + 1}`, c.label])), none },
  };
}

const Extracted = z.object({
  total: z.string().max(20).nullable(),
  date: z.string().max(10).nullable(),
  vendor: z.string().max(120).nullable(),
});

const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["total", "date", "vendor"],
  properties: {
    total: { type: ["string", "null"], description: "The total paid, as a plain decimal such as 57.09, including tax and tip. Null if it isn't shown." },
    date: { type: ["string", "null"], description: "The date of the purchase as YYYY-MM-DD. Null if it isn't shown." },
    vendor: { type: ["string", "null"], description: "The business that issued the receipt, as printed. Null if it isn't shown." },
  },
} as const;

/** Reads one receipt file and stores what it found as a suggestion. `receiptId` ties it to a stored receipt. */
export async function readReceipt(deps: ReceiptDeps, actor: Actor, file: ReceiptFile, opts: { receiptId?: string } = {}): Promise<ReceiptReading> {
  const ctx = await deps.ledger.tx(actor, (db) => loadContext(db, deps, actor.businessId));
  if (file.contentType === "image/heic") {
    throw new AssistanceError("Balance can't read HEIC photos yet. Save the photo as JPEG and try again.");
  }
  if (!deps.reader.types.includes(file.contentType)) throw new AssistanceError("Balance can read JPEG, PNG and WebP photos, and PDFs.");

  let text = "";
  let textConfidence: number | null = null;
  try {
    const read = await deps.reader.read(file);
    text = ctx.redact(read.text).slice(0, MAX_TEXT);
    textConfidence = read.confidence;
  } catch {
    // Treated like a receipt with no readable text.
  }
  const photo = (PHOTO_TYPES as readonly string[]).includes(file.contentType) && ctx.sendPhotos
    ? { mediaType: file.contentType as (typeof PHOTO_TYPES)[number], data: file.data }
    : undefined;
  const legible = text.replace(/[^\p{L}\p{N}]/gu, "").length >= 20 && (textConfidence === null || textConfidence >= 0.4);
  if (!legible && !(photo && ctx.canExtract)) {
    throw new AssistanceError(
      ctx.sendPhotos || !(PHOTO_TYPES as readonly string[]).includes(file.contentType)
        ? "Balance couldn't read any text on this receipt. Try a sharper, well lit photo."
        : "Balance couldn't read any text on this photo. Try a sharper, well lit photo, or let the owner allow sending photos in Settings, Assistance.",
    );
  }

  const cands = receiptCandidates(text, { today: ctx.today, monthFirst: ["USD", "CAD"].includes(ctx.currency) });
  const values: Record<Field, string | null> = { total: null, date: null, vendor: null };
  const fields: Record<Field, FieldReading | null> = { total: null, date: null, vendor: null };
  const models: { adapter: string; model: string }[] = [];

  // Step 3: pick among what Balance found.
  const lists: Record<Field, Candidate[]> = { total: cands.totals, date: cands.dates, vendor: cands.vendors };
  const asked = (Object.keys(lists) as Field[]).filter((f) => lists[f].length > 0);
  if (ctx.canChoose && legible && asked.length > 0) {
    const req: ChooseRequest = {
      state: { receipt_text: text, currency: ctx.currency, today: ctx.today },
      questions: Object.fromEntries(asked.map((f) => [f, {
        total: question("Which amount is the total the customer paid, including tax and tip?", lists.total, "None of these is the total"),
        date: question("Which is the date of the purchase?", lists.date, "None of these is the purchase date"),
        vendor: question("Which is the name of the business that issued this receipt?", lists.vendor, "None of these is the business's name"),
      }[f]])),
    };
    try {
      const res = await withAi(deps, actor, "receipts", "choose", async (a, k) => ({ ...(await a.choose!(k, req)), adapter: a.key }));
      models.push({ adapter: res.adapter, model: res.usage.model });
      for (const f of asked) {
        const ans = res.answers[f]!;
        if (ans.choice === "none") continue;
        values[f] = lists[f][Number(ans.choice.slice(1)) - 1]!.value;
        fields[f] = { confidence: ans.confidence, by: "choose" };
      }
    } catch (e) {
      if (!(e instanceof AiError) || !ctx.canExtract) throw e;
    }
  }

  // Step 4: fill in what's missing or unsure.
  const unsure = (Object.keys(values) as Field[]).filter((f) => !fields[f] || (fields[f]!.confidence ?? 0) < SURE);
  let sentPhoto = false;
  if (unsure.length > 0 && ctx.canExtract) {
    const image = photo;
    try {
      const res = await withAi(deps, actor, "receipts", "extract", async (a, k) => ({
        ...(await a.extract!(k, {
          instructions:
            "Read this receipt for a small business's bookkeeping. Give the total paid, the purchase date and the business that issued it. " +
            `Use only what is printed on it; leave a field null rather than guess. Amounts are in ${ctx.currency}. Today is ${ctx.today}.`,
          ...(legible ? { text } : {}),
          ...(image ? { image } : {}),
          schema: EXTRACT_SCHEMA,
          size: "small",
        })),
        adapter: a.key,
      }));
      sentPhoto = Boolean(image);
      models.push({ adapter: res.adapter, model: res.usage.model });
      const got = Extracted.safeParse(res.value);
      if (got.success) {
        for (const f of unsure) {
          const v = got.data[f]?.trim();
          if (v && valid(f, v, ctx)) {
            values[f] = v;
            fields[f] = { confidence: null, by: "extract" };
          }
        }
      }
    } catch (e) {
      if (!(e instanceof AiError) || models.length === 0) throw e;
    }
  }

  const totalMinor = values.total ? Math.abs(parseAmount(values.total, ctx.currency)) : null;
  if (totalMinor === null && !values.date && !values.vendor) {
    throw new AssistanceError("Balance couldn't find a total, date or vendor on this receipt.");
  }
  const vendorId = values.vendor ? ctx.vendors.find((v) => sameVendor(v.name, values.vendor!))?.id ?? null : null;
  const known = Object.values(fields).map((f) => f?.confidence).filter((c): c is number => typeof c === "number");

  const suggestionId = await deps.ledger.tx(actor, async (db) => {
    if (opts.receiptId) {
      await db.query(
        `UPDATE ai_suggestions SET status = 'superseded'
          WHERE business_id = $1 AND kind = 'receipt' AND target_table = 'receipts' AND target_id = $2 AND status = 'pending'`,
        [actor.businessId, opts.receiptId],
      );
    }
    const { rows } = await db.query(
      `INSERT INTO ai_suggestions (business_id, kind, target_table, target_id, payload, confidence, reason, adapter_key, model, prompt_version)
       VALUES ($1, 'receipt', $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        actor.businessId, opts.receiptId ? "receipts" : null, opts.receiptId ?? null,
        { totalMinor, currency: ctx.currency, date: values.date, vendor: values.vendor, vendorId, fields, sentPhoto, models },
        known.length ? Math.min(...known) : null,
        sentPhoto ? "Read from the receipt's text and photo." : "Read from the receipt's text.",
        models[0]!.adapter, models.map((m) => m.model).join(" + ").slice(0, 80), RECEIPT_PROMPT_VERSION,
      ],
    );
    return rows[0].id as string;
  });

  return { suggestionId, currency: ctx.currency, totalMinor, date: values.date, vendor: values.vendor, vendorId, fields, sentPhoto };
}

function valid(f: Field, v: string, ctx: Context): boolean {
  if (f === "total") {
    if (!new RegExp(`^\\d{1,7}(\\.\\d{1,${Math.max(1, minorDigits(ctx.currency))}})?$`).test(v)) return false;
    return Number(v) > 0;
  }
  if (f === "date") {
    const d = DateTime.fromISO(v);
    const today = DateTime.fromISO(ctx.today);
    return /^\d{4}-\d{2}-\d{2}$/.test(v) && d.isValid && d <= today.plus({ days: 1 }) && d >= today.minus({ years: 3 });
  }
  return v.length >= 2;
}

// ---------------------------------------------------------------------------
// Decisions. Every one is a person's.
// ---------------------------------------------------------------------------

/**
 * After an expense is saved from a suggestion: accepted if the person kept the
 * total and date it read, rejected if they changed either.
 */
export async function settleReceiptSuggestion(db: pg.ClientBase, actor: Actor, suggestionId: string, saved: { totalMinor: number; date: string }): Promise<void> {
  const s = (await db.query(
    "SELECT payload FROM ai_suggestions WHERE id = $1 AND business_id = $2 AND kind = 'receipt' AND status = 'pending'",
    [suggestionId, actor.businessId],
  )).rows[0];
  if (!s) return;
  const kept = s.payload.totalMinor === saved.totalMinor && s.payload.date === saved.date;
  await decide(db, actor, suggestionId, kept ? "accepted" : "rejected");
}

export async function decide(db: pg.ClientBase, actor: Actor, suggestionId: string, status: "accepted" | "rejected"): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE ai_suggestions SET status = $3, decided_by = $4, decided_at = now()
      WHERE id = $1 AND business_id = $2 AND kind = 'receipt' AND status = 'pending'`,
    [suggestionId, actor.businessId, status, actor.userId],
  );
  return rowCount === 1;
}

export interface ReceiptCheck {
  suggestionId: string;
  receiptId: string;
  totalMinor: number | null;
  date: string | null;
  vendor: string | null;
  sentPhoto: boolean;
  /** How it compares with the expense. Null when the receipt didn't show it. */
  matches: { total: boolean | null; date: boolean | null; vendor: boolean | null };
}

/** The open reading of one of this expense's receipts, compared with the expense. */
export async function receiptCheck(db: pg.ClientBase, businessId: string, expenseId: string): Promise<ReceiptCheck | null> {
  const row = (await db.query(
    `SELECT s.id, s.target_id, s.payload, e.amount_minor, e.incurred_on::text AS incurred_on, pa.display_name AS vendor
       FROM ai_suggestions s
       JOIN receipts r ON r.id = s.target_id AND r.voided_at IS NULL
       JOIN expenses e ON e.id = r.expense_id
       LEFT JOIN parties pa ON pa.id = e.vendor_party_id
      WHERE s.business_id = $1 AND s.kind = 'receipt' AND s.target_table = 'receipts' AND s.status = 'pending' AND r.expense_id = $2
      ORDER BY s.created_at DESC LIMIT 1`,
    [businessId, expenseId],
  )).rows[0];
  if (!row) return null;
  const p = row.payload;
  return {
    suggestionId: row.id,
    receiptId: row.target_id,
    totalMinor: p.totalMinor,
    date: p.date,
    vendor: p.vendor,
    sentPhoto: p.sentPhoto === true,
    matches: {
      total: p.totalMinor === null ? null : Number(row.amount_minor) === p.totalMinor,
      date: p.date === null ? null : row.incurred_on === p.date,
      vendor: p.vendor === null ? null : row.vendor ? sameVendor(row.vendor, p.vendor) : false,
    },
  };
}
