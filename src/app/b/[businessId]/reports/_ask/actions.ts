"use server";
import { AI_ERROR_MESSAGES, AiError } from "@/core/assist";
import { askBooks, type AskResult } from "@/core/ask";
import { AssistanceError } from "@/core/assistance";
import { can } from "@/core/roles";
import { askDeps } from "@/lib/ask";
import { requireMembership, whyNot } from "@/lib/session";

export interface AskState {
  question?: string;
  error?: string;
  result?: AskResult;
}

export async function ask(businessId: string, _prev: AskState, form: FormData): Promise<AskState> {
  const m = await requireMembership(businessId);
  const question = String(form.get("question") ?? "").trim().slice(0, 500);
  if (!can(m.role, "viewReports")) return { question, error: whyNot(m, "Your role can't see reports.") };
  try {
    return { question, result: await askBooks(askDeps(m.actor, m.role), m.actor, question) };
  } catch (e) {
    if (e instanceof AssistanceError) return { question, error: e.message };
    if (e instanceof AiError) return { question, error: AI_ERROR_MESSAGES[e.code] };
    throw e;
  }
}
