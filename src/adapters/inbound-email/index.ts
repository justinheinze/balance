// Receiving email, for receipts sent to a business's private address.
//
// One service so far, picked by environment:
//   RECEIPTS_EMAIL_DOMAIN     the domain that receives (yours with an MX
//                             record, or the one Resend gives you)
//   RECEIPTS_WEBHOOK_SECRET   the signing secret of the Resend webhook that
//                             posts "email.received" to /api/inbound/email
//   AUTH_RESEND_KEY           the same key sign-in email uses; it must be
//                             allowed to read received email (full access)
// With any of them missing there is no inbound mail, and the screens say so.
//
// A notification carries no content, only the id of the email. The content
// and attachments are fetched from the service with the key, so a forged
// notification can at worst make us look up an id that isn't there.

import { createHmac, timingSafeEqual } from "node:crypto";

export interface InboundAttachment {
  filename: string;
  contentType: string;
  size: number;
  inline?: boolean;
  /** The file's bytes. Links from the service are short-lived, so call this soon. */
  download(): Promise<Uint8Array>;
}

export interface InboundEmail {
  to: string[];
  from: string;
  subject: string;
  text: string | null;
  html: string | null;
  attachments: InboundAttachment[];
}

export class InboundSignatureError extends Error {}

export interface InboundEmailService {
  readonly kind: "resend";
  /** The domain addresses are made at. */
  readonly domain: string;
  /** Checks the notification is genuine and fetches the email it names. Null for notifications about anything else. */
  receive(headers: Record<string, string>, rawBody: string): Promise<InboundEmail | null>;
}

const TOLERANCE_SECONDS = 5 * 60;

/** Svix-style signature check: HMAC-SHA256 over "id.timestamp.body" with the base64 secret after "whsec_". */
export function verifySignature(secret: string, headers: Record<string, string>, rawBody: string, nowSeconds = Date.now() / 1000): void {
  const id = headers["svix-id"], ts = headers["svix-timestamp"], sigs = headers["svix-signature"];
  if (!id || !ts || !sigs) throw new InboundSignatureError("Missing signature headers");
  if (!/^\d+$/.test(ts) || Math.abs(nowSeconds - Number(ts)) > TOLERANCE_SECONDS) throw new InboundSignatureError("Stale notification");
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest();
  const ok = sigs.split(" ").some((s) => {
    const [version, value] = s.split(",");
    if (version !== "v1" || !value) return false;
    const got = Buffer.from(value, "base64");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  if (!ok) throw new InboundSignatureError("Bad signature");
}

export function resendInbound(cfg: { domain: string; secret: string; apiKey: string; fetch?: typeof fetch }): InboundEmailService {
  const f = cfg.fetch ?? fetch;
  const api = async (path: string) => {
    const res = await f(`https://api.resend.com${path}`, { headers: { Authorization: `Bearer ${cfg.apiKey}` } });
    if (!res.ok) throw new Error(`The mail service answered ${res.status}`);
    return res.json();
  };
  return {
    kind: "resend",
    domain: cfg.domain,
    async receive(headers, rawBody) {
      verifySignature(cfg.secret, headers, rawBody);
      const event = JSON.parse(rawBody) as { type?: string; data?: { email_id?: string } };
      const id = event.data?.email_id;
      if (event.type !== "email.received" || !id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
      const email = await api(`/emails/receiving/${id}`);
      const list = await api(`/emails/receiving/${id}/attachments?limit=100`);
      const attachments: InboundAttachment[] = ((list.data ?? []) as Record<string, unknown>[]).map((a) => ({
        filename: String(a.filename ?? ""),
        contentType: String(a.content_type ?? ""),
        size: Number(a.size ?? 0),
        inline: a.content_disposition === "inline",
        async download() {
          const url = String(a.download_url ?? "");
          if (!url.startsWith("https://")) throw new Error("No download link");
          const res = await f(url);
          if (!res.ok) throw new Error(`The attachment answered ${res.status}`);
          return new Uint8Array(await res.arrayBuffer());
        },
      }));
      // received_for is who the mail was really delivered to, which is what matters when a receipt was forwarded or bcc'd.
      const to = [...((email.received_for ?? []) as string[]), ...((email.to ?? []) as string[])];
      return { to, from: String(email.headers?.from ?? email.from ?? ""), subject: String(email.subject ?? ""), text: email.text ?? null, html: email.html ?? null, attachments };
    },
  };
}

export function inboundEmailFromEnv(env: Record<string, string | undefined> = process.env): InboundEmailService | null {
  const domain = env.RECEIPTS_EMAIL_DOMAIN?.trim().toLowerCase();
  const secret = env.RECEIPTS_WEBHOOK_SECRET?.trim();
  const apiKey = env.AUTH_RESEND_KEY?.trim();
  if (!domain || !secret || !apiKey || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  return resendInbound({ domain, secret, apiKey });
}
