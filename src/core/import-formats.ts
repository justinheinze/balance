// Changing a saved CSV format. Each format is a CSV connection whose
// settings hold the column mapping (src/adapters/csv/mapping.ts).
//
// A change applies to files imported from then on. Rows already imported
// stay as they are, because the stored rows were masked and identified with
// the old choices. Two kinds of change mean files already imported would
// come in again as new rows, so the editor asks before saving them:
//   - choosing a different Transaction ID column, and
//   - with no ID column, changing which columns hold dates, times and
//     amounts (rows without an ID are recognized by those values).

import { CsvMapping, structuredColumns, type ParsedMapping } from "@/adapters/csv/mapping";

export class FormatError extends Error {}

/** The mapping as field key -> column, the shape the import screen edits ("lines.tip" for line columns). */
export function flatMapping(columns: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(columns)) {
    if (typeof v === "string") out[k] = v;
    else if (v && typeof v === "object") for (const [lk, lv] of Object.entries(v)) if (typeof lv === "string") out[`${k}.${lk}`] = lv;
  }
  return out;
}

const idOf = (m: ParsedMapping) => (m.columns as { id?: string }).id;
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/** Why saving `next` over `prev` would make files already imported come in again, or null. */
export function reimportRisk(prev: ParsedMapping, next: ParsedMapping): string | null {
  if (idOf(prev) !== idOf(next)) {
    return "You changed the Transaction ID column. Files you already imported with this format would come in again as new rows.";
  }
  if (!idOf(next) && !sameSet(structuredColumns(prev), structuredColumns(next))) {
    return "This format has no Transaction ID column, so two pans recognizes rows it already has by their dates and amounts. You changed which columns those are, so files you already imported would come in again as new rows.";
  }
  return null;
}

/** Checks an edited mapping. The kind of file can't change, and a statement keeps an account. */
export function checkEdit(prevSettings: unknown, nextSettings: unknown): { prev: ParsedMapping; next: ParsedMapping } {
  const prev = CsvMapping.safeParse(prevSettings);
  if (!prev.success) throw new FormatError("This saved format can't be read. Set up a new one instead.");
  const next = CsvMapping.safeParse(nextSettings);
  if (!next.success) throw new FormatError("Some required columns aren't chosen yet. Fill in every field marked required.");
  if (prev.data.target !== next.data.target) throw new FormatError("A saved format keeps the kind of file it reads. Set up a new format for a different kind.");
  return { prev: prev.data, next: next.data };
}
