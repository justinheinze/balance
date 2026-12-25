import "server-only";

// Email other than sign-in links, through the same Resend key and sender the
// host already set for signing in (AUTH_RESEND_KEY, AUTH_EMAIL_FROM). A copy
// with no key (the local and Docker setups) sends nothing.

export function emailConfigured(): boolean {
  return Boolean(process.env.AUTH_RESEND_KEY?.trim());
}

/** Sends one email. False when email isn't set up or the service refused it. */
export async function sendEmail(to: string, msg: { subject: string; text: string; html: string; replyTo?: string; fromName?: string }): Promise<boolean> {
  const key = process.env.AUTH_RESEND_KEY?.trim();
  if (!key) return false;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: fromAddress(process.env.AUTH_EMAIL_FROM || "two pans <onboarding@resend.dev>", msg.fromName), to,
        subject: msg.subject, text: msg.text, html: msg.html, ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The sender, shown under another name (a business sending its invoice) when asked. The address stays the host's verified one. */
export function fromAddress(configured: string, name?: string): string {
  if (!name) return configured;
  const address = /<([^>]+)>/.exec(configured)?.[1] ?? configured.trim();
  const clean = name.replace(/["<>\r\n]/g, "").trim().slice(0, 60);
  return clean ? `"${clean} via two pans" <${address}>` : configured;
}
