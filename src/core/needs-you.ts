// What the phone's Today screen leads with: how many things are waiting, said
// in words, and the first one put as a question. Pure, so it can be tested.

import type { InboxItem, InboxKind } from "./inbox";

/** The order items are offered in, the same as the Inbox page's groups. */
export const ANSWER_ORDER: InboxKind[] = [
  "connection_problem", "unreadable", "match_suggestion", "money_out", "money_in",
  "deposit_off", "deposit_no_bank_line", "source_flag", "uncategorized_expense",
];

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];

/** "Eleven things need you." Counts past twelve are written as figures. */
export function needsLine(count: number): string {
  if (count === 1) return "One thing needs you.";
  return `${WORDS[count] ?? String(count)} things need you.`;
}

/** The item to put first: the earliest kind in ANSWER_ORDER, keeping the inbox's own order within a kind. */
export function firstToAnswer(items: InboxItem[]): InboxItem | null {
  for (const kind of ANSWER_ORDER) {
    const found = items.find((i) => i.kind === kind);
    if (found) return found;
  }
  return items[0] ?? null;
}

/** The item as one plain question or statement. `money` formats minor units, without a sign. */
export function questionFor(item: InboxItem, money: (minor: number) => string): string {
  switch (item.kind) {
    case "match_suggestion": {
      const amount = money(Math.abs(item.amountMinor));
      const label = item.target.label;
      return item.target.type === "deposit"
        ? `Is this ${amount} the ${label.charAt(0).toLowerCase()}${label.slice(1)}?`
        : `Is this ${amount} the expense for ${label}?`;
    }
    case "money_out":
      return `What was the ${money(Math.abs(item.amountMinor))} at ${item.vendorName || "this vendor"}?`;
    case "money_in":
      return `Where did this ${money(Math.abs(item.amountMinor))} come from?`;
    default:
      return item.title;
  }
}
