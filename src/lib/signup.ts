import "server-only";
import { allowList, maySignIn, signupMode, type SignupMode } from "@/core/signup";
import { pool } from "./db";

export function currentSignupMode(): SignupMode {
  return signupMode(process.env.SIGNUP);
}

/** Whether this address may get a sign-in link on this copy (see src/core/signup.ts). */
export async function allowedToSignIn(email: string): Promise<boolean> {
  const mode = currentSignupMode();
  if (mode === "open") return true;
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = lower($1)) AS known,
            NOT EXISTS (SELECT 1 FROM auth.users) AS first_account`,
    [email],
  );
  return maySignIn(email, {
    mode, allowed: allowList(process.env.SIGNUP_ALLOWED_EMAILS), known: rows[0].known, firstAccount: rows[0].first_account,
  });
}
