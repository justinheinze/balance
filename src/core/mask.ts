// Masks anything that looks like a full account, card or routing number:
// 8 or more digits, optionally separated by single spaces or dashes. Keeps
// the last four so a person can still recognise it, e.g. "••••6789".
// Applied by adapters to free-text fields (names, memos, descriptions)
// before a payload is stored, so raw events never hold full numbers either.
// Not applied to dates or amounts: "2026-11-05" would look like 8 digits.

const LONG_DIGIT_RUN = /\d(?:[ -]?\d){7,}/g;

export function maskDigits(text: string): string {
  return text.replace(LONG_DIGIT_RUN, (run) => "••••" + run.replace(/\D/g, "").slice(-4));
}
