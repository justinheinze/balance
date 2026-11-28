import "server-only";
import NextAuth from "next-auth";
import Resend from "next-auth/providers/resend";
import type { Adapter, AdapterUser, VerificationToken } from "next-auth/adapters";
import { pool } from "./db";
import { allowedToSignIn } from "./signup";

// Email magic links through Resend. Users and one-time tokens live in the
// `auth` schema; sessions are signed JWT cookies, so there is no session table.
// Env: AUTH_SECRET, AUTH_RESEND_KEY, AUTH_EMAIL_FROM, and SIGNUP /
// SIGNUP_ALLOWED_EMAILS for who may create an account.
//
// Local development without an email key: when AUTH_RESEND_KEY is unset and
// the app isn't a production build, the sign-in link is printed in the
// terminal running `pnpm dev` instead of being emailed.
const printLinkLocally = !process.env.AUTH_RESEND_KEY && process.env.NODE_ENV !== "production";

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
  async getUserByAccount() {
    return null; // email sign-in only
  },
  async updateUser(u) {
    const { rows } = await pool.query(
      `UPDATE auth.users SET name = coalesce($2, name), email_verified = coalesce($3, email_verified)
        WHERE id = $1 RETURNING *`,
      [u.id, u.name ?? null, u.emailVerified ?? null],
    );
    return toUser(rows[0]);
  },
  async linkAccount() {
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

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter,
  session: { strategy: "jwt", maxAge: 30 * 24 * 3600 },
  providers: [
    Resend({
      from: process.env.AUTH_EMAIL_FROM ?? "Balance <signin@example.com>",
      ...(printLinkLocally
        ? {
            apiKey: "local-dev-no-email",
            async sendVerificationRequest({ identifier, url }: { identifier: string; url: string }) {
              console.log(`\n[balance] Sign-in link for ${identifier} (no AUTH_RESEND_KEY, so it isn't emailed):\n${url}\n`);
            },
          }
        : {}),
    }),
  ],
  pages: { signIn: "/signin", verifyRequest: "/signin?sent=1" },
  callbacks: {
    // Who may get a link is the host's choice (SIGNUP, src/core/signup.ts).
    // Anyone refused sees the same "check your email" page as everyone else,
    // so the form never reveals which addresses have accounts.
    async signIn({ user }) {
      if (!user.email) return false;
      return (await allowedToSignIn(user.email)) ? true : "/signin?sent=1";
    },
    jwt({ token, user }) {
      if (user?.id) token.sub = user.id;
      return token;
    },
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      return session;
    },
  },
});
