import { NextResponse, type NextRequest } from "next/server";
import { handlers } from "@/lib/auth";
import { addressKey, overLimit } from "@/lib/rate-limit";

export const { POST } = handlers;

// Opening a sign-in link or typing its code ends here. The code is short
// enough to type, so guesses from one network are limited.
export async function GET(req: NextRequest) {
  if (req.nextUrl.pathname.endsWith("/callback/resend") && (await overLimit(addressKey(req, "signin:verify"), 3600, 30))) {
    return NextResponse.redirect(new URL("/signin?sent=1&slow=1", req.url));
  }
  return handlers.GET(req);
}
