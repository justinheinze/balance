// The skills pack: ready-made instructions an assistant can load, each one
// built on two pans' connector tools. Downloaded from Settings, Connected
// assistants as a zip with one folder per skill (SKILL.md inside), the layout
// assistant apps that support skills expect.
//
// Like the connector's prompts, a skill never asks the assistant to work out
// totals or tax rules on its own.

import { zipSync, strToU8 } from "fflate";

export interface Skill {
  /** Folder and skill name: lowercase words with hyphens. */
  name: string;
  /** When the assistant should use it, in one sentence. */
  description: string;
  /** Needs a connection that can record. */
  records?: boolean;
  body: string;
}

const RULES = `## Rules that always apply

- Use the two pans connector's tools for every number. Quote the totals they return; don't add, subtract or estimate amounts yourself.
- Anything that depends on a tax rule (what's deductible, what's owed, which form) is a question for the business's tax preparer. List it; don't answer it.
- Clients appear as codes such as "Client 4F2A". Never guess a name. If the person names a client, call \`find_client\` to get the code.
- Call \`get_business\` first so you know the business, its currency, time zone and today's date.`;

const RECORD_RULES = `## Before recording anything

- Show the person exactly what you'll record and wait for them to confirm. Never record what they haven't confirmed.
- Give every recording call a \`request_id\` that's unique to that entry, so a retry never records it twice.
- After recording, give the change ids and say that each one can be undone with \`undo_change\`, or from Settings, AI, Connected assistants in two pans.`;

export const SKILLS: Skill[] = [
  {
    name: "twopans-month-end-close",
    description: "Close a month in two pans: what's left in the review inbox, missing receipts, and the month's profit and loss, ending in a checklist.",
    body: `# Month-end close

Use when the person wants to close, wrap up or review a month in two pans.

1. Ask which month if they didn't say. "Last month" means the month before today in the business's time zone.
2. Call \`get_review_inbox\` if it's available. Summarize what's waiting by kind, largest amounts first. Don't act on anything.
3. Call \`get_missing_receipts\` for the month. List the expenses without a receipt, largest first.
4. Call \`get_profit_and_loss\` for the month. Give income, expenses and net as returned. Point out a category that stands out next to the others, and offer \`get_report_entries\` for its rows.
5. End with a short checklist: items to sort, receipts to find, anything to ask the preparer.

${RULES}`,
  },
  {
    name: "twopans-sort-bank-lines",
    description: "Sort spending waiting in two pans' review inbox: suggest a category and vendor for each bank line, then record the ones the person confirms.",
    records: true,
    body: `# Sort bank lines

Use when the person wants to categorize or clear spending in two pans' inbox. Needs a connection that can record.

1. Call \`list_categories\` and \`get_review_inbox\`. Work on the "What was this spending?" items.
2. For each line, suggest an expense category and a vendor name. Use \`suggestedCategoryId\` when two pans has one; it comes from the business's rules or its category helper.
3. Show the suggestions as a short table (date, description, amount, category, vendor) and wait.
4. For each line the person confirms, call \`expense_from_bank_line\`. For lines they say aren't expenses, leave them for the person to set aside in two pans.

${RECORD_RULES}

${RULES}`,
  },
  {
    name: "twopans-receipt-chase",
    description: "Find expenses in two pans that still need a receipt and draft a short note asking whoever paid for them.",
    body: `# Chase missing receipts

Use when the person wants to find or follow up on missing receipts.

1. Call \`get_missing_receipts\` for the period they name, or this month.
2. Group the expenses by vendor, largest first. Say what threshold two pans used, or that every expense is listed until the tax preparer sets one.
3. Draft a short, friendly note asking for the receipts, listing date, vendor and amount for each. Don't send it; give it to the person.

${RULES}`,
  },
  {
    name: "twopans-preparer-packet",
    description: "Prepare a year's summary from two pans for the tax preparer: totals by tax line, plus the settings and notes still waiting on them.",
    body: `# Summary for the tax preparer

Use when the person wants to send their year to their accountant or tax preparer.

1. Ask which year if they didn't say.
2. Call \`get_tax_lines\` for the year. Present income and expenses by tax line with the totals two pans gives. If two pans says the mapping isn't confirmed, say that first and plainly.
3. Call \`get_profit_and_loss\` for the year and list any notes or unconfirmed settings it returns as questions for the preparer.
4. If the business collects sales tax, call \`get_sales_tax\` for the year and include its totals.
5. Write it so it can be emailed as is. Mention that two pans' year-end package (Export) has the full reports and receipts.

${RULES}`,
  },
  {
    name: "twopans-sales-tax-check",
    description: "Check a sales tax period in two pans before filing: taxable sales and tax collected by rate, with anything that needs a second look.",
    body: `# Sales tax check

Use when the person is about to file sales tax or asks what they collected.

1. Ask which period they file for (month, quarter or year) if they didn't say.
2. Call \`get_sales_tax\` for it. Give taxable sales and tax collected by rate, exactly as returned.
3. If a rate looks unexpected or a total is zero where the person expected sales, say so and offer \`get_report_entries\` for the rows.
4. Whether something is taxable, and what's owed after any adjustments, are questions for the tax preparer or the state; list them.

${RULES}`,
  },
  {
    name: "twopans-record-from-notes",
    description: "Turn a list of sales or expenses the person pastes or dictates into entries in two pans, after they confirm each one.",
    records: true,
    body: `# Record from notes

Use when the person gives you a list of payments taken or expenses paid (from notes, a message or a photo) to add to two pans. Needs a connection that can record.

1. Call \`list_categories\`. For each item, work out whether it's a client payment (\`record_payment\`) or an expense (\`record_expense\`), its date, amount, how it was paid, and the category.
2. For a client payment, call \`find_client\` with the name the person gave to get the code. If there's no match, ask whether to add a new client.
3. Show everything as a table and ask the person to confirm or correct it. Ask about anything you weren't sure of instead of guessing.
4. Record the confirmed items one by one.

${RECORD_RULES}

${RULES}`,
  },
];

export function skillMarkdown(s: Skill): string {
  return `---\nname: ${s.name}\ndescription: ${s.description}\n---\n\n${s.body}\n`;
}

const README = `# two pans skills

Ready-made tasks for an AI assistant connected to two pans. Each folder holds one skill (a SKILL.md file).

1. Connect the assistant first: two pans, Settings, AI, Connected assistants, then add the connector address in your assistant app.
2. Add these skills to your assistant. Most apps that support skills accept this zip, or each folder, as an upload.

Skills marked "Needs a connection that can record" only work when you allowed recording when connecting.
Everything an assistant records is listed in two pans under Settings, AI, Connected assistants, where you can undo it.
`;

/** The skills pack as a zip: one folder per skill, plus a README. */
export function skillsZip(): Uint8Array {
  const files: Record<string, Uint8Array> = { "twopans-skills/README.md": strToU8(README) };
  for (const s of SKILLS) files[`twopans-skills/${s.name}/SKILL.md`] = strToU8(skillMarkdown(s));
  return zipSync(files, { level: 6 });
}
