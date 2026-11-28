import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { normalizeSigninCode, SIGNIN_CODE_LENGTH } from "@/lib/auth";
import { addressKey, overLimit } from "@/lib/rate-limit";
import { readPending } from "@/lib/signin-code";

const hash = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 32);

// The sign-in page's "type the code from the email" form posts here. The code
// is the emailed link's own token, so it goes through the same check the link
// does; a wrong one comes back to /signin?error=Verification.
export async function POST(req: NextRequest) {
  const to = (path: string) => NextResponse.redirect(new URL(path, req.url), 303);
  const pending = await readPending();
  if (!pending) return to("/signin");
  const code = normalizeSigninCode(String((await req.formData()).get("code") ?? ""));
  if (code.length !== SIGNIN_CODE_LENGTH) return to("/signin?sent=1&code=short");
  if ((await overLimit(`signin:code:${hash(pending.email)}`, 3600, 10)) || (await overLimit(addressKey(req, "signin:code"), 3600, 30))) {
    return to("/signin?sent=1&slow=1");
  }
  return to(`/api/auth/callback/resend?${new URLSearchParams({ callbackUrl: pending.next, token: code, email: pending.email })}`);
}
