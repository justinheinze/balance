// Guesses which column of a new kind of CSV is which, for exports whose
// column names don't say. A "choose" model picks a column for each field
// from the file's own headers.
//
// The model sees column names and the shape of each column's values. It sees
// example values only for dates, times, amounts and short repeated codes
// (such as "Visa" or "Cash"), never for free text, so client names and
// descriptions in the file stay out of it. The guess fills in the column
// choices on the import screen; the person checks them before importing.

import type pg from "pg";
import type { ChooseRequest } from "./assist";
import { AssistanceError, whyUnavailable, withAi, type AiDeps } from "./assistance";
import { FIELDS, type Target } from "./import-fields";
import type { Actor } from "./ledger";
import { maskDigits } from "./mask";

export const MAPPING_PROMPT_VERSION = "import-mapping-1";
/** A pick below this is left for the person to choose. */
const USE_FROM = 0.5;
const MAX_COLUMNS = 40;
const MAX_ROWS = 20;

export type Shape = "date" | "time" | "amount" | "number" | "code" | "text" | "empty";

export interface ColumnProfile {
  header: string;
  shape: Shape;
  /** Only for shapes that can't hold a name or a description. */
  examples: string[];
}

const DATE = /^(\d{4}-\d{2}-\d{2}([T ][\d:.]+Z?)?|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})$/;
const TIME = /^\d{1,2}:\d{2}(:\d{2})?\s?(am|pm)?$/i;
const AMOUNT = /^\(?-?[$€£]?\s?-?\d{1,3}(,?\d{3})*(\.\d{1,2})?\)?-?$/;
const NUMBER = /^[\d-]+$/;
const TENDER_WORD = /^(card|cash|check|cheque|visa|mastercard|master card|amex|american express|discover|debit|credit|credit card|debit card|transfer|bank transfer|ach|gift card|gift|other|apple pay|google pay|contactless|chip|swipe|keyed)$/i;

/** Describes each column by what its values look like. */
export function profileColumns(headers: string[], rows: Record<string, string>[]): ColumnProfile[] {
  return headers.slice(0, MAX_COLUMNS).map((header) => {
    const values = rows.slice(0, MAX_ROWS).map((r) => String(r[header] ?? "").trim()).filter(Boolean);
    if (values.length === 0) return { header, shape: "empty", examples: [] };
    const all = (re: RegExp) => values.every((v) => re.test(v));
    const distinct = [...new Set(values)];
    const shape: Shape =
      all(DATE) ? "date"
      : all(TIME) ? "time"
      : all(AMOUNT) && values.some((v) => /\.\d{2}\)?-?$/.test(v)) ? "amount"
      : all(NUMBER) ? "number"
      : distinct.length <= 6 && distinct.every((v) => v.length <= 14 && /^[\p{L} ]+$/u.test(v)) && values.length >= distinct.length * 2 ? "code"
      : "text";
    // Free text and repeated words could be names, and long numbers could be accounts, so those get no examples,
    // except payment method words, which are what make that column recognizable.
    const safe = shape === "date" || shape === "time" || shape === "amount" || (shape === "code" && distinct.every((v) => TENDER_WORD.test(v)));
    const examples = safe ? distinct.slice(0, 3).map((v) => maskDigits(v).slice(0, 24)) : [];
    return { header: maskDigits(header).slice(0, 60), shape, examples };
  });
}

const SHAPE_WORDS: Record<Shape, string> = {
  date: "dates", time: "times", amount: "amounts", number: "whole numbers or codes", code: "a few repeated words", text: "free text", empty: "empty",
};

export interface MappingGuess {
  suggestionId: string;
  /** Field key -> column header. */
  columns: Record<string, string>;
  confidence: Record<string, number>;
}

export async function guessMapping(
  deps: AiDeps, actor: Actor,
  req: { target: Target; fieldKeys: string[]; headers: string[]; rows: Record<string, string>[] },
): Promise<MappingGuess> {
  const fields = FIELDS[req.target].filter((f) => req.fieldKeys.includes(f.key));
  if (fields.length === 0) throw new AssistanceError("Choose what the file contains first.");
  await deps.ledger.tx(actor, async (db) => {
    const why = await whyUnavailable(db, deps.adapters, actor.businessId, "import_mapping", "choose");
    if (why) throw new AssistanceError(why.message);
  });
  const headers = req.headers.slice(0, MAX_COLUMNS);
  const profiles = profileColumns(headers, req.rows);
  const options = {
    ...Object.fromEntries(profiles.map((p, i) => [
      `h${i + 1}`,
      `"${p.header}": ${SHAPE_WORDS[p.shape]}${p.examples.length ? `, such as ${p.examples.map((e) => `"${e}"`).join(", ")}` : ""}`,
    ])),
    none: "The file doesn't have this column",
  };
  const choose: ChooseRequest = {
    state: { file_contains: req.target.replace("_", " "), columns: Object.values(options).slice(0, -1) },
    questions: Object.fromEntries(fields.map((f, i) => [`f${i + 1}`, {
      instructions: `Which column holds the ${f.label.toLowerCase()}?${f.hint ? ` ${f.hint}` : ""}`,
      options,
    }])),
  };
  const res = await withAi(deps, actor, "import_mapping", "choose", async (a, k) => ({ ...(await a.choose!(k, choose)), adapter: a.key }));

  // Keep confident picks; when two fields pick the same column, the surer one keeps it.
  const picks = fields
    .map((f, i) => ({ f, a: res.answers[`f${i + 1}`]! }))
    .filter(({ a }) => a.choice !== "none" && a.confidence >= USE_FROM)
    .sort((x, y) => y.a.confidence - x.a.confidence);
  const columns: Record<string, string> = {};
  const confidence: Record<string, number> = {};
  const used = new Set<string>();
  for (const { f, a } of picks) {
    const header = headers[Number(a.choice.slice(1)) - 1];
    if (!header || used.has(header)) continue;
    used.add(header);
    columns[f.key] = header;
    confidence[f.key] = a.confidence;
  }
  // A statement has one amount column or a debit and credit pair.
  if (req.target === "bank_transactions") {
    if (columns.debit && columns.credit) delete columns.amount;
    else { delete columns.debit; delete columns.credit; }
  }

  const suggestionId = await deps.ledger.tx(actor, async (db) => (await db.query(
    `INSERT INTO ai_suggestions (business_id, kind, payload, confidence, reason, adapter_key, model, prompt_version)
     VALUES ($1, 'import_mapping', $2, $3, $4, $5, $6, $7) RETURNING id`,
    [actor.businessId, { target: req.target, columns, confidence },
      Object.keys(confidence).length ? Math.min(...Object.values(confidence)) : null,
      "From the column names and what their values look like.", res.adapter, res.usage.model, MAPPING_PROMPT_VERSION],
  )).rows[0].id as string);
  return { suggestionId, columns, confidence };
}

/** After an import: accepted if the person kept every column the helper picked, rejected otherwise. */
export async function settleMappingGuess(db: pg.ClientBase, actor: Actor, suggestionId: string, chosen: Record<string, string>): Promise<void> {
  const s = (await db.query(
    "SELECT payload FROM ai_suggestions WHERE id = $1 AND business_id = $2 AND kind = 'import_mapping' AND status = 'pending'",
    [suggestionId, actor.businessId],
  )).rows[0];
  if (!s) return;
  const guessed = s.payload.columns as Record<string, string>;
  const kept = Object.entries(guessed).every(([k, v]) => chosen[k] === v);
  await db.query(
    "UPDATE ai_suggestions SET status = $3, decided_by = $4, decided_at = now() WHERE id = $1 AND business_id = $2 AND status = 'pending'",
    [suggestionId, actor.businessId, kept ? "accepted" : "rejected", actor.userId],
  );
}

/** Flattens a saved mapping's columns to field keys ("lines.tip"), to compare with a guess. */
export function flatColumns(columns: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(columns)) {
    if (typeof v === "string") out[k] = v;
    else if (v && typeof v === "object") for (const [k2, v2] of Object.entries(v)) if (typeof v2 === "string") out[`${k}.${k2}`] = v2;
  }
  return out;
}
