// Ready-made tasks ("skills") an assistant offers as prompts, such as a month-end
// review. Each one is instructions that use two pans' tools; it never asks the
// assistant to work out totals or tax rules on its own.

import { can } from "../roles";
import type { Prompt } from "./server";
import type { McpCtx } from "./tools";

const records = (c: McpCtx) => c.scope === "read write" && can(c.role, "reviewInbox");
const period = (a: Record<string, string>, fallback: string) => a.period?.trim() || fallback;

const RULES =
  "Quote totals from two pans' tools; don't add up numbers yourself. Anything that depends on a tax rule is a question for the business's tax preparer, so list it rather than answering it. " +
  "Clients appear as codes; never guess a client's name.";

export const PROMPTS: Prompt<McpCtx>[] = [
  {
    name: "month_end_review",
    title: "Month-end review",
    description: "Walk through closing a month: what's left in the inbox, missing receipts, and the month's profit and loss.",
    arguments: [{ name: "period", description: 'The month, such as "2026-11". Leave empty for this month.' }],
    available: (c) => can(c.role, "viewReports"),
    text: (a) => [
      `Help me close ${period(a, "this month")} in two pans.`,
      "1. Call get_business so you know the business, its time zone and today's date.",
      "2. If get_review_inbox is available, summarize what is waiting, grouped by kind, with the largest amounts first.",
      `3. Call get_missing_receipts for ${period(a, "this month")} and list the expenses that still need a receipt.`,
      `4. Call get_profit_and_loss for ${period(a, "this month")}. Give income, expenses and net, and point out any category that looks unusual compared with the rest.`,
      "5. End with a short checklist of what I still need to do.",
      RULES,
    ].join("\n"),
  },
  {
    name: "sort_bank_lines",
    title: "Sort bank lines",
    description: "Go through spending in the review inbox, suggest a category for each line, and record the ones I confirm.",
    available: records,
    text: () => [
      "Help me sort the bank lines waiting in two pans' review inbox.",
      "1. Call list_categories and get_review_inbox. Look at the \"What was this spending?\" items.",
      "2. For each, suggest an expense category and a vendor name. Use the suggested category when two pans has one.",
      "3. Show me the suggestions as a short table and wait for me to confirm or correct them.",
      "4. For each line I confirm, call expense_from_bank_line. Tell me the change ids, and remind me I can undo any of them.",
      "Don't record anything I haven't confirmed. " + RULES,
    ].join("\n"),
  },
  {
    name: "receipt_follow_up",
    title: "Chase missing receipts",
    description: "List expenses without a receipt and draft a short note to whoever paid for them.",
    arguments: [{ name: "period", description: 'A month, quarter or year, such as "2026-Q4". Leave empty for this month.' }],
    available: (c) => can(c.role, "viewReports"),
    text: (a) => [
      `Call get_missing_receipts for ${period(a, "this month")}.`,
      "Group the expenses by vendor, largest first, and draft a short, friendly note asking for the receipts.",
      "Mention the threshold two pans uses, or that every expense is listed until the tax preparer sets one.",
      RULES,
    ].join("\n"),
  },
  {
    name: "preparer_summary",
    title: "Summary for the tax preparer",
    description: "Totals by tax line for a year, plus the settings still waiting on the preparer.",
    arguments: [{ name: "year", description: 'The year, such as "2026".', required: true }],
    available: (c) => can(c.role, "viewReports"),
    text: (a) => [
      `Prepare a summary of ${a.year} for our tax preparer.`,
      `1. Call get_tax_lines with period "${a.year}" and present income and expenses by tax line, with the totals two pans gives.`,
      "2. If two pans says the mapping isn't confirmed, say so first and plainly.",
      `3. Call get_profit_and_loss with period "${a.year}" and list any notes or unconfirmed settings it returns as questions for the preparer.`,
      `4. Call get_sales_tax with period "${a.year}" if the business collects sales tax.`,
      "Write it so it can be emailed as is. " + RULES,
    ].join("\n"),
  },
];
