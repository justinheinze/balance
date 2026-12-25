import "server-only";
import { randomBytes } from "node:crypto";
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import Resend from "next-auth/providers/resend";
import type { Provider } from "next-auth/providers";
import type { Adapter, AdapterUser, VerificationToken } from "next-auth/adapters";
import { pool } from "./db";
import { verifyPasskeySignIn } from "./passkeys";
import { allowedToSignIn } from "./signup";
import { signInMethods } from "./signin-methods";

// Three ways to sign in, each optional, chosen by whoever hosts this copy:
//
//   Google      on when AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET are set (free,
//               from Google Cloud Console; see docs/setup).
//   Email link  on when AUTH_RESEND_KEY is set: a link and a short code,
//               emailed through Resend.
//   Passkey     always on: someone adds one after their first sign-in, then
//               uses Face ID, Touch ID or Windows Hello (src/lib/passkeys.ts).
//
// With neither Google nor an email key, the email link is printed in the
// server's log instead of being emailed: always under `pnpm dev`, and in a
// production build only when SIGNIN_LINK_IN_LOGS is "on" (the Docker setup,
// where you read it with `docker compose logs app`). Anyone who can read the
// log can sign in. See src/lib/signin-methods.ts.
//
// Whichever way someone signs in, who may get in is decided by their email
// address (SIGNUP / SIGNUP_ALLOWED_EMAILS, src/core/signup.ts). Users, linked
// Google accounts, passkeys and one-time tokens live in the `auth` schema;
// sessions are signed JWT cookies, so there is no session table.
const methods = signInMethods();
const printLinkLocally = methods.emailInLogs;

// Every sign-in email carries a link and the same token as a short code. An
// app installed on an iPhone or Mac keeps its own sign-in, apart from Safari,
// so a link tapped in Mail signs in Safari, not the app: there, the person
// types the code instead (src/app/signin). 8 characters from 32 (no I, O, 0
// or 1) is 40 bits; guesses are limited per address and per network.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const SIGNIN_CODE_LENGTH = 8;
const newCode = () => [...randomBytes(SIGNIN_CODE_LENGTH)].map((b) => CODE_ALPHABET[b % 32]).join("");
/** What was typed, as the stored code: capitals, without spaces or dashes. */
export const normalizeSigninCode = (typed: string) => typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
const showCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function signinEmail(url: string, code: string) {
  const text = `Sign in to two pans:\n${url}\n\nUsing the two pans app on your phone or computer? Type this code there instead:\n${showCode(code)}\n\nThe link and code work once and expire in 24 hours. If you didn't ask to sign in, you can ignore this email.\n`;
  const html = `<div style="font-family:-apple-system,'Segoe UI',sans-serif;color:#1b2a38;max-width:480px;margin:0 auto;padding:24px">
<p style="font-size:20px;margin:0 0 24px">two pans</p>
<p style="margin:0 0 24px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#2b5f8e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:999px">Sign in to two pans</a></p>
<p style="margin:0 0 8px;color:#56697c">Using the two pans app on your phone or computer? Type this code there instead:</p>
<p style="font-size:28px;letter-spacing:0.12em;margin:0 0 24px;font-family:ui-monospace,Menlo,monospace">${showCode(code)}</p>
<p style="color:#56697c;font-size:14px;margin:0">The link and code work once and expire in 24 hours. If you didn't ask to sign in, you can ignore this email.</p>
</div>`;
  return { text, html };
}

const toUser = (r: { id: string; email: string; name: string | null; email_verified: Date | null }): AdapterUser => ({
  id: r.id, email: r.email, name: r.name, emailVerified: r.email_verified,
});

const adapter: Adapter = {
  async createUser(u) {
    const { rows } = await pool.query(
      "INSERT INTO auth.users (email, name, email_verified) VALUES ($1, $2, $3) RETURNING *",
      [u.email, u.name ?? null, u.emailVerified ?? null],
    );
    return toUser(rows[0]);
  },
  async getUser(id) {
    const { rows } = await pool.query("SELECT * FROM auth.users WHERE id = $1", [id]);
    return rows[0] ? toUser(rows[0]) : null;
  },
  async getUserByEmail(email) {
    const { rows } = await pool.query("SELECT * FROM auth.users WHERE email = $1", [email]);
    return rows[0] ? toUser(rows[0]) : null;
  },
  async getUserByAccount({ provider, providerAccountId }) {
    const { rows } = await pool.query(
      `SELECT u.* FROM auth.accounts a JOIN auth.users u ON u.id = a.user_id
        WHERE a.provider = $1 AND a.provider_account_id = $2`,
      [provider, providerAccountId],
    );
    return rows[0] ? toUser(rows[0]) : null;
  },
  async updateUser(u) {
    const { rows } = await pool.query(
      `UPDATE auth.users SET name = coalesce($2, name), email_verified = coalesce($3, email_verified)
        WHERE id = $1 RETURNING *`,
      [u.id, u.name ?? null, u.emailVerified ?? null],
    );
    return toUser(rows[0]);
  },
  // Only which Google account it is. Google's tokens aren't kept: two pans
  // never calls Google on anyone's behalf.
  async linkAccount(a) {
    await pool.query(
      "INSERT INTO auth.accounts (provider, provider_account_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [a.provider, a.providerAccountId, a.userId],
    );
    return undefined;
  },
  async createVerificationToken(t: VerificationToken) {
    await pool.query("INSERT INTO auth.verification_tokens (identifier, token, expires) VALUES ($1, $2, $3)", [
      t.identifier, t.token, t.expires,
    ]);
    return t;
  },
  async useVerificationToken({ identifier, token }) {
    const { rows } = await pool.query(
      "DELETE FROM auth.verification_tokens WHERE identifier = $1 AND token = $2 RETURNING *",
      [identifier, token],
    );
    return rows[0] ?? null;
  },
};

// The current number for each person, remembered on this server for a
// minute so reading a sign-in doesn't ask the database every time. A server
// that hasn't heard about a change yet catches up within that minute; the
// one that made the change knows at once (forgetSessionVersion).
const VERSION_FRESH_MS = 60_000;
const versions = ((globalThis as unknown as { twopansSessionVersions?: Map<string, { at: number; v: number }> }).twopansSessionVersions ??= new Map());

async function sessionVersion(userId: string, fresh = false): Promise<number> {
  const hit = versions.get(userId);
  const now = Date.now();
  if (hit && !fresh && now - hit.at < VERSION_FRESH_MS) return hit.v;
  try {
    const row = (await pool.query("SELECT session_version, deleted_at FROM auth.users WHERE id = $1", [userId])).rows[0];
    // No such person, or an account that was deleted: no sign-in is good for it.
    const v = !row || row.deleted_at ? -1 : (row.session_version as number);
    versions.set(userId, { at: now, v });
    if (versions.size > 20_000) for (const [k, x] of versions) if (now - x.at > VERSION_FRESH_MS) versions.delete(k);
    return v;
  } catch (e) {
    // The database couldn't be asked. Nothing else works without it either, so
    // the last known answer stands rather than signing everyone out over a blip.
    if (hit) return hit.v;
    throw e;
  }
}

/** Ends every sign-in this person has, on every device. They sign in again to carry on. */
export async function endAllSessions(userId: string): Promise<void> {
  await pool.query("UPDATE auth.users SET session_version = session_version + 1 WHERE id = $1", [userId]);
  versions.delete(userId);
}

/** The person's number changed some other way (their account was deleted). */
export function forgetSessionVersion(userId: string) {
  versions.delete(userId);
}

function providers(): Provider[] {
  const list: Provider[] = [];
  if (methods.google) {
    // Google only hands over addresses it has checked, so an existing account
    // with the same address is the same person: link it rather than refuse.
    list.push(Google({ allowDangerousEmailAccountLinking: true }));
  }
  if (methods.email) {
    list.push(
      Resend({
        from: process.env.AUTH_EMAIL_FROM || "two pans <onboarding@resend.dev>",
        generateVerificationToken: newCode,
        ...(printLinkLocally
          ? {
              apiKey: "local-dev-no-email",
              async sendVerificationRequest({ identifier, url, token }: { identifier: string; url: string; token: string }) {
                console.log(`\n[twopans] Sign-in link for ${identifier} (no AUTH_RESEND_KEY, so it isn't emailed). Open it in your browser:\n${url}\nor type this code in the installed app: ${showCode(token)}\n`);
              },
            }
          : {
              async sendVerificationRequest({ identifier, url, token, provider }: { identifier: string; url: string; token: string; provider: { apiKey?: string; from?: string } }) {
                const res = await fetch("https://api.resend.com/emails", {
                  method: "POST",
                  headers: { Authorization: `Bearer ${provider.apiKey}`, "Content-Type": "application/json" },
                  body: JSON.stringify({ from: provider.from, to: identifier, subject: "Sign in to two pans", ...signinEmail(url, token) }),
                });
                if (!res.ok) throw new Error("Resend error: " + JSON.stringify(await res.json().catch(() => res.status)));
              },
            }),
      }),
    );
  }
  list.push(
    Credentials({
      id: "passkey",
      name: "Passkey",
      credentials: { response: {} },
      authorize: (c) => verifyPasskeySignIn(c?.response),
    }),
  );
  return list;
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter,
  session: { strategy: "jwt", maxAge: 30 * 24 * 3600 },
  providers: providers(),
  // A used, expired or mistyped link or code lands back on the sign-in page with ?error=Verification.
  pages: { signIn: "/signin", verifyRequest: "/signin?sent=1", error: "/signin" },
  events: {
    // "Has signed in" on Settings, Members, whichever way it was.
    async signIn({ user }) {
      if (user.id) await pool.query("UPDATE auth.users SET email_verified = now() WHERE id = $1 AND email_verified IS NULL", [user.id]);
    },
  },
  callbacks: {
    // Who may get a link is the host's choice (SIGNUP, src/core/signup.ts).
    // Anyone refused sees the same "check your email" page as everyone else,
    // so the form never reveals which addresses have accounts.
    //
    // Google has already shown who someone is, so a refused Google account is
    // told plainly that it isn't invited here.
    async signIn({ user, account, profile }) {
      if (!user.email) return false;
      if (account?.provider === "google") {
        if (profile?.email_verified !== true) return "/signin?error=GoogleUnverified";
        return (await allowedToSignIn(user.email)) ? true : "/signin?error=NotInvited";
      }
      return (await allowedToSignIn(user.email)) ? true : "/signin?sent=1";
    },
    // Every sign-in carries the number it was made under (auth.users.session_version).
    // "Sign out everywhere" and deleting an account raise the number, and a
    // sign-in made under an older one is over the next time it is read.
    async jwt({ token, user }) {
      if (user?.id) {
        token.sub = user.id;
        token.sv = await sessionVersion(user.id, true);
        return token;
      }
      if (token.sub && ((token.sv as number | undefined) ?? 0) !== (await sessionVersion(token.sub))) return null;
      return token;
    },
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      return session;
    },
  },
});
