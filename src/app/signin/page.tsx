import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { BrandMark } from "@/components/ui";
import { signIn } from "@/lib/auth";
import { overLimit } from "@/lib/rate-limit";
import { currentSignupMode } from "@/lib/signup";

// Only paths on this site, so a sign-in link can't send someone elsewhere.
const safeNext = (n: unknown) => (typeof n === "string" && /^\/(?![/\\])/.test(n) ? n : "/");
const hash = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 32);

export default async function SignIn({ searchParams }: { searchParams: Promise<{ sent?: string; next?: string; slow?: string; new?: string }> }) {
  const { sent, next, slow, new: isNew } = await searchParams;
  const open = currentSignupMode() === "open";
  return (
    <main className="signin">
      <div className="brand standalone"><BrandMark />Balance</div>
      <h1>{open && isNew ? "Create your account" : open ? "Sign in or create an account" : "Sign in"}</h1>
      <p className="hint">Bookkeeping for the front desk and the back office.</p>
      {sent ? (
        <p className="notice ok" role="status">
          {open
            ? "Check your email for a sign-in link. It works once and expires in 24 hours."
            : "If this address can use Balance here, a sign-in link is on its way. It works once and expires in 24 hours."}
        </p>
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
            await signIn("resend", { email, redirectTo: safeNext(form.get("next")) });
          }}
        >
          {slow && <p className="error" role="alert">Too many sign-in links asked for. Wait a while, then try again.</p>}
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
