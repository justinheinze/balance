// Mail arriving for a business's private receipts address. The mail service
// posts a signed notification; the adapter checks it and fetches the email.
// Nothing in the notification body is trusted beyond the id it names.
import { NextResponse, type NextRequest } from "next/server";
import { InboundSignatureError } from "@/adapters/inbound-email";
import { inbound, keepArrived } from "@/lib/emailed-receipts";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  if (!inbound) return new NextResponse(null, { status: 404 });
  const rawBody = await req.text();
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  try {
    const email = await inbound.receive(headers, rawBody);
    const kept = email ? await keepArrived(email, inbound.domain) : 0;
    return NextResponse.json({ ok: true, kept });
  } catch (e) {
    if (e instanceof InboundSignatureError || e instanceof SyntaxError) return new NextResponse(null, { status: 401 });
    // Anything else (the service or the file store was down): a 500 makes the service try again later.
    return new NextResponse(null, { status: 500 });
  }
}
