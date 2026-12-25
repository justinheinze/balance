import { redirect } from "next/navigation";
import { ASSISTANT_ROLES, canWrite, checkAuthorizeRequest, GrantError, WRITE_ROLES } from "@/core/grants";
import { ROLE_LABELS } from "@/core/roles";
import { auth } from "@/lib/auth";
import { pool } from "@/lib/db";
import { myBusinesses } from "@/lib/session";
import { BrandMark } from "@/components/ui";
import { answerAction } from "./actions";

// The consent screen an assistant sends the person to. They pick which
// business it may read, as themselves, and say yes or no.
export default async function Authorize({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const q = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const query = new URLSearchParams(q as Record<string, string>).toString();

  const session = await auth();
  if (!session?.user?.id) redirect(`/signin?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`);

  let check;
  try {
    check = await checkAuthorizeRequest(pool, q);
  } catch (e) {
    if (e instanceof GrantError) return <Shell><p className="error" role="alert">{e.message}</p></Shell>;
    throw e;
  }
  if ("redirect" in check) redirect(check.redirect);
  const req = check.ok;
  const businesses = (await myBusinesses(session.user.id)).filter((b) => ASSISTANT_ROLES.includes(b.role));
  const host = new URL(req.redirectUri).host || new URL(req.redirectUri).protocol;

  return (
    <Shell>
      <h1>Connect {req.client.name}?</h1>
      <p className="hint">
        It will be able to read your books in two pans as you, and see what your role can see. Client names are never shared
        with it. You can remove it any time in Settings, AI, Connected assistants.
      </p>
      {businesses.length === 0 ? (
        <p className="notice">Connecting an assistant needs an owner, bookkeeper or accountant role in a business. Ask the owner to change your role.</p>
      ) : (
        <form className="card" action={answerAction}>
          <input type="hidden" name="q" value={query} />
          <fieldset>
            <legend>Which business?</legend>
            <div className="options">
              {businesses.map((b, i) => (
                <label className="choice" key={b.businessId}>
                  <input type="radio" name="businessId" value={b.businessId} defaultChecked={i === 0} required /> {b.name}
                  <span className="hint block">As {ROLE_LABELS[b.role]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {canWrite(req.scope) && businesses.some((b) => WRITE_ROLES.includes(b.role)) && (
            <label className="choice confirm">
              <input type="checkbox" name="write" /> Also let it record payments and expenses and sort bank lines
              <span className="hint block">Only as an owner or bookkeeper. Everything it records is listed in Settings, AI, Connected assistants, where you can undo it.</span>
            </label>
          )}
          <p className="hint">After you allow it, you&apos;ll go back to {host}.</p>
          <button className="primary" type="submit" name="answer" value="allow">Allow</button>
          <button type="submit" name="answer" value="deny" formNoValidate>Don&apos;t allow</button>
        </form>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="signin consent">
      <div className="brand standalone"><BrandMark />two pans</div>
      {children}
    </main>
  );
}
