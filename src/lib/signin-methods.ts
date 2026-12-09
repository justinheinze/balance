// Which ways to sign in this copy offers, from its settings. Each is
// optional: the host picks Google, emailed links through Resend, or both.
// Passkeys need no settings and are always offered once someone has added one.
//
// With neither Google nor a Resend key, emailed links are printed in the
// server's log instead: always under `pnpm dev`, and in a production build
// when SIGNIN_LINK_IN_LOGS is "on" (the Docker setup).

export interface SignInMethods {
  google: boolean;
  /** Email links are offered (sent through Resend, or printed in the log). */
  email: boolean;
  /** Email links go to the server log instead of being emailed. */
  emailInLogs: boolean;
}

const isOn = (v: string | undefined) => ["on", "true", "1", "yes"].includes((v ?? "").trim().toLowerCase());
const isSet = (v: string | undefined) => Boolean(v?.trim());

export function signInMethods(env: Record<string, string | undefined> = process.env): SignInMethods {
  const google = isSet(env.AUTH_GOOGLE_ID) && isSet(env.AUTH_GOOGLE_SECRET);
  const resend = isSet(env.AUTH_RESEND_KEY);
  const emailInLogs = !resend && !google && (env.NODE_ENV !== "production" || isOn(env.SIGNIN_LINK_IN_LOGS));
  return { google, email: resend || emailInLogs, emailInLogs };
}
