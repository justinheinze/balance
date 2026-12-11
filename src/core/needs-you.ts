import type { InboxItem, InboxKind } from "./inbox";

export const INBOX_GROUPS: { title: string; kinds: InboxKind[] }[] = [
  { title: "Connections", kinds: ["connection_problem", "unreadable"] },
  { title: "Matches to confirm", kinds: ["match_suggestion"] },
  { title: "Spending to sort", kinds: ["money_out"] },
  { title: "Money in to explain", kinds: ["money_in"] },
  { title: "Deposits", kinds: ["deposit_off", "deposit_no_bank_line"] },
  { title: "Other checks", kinds: ["source_flag", "uncategorized_expense"] },
];

export const ANSWER_ORDER = INBOX_GROUPS.flatMap((group) => group.kinds);

export function inboxSummary(items: InboxItem[]) {
  const groups = INBOX_GROUPS.flatMap(({ title, kinds }) => {
    const count = items.filter((item) => kinds.includes(item.kind)).length;
    return count ? [{ title, count }] : [];
  });
  const preview = groups.slice(0, 2).map(({ title, count }) => `${title} (${count})`);
  const remaining = groups.slice(2).reduce((sum, group) => sum + group.count, 0);
  if (remaining) preview.push(`${remaining} more`);
  return preview.join(" · ");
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
