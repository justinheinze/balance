import { BrandMark } from "@/components/ui";
import { signIn } from "@/lib/auth";

// Only paths on this site, so a sign-in link can't send someone elsewhere.
const safeNext = (n: unknown) => (typeof n === "string" && /^\/(?![/\\])/.test(n) ? n : "/");

export default async function SignIn({ searchParams }: { searchParams: Promise<{ sent?: string; next?: string }> }) {
  const { sent, next } = await searchParams;
  return (
    <main className="signin">
      <div className="brand standalone"><BrandMark />Balance</div>
      <h1>Sign in</h1>
      <p className="hint">Bookkeeping for the front desk and the back office.</p>
      {sent ? (
        <p className="notice ok">Check your email for a sign-in link. It works once and expires in 24 hours.</p>
      ) : (
        <form
          className="card"
          action={async (form) => {
            "use server";
            await signIn("resend", { email: String(form.get("email")), redirectTo: safeNext(form.get("next")) });
          }}
        >
          <input type="hidden" name="next" value={safeNext(next)} />
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
          <p className="hint">We'll email you a link. No password needed.</p>
          <button className="primary" type="submit">Email me a sign-in link</button>
        </form>
      )}
    </main>
  );
}
