import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { headers } from "next/headers";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { pool } from "./db";
import { overLimit } from "./rate-limit";

// Passkeys: sign in with Face ID, Touch ID, Windows Hello or a phone. Free,
// with no outside service and nothing for the host to set up. Someone adds one
// after their first sign-in (Settings, Sign-in and passkeys); only its public
// key is stored (auth.passkeys).
//
// Each challenge is signed with AUTH_SECRET and says what it is for (signing
// in, or adding a passkey for one user) and when it expires, so nothing is
// kept between asking for one and using it. A challenge works once.

const CHALLENGE_SECONDS = 300;

function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s) throw new Error("AUTH_SECRET is not set");
  return s;
}

const mac = (payload: string) => createHmac("sha256", secret()).update(`passkey:${payload}`).digest("base64url");

/** A one-time challenge for `purpose`, readable only by this server. */
export function newChallenge(purpose: string): string {
  const nonce = randomBytes(18).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + CHALLENGE_SECONDS;
  return `${nonce}.${exp}.${mac(`${purpose}.${nonce}.${exp}`)}`;
}

/** Whether `challenge` was made here for `purpose`, hasn't expired and hasn't been used. Uses it up. */
export async function useChallenge(challenge: string, purpose: string, now = Date.now()): Promise<boolean> {
  if (!challengeIsValid(challenge, purpose, now)) return false;
  const nonce = challenge.split(".")[0];
  return !(await overLimit(`passkey:challenge:${nonce}`, 3600, 1));
}

export function challengeIsValid(challenge: string, purpose: string, now = Date.now()): boolean {
  const [nonce, exp, sig] = challenge.split(".");
  if (!nonce || !exp || !sig || !/^\d+$/.test(exp)) return false;
  if (Number(exp) * 1000 < now) return false;
  const want = Buffer.from(mac(`${purpose}.${nonce}.${exp}`));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The challenge as the browser returns it (base64url of our string's bytes), back to our string. */
const fromClient = (c: string) => Buffer.from(c, "base64url").toString("utf8");

/**
 * The site passkeys belong to: the address this request came in on. A
 * passkey only works on the site it was made for, so one made on
 * twopans.example.com isn't offered on a preview address.
 */
async function relyingParty(): Promise<{ rpID: string; origin: string }> {
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0]?.trim();
  if (host) {
    const proto = (h.get("x-forwarded-proto") ?? "").split(",")[0]?.trim() || (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
    const origin = `${proto}://${host}`;
    return { rpID: new URL(origin).hostname, origin };
  }
  const app = new URL(process.env.APP_URL || "http://localhost:3000");
  return { rpID: app.hostname, origin: app.origin };
}

export interface Passkey { id: string; name: string; createdAt: Date; lastUsedAt: Date | null; backedUp: boolean }

export async function listPasskeys(userId: string): Promise<Passkey[]> {
  const { rows } = await pool.query(
    "SELECT id, name, created_at, last_used_at, backed_up FROM auth.passkeys WHERE user_id = $1 ORDER BY created_at", [userId]);
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at, backedUp: r.backed_up }));
}

export async function registrationOptions(userId: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const { rpID } = await relyingParty();
  const user = (await pool.query("SELECT email, name FROM auth.users WHERE id = $1", [userId])).rows[0];
  if (!user) throw new Error("No such user");
  const existing = (await pool.query("SELECT id, transports FROM auth.passkeys WHERE user_id = $1", [userId])).rows;
  return generateRegistrationOptions({
    rpName: "two pans",
    rpID,
    userID: Buffer.from(userId.replace(/-/g, ""), "hex"),
    userName: user.email,
    userDisplayName: user.name || user.email,
    challenge: newChallenge(`register.${userId}`),
    timeout: CHALLENGE_SECONDS * 1000,
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
    // A discoverable passkey, so signing in needs no email address first.
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
  });
}

/** Checks a new passkey from the browser and keeps it. False if it doesn't check out. */
export async function savePasskey(userId: string, response: RegistrationResponseJSON, name: string): Promise<boolean> {
  const { rpID, origin } = await relyingParty();
  let result;
  try {
    result = await verifyRegistrationResponse({
      response, expectedOrigin: origin, expectedRPID: rpID,
      expectedChallenge: (c) => useChallenge(fromClient(c), `register.${userId}`),
    });
  } catch {
    return false;
  }
  if (!result.verified) return false;
  const { credential, credentialBackedUp } = result.registrationInfo;
  await pool.query(
    `INSERT INTO auth.passkeys (id, user_id, public_key, counter, transports, name, backed_up)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
    [credential.id, userId, Buffer.from(credential.publicKey), credential.counter, credential.transports ?? [],
      cleanName(name), credentialBackedUp],
  );
  return true;
}

export const cleanName = (name: string) => name.replace(/[\r\n\t]/g, " ").trim().slice(0, 60) || "Passkey";

export async function removePasskey(userId: string, id: string): Promise<void> {
  await pool.query("DELETE FROM auth.passkeys WHERE user_id = $1 AND id = $2", [userId, id]);
}

export async function signInOptions(): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const { rpID } = await relyingParty();
  return generateAuthenticationOptions({
    rpID, challenge: newChallenge("signin"), timeout: CHALLENGE_SECONDS * 1000, userVerification: "preferred",
  });
}

/** The user a passkey sign-in belongs to, or null if it doesn't check out. */
export async function verifyPasskeySignIn(raw: unknown): Promise<{ id: string; email: string; name: string | null } | null> {
  let response: AuthenticationResponseJSON;
  try {
    response = typeof raw === "string" ? JSON.parse(raw) : (raw as AuthenticationResponseJSON);
  } catch {
    return null;
  }
  if (!response || typeof response.id !== "string") return null;
  const { rows } = await pool.query(
    `SELECT p.id, p.public_key, p.counter, p.transports, u.id AS user_id, u.email, u.name
       FROM auth.passkeys p JOIN auth.users u ON u.id = p.user_id WHERE p.id = $1`, [response.id]);
  const pk = rows[0];
  if (!pk) return null;
  const { rpID, origin } = await relyingParty();
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response, expectedOrigin: origin, expectedRPID: rpID,
      expectedChallenge: (c) => useChallenge(fromClient(c), "signin"),
      credential: { id: pk.id, publicKey: new Uint8Array(pk.public_key), counter: Number(pk.counter), transports: pk.transports },
    });
  } catch {
    return null;
  }
  if (!result.verified) return null;
  await pool.query("UPDATE auth.passkeys SET counter = $2, last_used_at = now() WHERE id = $1",
    [pk.id, result.authenticationInfo.newCounter]);
  return { id: pk.user_id, email: pk.email, name: pk.name };
}
