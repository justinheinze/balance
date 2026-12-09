"use server";
import { revalidatePath } from "next/cache";
import type { PublicKeyCredentialCreationOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { registrationOptions, removePasskey, savePasskey } from "@/lib/passkeys";
import { overLimit } from "@/lib/rate-limit";
import { requireUserId } from "@/lib/session";

// Passkeys belong to the person, not the business: one added here works for
// every business they belong to on this site.

export async function newPasskeyOptions(): Promise<{ options: PublicKeyCredentialCreationOptionsJSON } | { error: string }> {
  const userId = await requireUserId();
  if (await overLimit(`passkey:add:${userId}`, 3600, 20)) return { error: "Too many tries. Wait a while, then try again." };
  return { options: await registrationOptions(userId) };
}

export async function addPasskey(businessId: string, response: string, name: string): Promise<{ error?: string }> {
  const userId = await requireUserId();
  let parsed: RegistrationResponseJSON;
  try {
    parsed = JSON.parse(response);
  } catch {
    return { error: "That passkey couldn't be added. Try again." };
  }
  if (!(await savePasskey(userId, parsed, name))) return { error: "That passkey couldn't be added. Try again." };
  revalidatePath(`/b/${businessId}/settings/signin`);
  return {};
}

export async function deletePasskey(businessId: string, id: string): Promise<void> {
  const userId = await requireUserId();
  await removePasskey(userId, id);
  revalidatePath(`/b/${businessId}/settings/signin`);
}
