"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { aiAdapters } from "@/adapters/ai";
import { AI_FEATURE_KEYS, AssistanceError, checkAndSaveAiKey, loadAssistance, removeAiKey, saveAssistanceSettings } from "@/core/assistance";
import { amountToMinor } from "@/core/onboarding";
import { can } from "@/core/roles";
import { aiDeps } from "@/lib/assistance";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";

const page = (businessId: string) => `/b/${businessId}/settings/assistance`;
const done = (businessId: string, q: { saved?: string; error?: string }): never =>
  redirect(`${page(businessId)}?${new URLSearchParams(q as Record<string, string>)}`);

async function ownerOnly(businessId: string) {
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageAssistance")) done(businessId, { error: "Only the owner can change assistance." });
  return m;
}

export async function saveSettingsAction(businessId: string, form: FormData) {
  const m = await ownerOnly(businessId);
  const rawCap = String(form.get("cap") ?? "").trim().replace(/^\$/, "");
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(rawCap)) done(businessId, { error: "Enter the monthly cap in dollars, such as 10." });
  try {
    await ledger.tx(m.actor, async (db) => {
      const current = await loadAssistance(db, businessId);
      await saveAssistanceSettings(db, businessId, {
        features: Object.fromEntries(AI_FEATURE_KEYS.map((f) => [f, form.get(`feature.${f}`) === "on"])) as typeof current.settings.features,
        sendPhotos: form.get("sendPhotos") === "on",
        assistants: current.settings.assistants, // set with connected assistants, in a later update
        capMinor: amountToMinor(rawCap) ?? current.settings.capMinor,
      });
    });
  } catch (e) {
    if (e instanceof AssistanceError) done(businessId, { error: e.message });
    throw e;
  }
  revalidatePath(page(businessId));
  done(businessId, { saved: "Assistance settings saved." });
}

export async function saveKeyAction(businessId: string, adapterKey: string, form: FormData) {
  const m = await ownerOnly(businessId);
  const adapter = aiAdapters().find((a) => a.key === adapterKey);
  if (!adapter) done(businessId, { error: "Unknown provider." });
  try {
    await checkAndSaveAiKey(aiDeps(), m.actor, adapter!, String(form.get("apiKey") ?? ""));
  } catch (e) {
    if (e instanceof AssistanceError) done(businessId, { error: e.message });
    throw e;
  }
  revalidatePath(page(businessId));
  done(businessId, { saved: `${adapter!.label} key checked and saved.` });
}

export async function removeKeyAction(businessId: string, adapterKey: string) {
  const m = await ownerOnly(businessId);
  try {
    await ledger.tx(m.actor, (db) => removeAiKey(db, businessId, adapterKey));
  } catch (e) {
    if (e instanceof AssistanceError) done(businessId, { error: e.message });
    throw e;
  }
  revalidatePath(page(businessId));
  done(businessId, { saved: "Key removed." });
}
