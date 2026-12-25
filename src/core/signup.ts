// Who may create an account on this copy of two pans. Each copy is run by
// whoever hosts it, so the host decides with two settings:
//
//   SIGNUP=open     anyone can create an account and set up a business.
//   SIGNUP=invite   (the default) only people who already have an account,
//                   people an owner added as members, and the addresses in
//                   SIGNUP_ALLOWED_EMAILS. The very first account on a new
//                   copy is always allowed, so the host can get in.
//
// SIGNUP_ALLOWED_EMAILS is a comma-separated list of addresses and whole
// domains, e.g. "owner@example.com, @mysalon.com".

export type SignupMode = "open" | "invite";

export function signupMode(value: string | undefined): SignupMode {
  return (value ?? "").trim().toLowerCase() === "open" ? "open" : "invite";
}

export function allowList(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[^@\s]*@[^@\s]+\.[^@\s]+$/.test(s));
}

export function onAllowList(email: string, list: string[]): boolean {
  const e = email.trim().toLowerCase();
  const domain = e.slice(e.lastIndexOf("@"));
  return list.some((entry) => (entry.startsWith("@") ? entry === domain : entry === e));
}

export interface SignupFacts {
  mode: SignupMode;
  allowed: string[];
  /** An account (or a member invite, which creates one) exists for this address. */
  known: boolean;
  /** No accounts exist yet on this copy. */
  firstAccount: boolean;
}

/** Whether a sign-in link may be sent to this address. */
export function maySignIn(email: string, f: SignupFacts): boolean {
  return f.mode === "open" || f.known || f.firstAccount || onAllowList(email, f.allowed);
}
