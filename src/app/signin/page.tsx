import { createHash } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { SignedOut } from "@/components/offline/SignedOut";
import { LegalLine } from "@/components/Legal";
import { BrandMark } from "@/components/ui";
import { legalConfig } from "@/core/legal";
import { signIn } from "@/lib/auth";
import { PENDING_COOKIE, readPending, safeNext } from "@/lib/signin-code";
import { overLimit } from "@/lib/rate-limit";
import { currentSignupMode } from "@/lib/signup";
import { signInMethods } from "@/lib/signin-methods";
import { googleSignIn } from "./actions";
import { PasskeyButton } from "./PasskeyButton";

const hash = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 32);

export default async function SignIn({ searchParams }: { searchParams: Promise<{ sent?: string; next?: string; slow?: string; new?: string; error?: string; code?: string }> }) {
  const { sent, next, slow, new: isNew, error, code } = await searchParams;
  const open = currentSignupMode() === "open";
  const methods = signInMethods();
  const errorText = error && signinError(error);
  // A mistyped code comes back as ?error=Verification: keep the code box, since the code may still work.
  const showCode = Boolean(sent) || (error === "Verification" && (await readPending()) !== null);
  return (
    <main className="signin">
      <div className="brand standalone"><BrandMark />two pans</div>
      <h1>{open && isNew ? "Create your account" : open ? "Sign in or create an account" : "Sign in"}</h1>
      <p className="hint">Bookkeeping for the front desk and the back office.</p>
      <SignedOut />
      {showCode ? (
        <>
          {sent && (
            <p className="notice ok" role="status">
              {open
                ? "Check your email for a sign-in link. It works once and expires in 24 hours."
                : "If this address can use two pans here, a sign-in link is on its way. It works once and expires in 24 hours."}
            </p>
          )}
          {/* A plain form post, so the sign-in check opens as a full page load. */}
          <form className="card" action="/signin/code" method="post">
            {error === "Verification" && <p className="error" role="alert">That code didn&apos;t work. Check it and try again, or ask for a new link.</p>}
            {slow && <p className="error" role="alert">Too many tries. Wait a while, then ask for a new link.</p>}
            {code === "short" && <p className="error" role="alert">The code is 8 letters and numbers, like ABCD-2345.</p>}
            <label htmlFor="code">{sent ? "Or type the code from the email" : "Code from the email"}</label>
            <input id="code" name="code" autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
              inputMode="text" maxLength={12} placeholder="ABCD-2345" required />
            <p className="hint">Use this in the two pans app on your phone or computer, where tapping the link opens your browser instead.</p>
            <button className="primary" type="submit">Sign in</button>
          </form>
          <p className="hint"><a href="/signin">Ask for a new link, or use a different email</a></p>
        </>
      ) : (
        <>
          {slow && <p className="error" role="alert">Too many sign-in links asked for. Wait a while, then try again.</p>}
          {errorText && <p className="error" role="alert">{errorText}</p>}
          <div className="methods">
            {methods.google && (
              <form action={googleSignIn}>
                <input type="hidden" name="next" value={safeNext(next)} />
                <button type="submit" className="signin-method"><GoogleIcon />Continue with Google</button>
              </form>
            )}
            <PasskeyButton next={safeNext(next)} />
          </div>
          {methods.email ? (
            <>
              <p className="or">or</p>
              <form
                className="card"
                action={async (form) => {
                  "use server";
                  const email = String(form.get("email") ?? "").trim().toLowerCase();
                  // Each link is an email the host pays for, so a few an hour per address and per network.
                  const h = await headers();
                  const ip = (h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim();
                  if ((await overLimit(`signin:email:${hash(email)}`, 3600, 5)) || (await overLimit(`signin:addr:${hash(ip)}`, 3600, 30))) {
                    redirect("/signin?slow=1");
                  }
                  const next = safeNext(form.get("next"));
                  (await cookies()).set(PENDING_COOKIE, JSON.stringify({ email, next }), {
                    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 24 * 3600, path: "/signin",
                  });
                  await signIn("resend", { email, redirectTo: next });
                }}
              >
                <input type="hidden" name="next" value={safeNext(next)} />
                <label htmlFor="email">Email</label>
                <input id="email" name="email" type="email" autoComplete="email" required />
                <p className="hint">
                  {open
                    ? "We'll email you a link. No password needed. New here? The same link creates your account, then you'll set up your business."
                    : "We'll email you a link. No password needed. New accounts here are by invitation: ask the business owner to add you under Settings, Members."}
                </p>
                <button className="primary" type="submit">Email me a sign-in link</button>
              </form>
            </>
          ) : methods.google ? (
            <p className="hint">
              {open
                ? "New here? Continue with Google to create your account, then you'll set up your business."
                : "New accounts here are by invitation: ask the business owner to add your Google address under Settings, Members."}
              {" "}Once you're in, add a passkey under Settings to sign in with Face ID or Touch ID.
            </p>
          ) : (
            <section className="card">
              <p>Signing in isn&apos;t set up on this copy of two pans yet.</p>
              <p className="hint">
                Whoever runs it adds Google sign-in (<code>AUTH_GOOGLE_ID</code> and <code>AUTH_GOOGLE_SECRET</code>), emailed links
                through Resend (<code>AUTH_RESEND_KEY</code>), or both. The setup guides in the project&apos;s <code>docs/setup</code> folder show how.
              </p>
            </section>
          )}
        </>
      )}
      <LegalLine legal={legalConfig()} />
    </main>
  );
}

function signinError(code: string): string {
  switch (code) {
    case "Verification":
      return "That link or code didn't work. It may have been used already or expired. Ask for a new one below.";
    case "NotInvited":
      return "That Google account doesn't have access here. New accounts are by invitation: ask the business owner to add your address under Settings, Members.";
    case "GoogleUnverified":
      return "Google hasn't confirmed that account's email address yet. Confirm it with Google, then try again.";
    case "OAuthAccountNotLinked":
      return "That Google account is linked to someone else here. Sign in another way.";
    case "AccessDenied":
      return "Sign-in was cancelled or refused. Try again.";
    default:
      return "Sign-in didn't work. Try again.";
  }
}

function GoogleIcon() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
