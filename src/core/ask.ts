// "Ask your books": a question in plain words, answered from the business's
// own reports.
//
// 1. The question is redacted (a client's name becomes their code).
// 2. A small "extract" model picks which of two pans' read-only report tools
//    to run, and with what period. It never sees the data at this step.
// 3. two pans runs those tools as the person asking, with their row-level
//    security. Results are already redacted, with amounts as decimals.
// 4. A large "extract" model writes a short answer from those rows only.
// 5. Balance checks that every amount in the answer appears in the rows. If
//    one doesn't, the answer is held back and only the rows are shown, so the
//    person never sees a number two pans can't point to.

import { z } from "zod";
import { AiError } from "./assist";
import { AssistanceError, whyUnavailable, withAi, type AiDeps } from "./assistance";
import type { Actor } from "./ledger";
import { clientCode, redactor } from "./redact";
import { can } from "./roles";
import type { Tool } from "./mcp/server";
import { ToolError } from "./mcp/server";
import { READ_TOOLS, type McpCtx } from "./mcp/tools";

/** The report tools a question can use. Inbox, client lookup and anything that writes are left out. */
export const ASK_TOOLS = [
  "get_business", "get_profit_and_loss", "get_profit_and_loss_by_app", "get_report_entries", "list_payments", "list_categories", "get_missing_receipts", "get_sales_tax", "get_tax_lines", "get_recurring_costs", "get_cash_forecast",
] as const;
const MAX_CALLS = 3;
const MAX_DATA_CHARS = 40_000;

export interface AskSource {
  tool: string;
  title: string;
  args: Record<string, unknown>;
  data: unknown;
}

export type AskResult =
  | { kind: "answer"; answer: string; sources: AskSource[] }
  /** The answer had a number two pans couldn't find in the rows, so only the rows are shown. */
  | { kind: "unchecked"; sources: AskSource[]; unmatched: string[] }
  /** It depends on a tax rule: a question for the preparer. */
  | { kind: "preparer"; message: string }
  | { kind: "no_data"; message: string };

const Plan = z.object({
  tax_rule_question: z.boolean(),
  calls: z.array(z.object({ tool: z.string(), args_json: z.string().max(500) })).max(MAX_CALLS),
});
const Answer = z.object({ answer: z.string().min(1).max(1500), answerable: z.boolean() });

const PLAN_SCHEMA = {
  type: "object", additionalProperties: false, required: ["tax_rule_question", "calls"],
  properties: {
    tax_rule_question: { type: "boolean", description: "True when answering needs a tax rule (what is deductible, what is owed, which form to file)." },
    calls: {
      type: "array", maxItems: MAX_CALLS,
      items: {
        type: "object", additionalProperties: false, required: ["tool", "args_json"],
        properties: { tool: { type: "string", enum: [...ASK_TOOLS] }, args_json: { type: "string", description: "The tool's arguments as a JSON object." } },
      },
    },
  },
} as const;

const ANSWER_SCHEMA = {
  type: "object", additionalProperties: false, required: ["answer", "answerable"],
  properties: {
    answer: { type: "string", description: "One to four plain sentences." },
    answerable: { type: "boolean", description: "False when the data doesn't answer the question." },
  },
} as const;

export interface AskDeps extends AiDeps {
  /** Builds the report tools' context for the person asking. */
  toolCtx: Omit<McpCtx, "db">;
}

/** Whether the person can ask: the helper is on, has a key, and their role can see reports and use the helper. */
export async function canAsk(deps: AiDeps, actor: Actor, role: McpCtx["role"]): Promise<boolean> {
  if (!can(role, "viewReports")) return false;
  return deps.ledger.tx(actor, async (db) => !(await whyUnavailable(db, deps.adapters, actor.businessId, "questions", "extract")));
}

export async function askBooks(deps: AskDeps, actor: Actor, question: string): Promise<AskResult> {
  const q = question.trim().slice(0, 500);
  if (q.length < 3) throw new AssistanceError("Type a question first.");
  const tools = READ_TOOLS.filter((t) => (ASK_TOOLS as readonly string[]).includes(t.name) && (!t.available || t.available({ ...deps.toolCtx, db: null })));
  const { redacted, today, names } = await deps.ledger.tx(actor, async (db) => {
    const why = await whyUnavailable(db, deps.adapters, actor.businessId, "questions", "extract");
    if (why) throw new AssistanceError(why.message);
    const clients = (await db.query("SELECT id, display_name FROM parties WHERE business_id = $1 AND type = 'client'", [actor.businessId])).rows;
    const today = (await db.query("SELECT to_char(now() AT TIME ZONE time_zone, 'YYYY-MM-DD') AS d FROM businesses WHERE id = $1", [actor.businessId])).rows[0].d;
    return {
      redacted: redactor({ clients: clients.map((c) => ({ id: c.id, name: c.display_name })), accountNicknames: [] })(q),
      today: today as string,
      // The person asking may see names, so codes are turned back into names for them, on two pans' side.
      names: new Map(clients.map((c) => [clientCode(c.id), c.display_name as string])),
    };
  });
  const show = (text: string) => text.replace(/Client [0-9A-F]{4}/g, (code) => names.get(code) ?? code);
  const shown = (list: AskSource[]) => JSON.parse(show(JSON.stringify(list))) as AskSource[];

  // Step 2: which reports would answer it.
  const plan = await withAi(deps, actor, "questions", "extract", (a, k) => a.extract!(k, {
    instructions:
      "You help a small business owner look things up in their bookkeeping app. Pick the report tools that would answer the question, at most " +
      `${MAX_CALLS}. Today is ${today}. Periods are months like "2026-11", quarters like "2026-Q3" or years like "2026". ` +
      "Clients are named by codes such as \"Client 4F2A\". If the question needs a tax rule, say so and pick no tools.\n\nTools:\n" +
      tools.map((t) => `- ${t.name}: ${t.description} Arguments: ${JSON.stringify(z.toJSONSchema(t.input))}`).join("\n"),
    text: redacted,
    schema: PLAN_SCHEMA,
    size: "small",
  }));
  const p = Plan.safeParse(plan.value);
  if (!p.success) throw new AiError("bad_output", "The question couldn't be turned into a report.");
  if (p.data.tax_rule_question) {
    return { kind: "preparer", message: "That depends on a tax rule, so it's a question for your tax preparer. The tax line summary in Reports has the numbers they'll need." };
  }

  // Step 3: run them as the person asking.
  const sources: AskSource[] = [];
  for (const call of p.data.calls) {
    const t = tools.find((x) => x.name === call.tool);
    if (!t) continue;
    let args: unknown;
    try { args = JSON.parse(call.args_json || "{}"); } catch { continue; }
    const parsed = t.input.safeParse(args);
    if (!parsed.success) continue;
    try {
      const data = await deps.ledger.tx(actor, (db) => (t as Tool<McpCtx>).run({ ...deps.toolCtx, db }, parsed.data as never));
      sources.push({ tool: t.name, title: t.title, args: parsed.data as Record<string, unknown>, data });
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
    }
  }
  if (sources.length === 0) return { kind: "no_data", message: "two pans couldn't find a report that answers that. Try naming a month, a category or a report." };

  // Step 4: answer from the rows only.
  const dataText = JSON.stringify(sources.map((s) => ({ report: s.tool, args: s.args, data: s.data }))).slice(0, MAX_DATA_CHARS);
  const ans = await withAi(deps, actor, "questions", "extract", (a, k) => a.extract!(k, {
    instructions:
      "Answer the owner's question in one to four plain sentences, using only the report data given. Quote amounts exactly as they appear in the data. " +
      "Never add, subtract, average or estimate numbers yourself; if the total they want isn't in the data, say which numbers are there instead. " +
      "Clients appear as codes; never guess a name. If the data doesn't answer the question, say so and set answerable to false. " +
      "Don't give tax advice; anything that depends on a tax rule is for the business's tax preparer.",
    text: `Question: ${redacted}\n\nReport data: ${dataText}`,
    schema: ANSWER_SCHEMA,
    size: "large",
  }));
  const a = Answer.safeParse(ans.value);
  if (!a.success) throw new AiError("bad_output", "The answer didn't come back in the expected shape.");

  // Step 5: every amount must be in the rows.
  const unmatched = uncheckedNumbers(a.data.answer, dataText + " " + redacted);
  if (unmatched.length > 0) return { kind: "unchecked", sources: shown(sources), unmatched };
  return { kind: "answer", answer: show(a.data.answer), sources: shown(sources) };
}

const NUMBER = /(?<![\w.])-?\$?\d[\d,]*(?:\.\d+)?%?/g;

/** Amounts and larger numbers in the answer that don't appear anywhere in the data. Years and small counts are let through. */
export function uncheckedNumbers(answer: string, data: string): string[] {
  const known = new Set<number>();
  for (const m of data.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)) {
    const n = Number(m[0].replace(/,/g, ""));
    if (Number.isFinite(n)) { known.add(n); known.add(Math.abs(n)); }
  }
  const out: string[] = [];
  for (const m of answer.matchAll(NUMBER)) {
    const raw = m[0];
    const n = Number(raw.replace(/[$,%]/g, ""));
    if (!Number.isFinite(n)) continue;
    const isAmount = /\.\d/.test(raw) || raw.includes("$");
    const isYear = !isAmount && Number.isInteger(n) && n >= 1990 && n <= 2100;
    if (!isAmount && (isYear || Math.abs(n) < 100)) continue;
    if (!known.has(n) && !known.has(Math.abs(n))) out.push(raw);
  }
  return out;
}
