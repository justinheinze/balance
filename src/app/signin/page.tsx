import { createHash } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { SignedOut } from "@/components/offline/SignedOut";
import { BrandMark } from "@/components/ui";
import { signIn } from "@/lib/auth";
import { PENDING_COOKIE, readPending, safeNext } from "@/lib/signin-code";
import { overLimit } from "@/lib/rate-limit";
import { currentSignupMode } from "@/lib/signup";

const hash = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 32);

export default async function SignIn({ searchParams }: { searchParams: Promise<{ sent?: string; next?: string; slow?: string; new?: string; error?: string; code?: string }> }) {
  const { sent, next, slow, new: isNew, error, code } = await searchParams;
  const open = currentSignupMode() === "open";
  // A mistyped code comes back as ?error=Verification: keep the code box, since the code may still work.
  const showCode = Boolean(sent) || (error === "Verification" && (await readPending()) !== null);
  return (
    <main className="signin">
      <div className="brand standalone"><BrandMark />balance</div>
      <h1>{open && isNew ? "Create your account" : open ? "Sign in or create an account" : "Sign in"}</h1>
      <p className="hint">Bookkeeping for the front desk and the back office.</p>
      <SignedOut />
      {showCode ? (
        <>
          {sent && (
            <p className="notice ok" role="status">
              {open
                ? "Check your email for a sign-in link. It works once and expires in 24 hours."
                : "If this address can use balance here, a sign-in link is on its way. It works once and expires in 24 hours."}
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
            <p className="hint">Use this in the balance app on your phone or computer, where tapping the link opens your browser instead.</p>
            <button className="primary" type="submit">Sign in</button>
          </form>
          <p className="hint"><a href="/signin">Ask for a new link, or use a different email</a></p>
        </>
      ) : (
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
          {slow && <p className="error" role="alert">Too many sign-in links asked for. Wait a while, then try again.</p>}
          {error && (
            <p className="error" role="alert">
              {error === "Verification" ? "That link or code didn't work. It may have been used already or expired. Ask for a new one below." : "Sign-in didn't work. Try again."}
            </p>
          )}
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
      )}
    </main>
  );
}
