"use server";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { AuthError } from "next-auth";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { signIn } from "@/lib/auth";
import { signInOptions } from "@/lib/passkeys";
import { overLimit } from "@/lib/rate-limit";
import { safeNext } from "@/lib/signin-code";
import { signInMethods } from "@/lib/signin-methods";

const hash = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 32);
async function addressHash() {
  const h = await headers();
  return hash((h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim());
}

export async function googleSignIn(form: FormData) {
  if (!signInMethods().google) return;
  await signIn("google", { redirectTo: safeNext(form.get("next")) });
}

export type PasskeyStart = { options: PublicKeyCredentialRequestOptionsJSON } | { error: string };

export async function passkeyOptions(): Promise<PasskeyStart> {
  if (await overLimit(`signin:passkey:${await addressHash()}`, 3600, 60)) return { error: "Too many tries. Wait a while, then try again." };
  return { options: await signInOptions() };
}

/** Signs in with the browser's answer. Goes to `next` on success; returns an error otherwise. */
export async function passkeySignIn(response: string, next: string): Promise<{ error: string }> {
  try {
    await signIn("passkey", { response, redirectTo: safeNext(next) });
  } catch (e) {
    if (e instanceof AuthError) {
      return { error: "That passkey didn't work here. If you removed it in Settings, sign in another way and add it again." };
    }
    throw e; // the redirect after signing in
  }
  return { error: "Sign-in didn't work. Try again." };
}
