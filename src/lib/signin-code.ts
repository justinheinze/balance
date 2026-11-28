import "server-only";
import { cookies } from "next/headers";

// Who asked for the latest sign-in link on this device, and where to go
// after, so the code from the email can be typed on the sign-in page. An app
// installed on an iPhone or Mac doesn't share Safari's sign-in, so tapping the
// emailed link there signs in Safari, not the app.
export const PENDING_COOKIE = "balance-signin-pending";

// Only paths on this site, so a sign-in link can't send someone elsewhere.
export const safeNext = (n: unknown) => (typeof n === "string" && /^\/(?![/\\])/.test(n) ? n : "/");

export async function readPending(): Promise<{ email: string; next: string } | null> {
  try {
    const p = JSON.parse((await cookies()).get(PENDING_COOKIE)?.value ?? "null");
    return typeof p?.email === "string" ? { email: p.email, next: safeNext(p.next) } : null;
  } catch {
    return null;
  }
}
