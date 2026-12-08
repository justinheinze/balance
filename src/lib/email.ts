import "server-only";

// Email other than sign-in links, through the same Resend key and sender the
// host already set for signing in (AUTH_RESEND_KEY, AUTH_EMAIL_FROM). A copy
// with no key (the local and Docker setups) sends nothing.

export function emailConfigured(): boolean {
  return Boolean(process.env.AUTH_RESEND_KEY?.trim());
}

/** Sends one email. False when email isn't set up or the service refused it. */
export async function sendEmail(to: string, msg: { subject: string; text: string; html: string }): Promise<boolean> {
  const key = process.env.AUTH_RESEND_KEY?.trim();
  if (!key) return false;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.AUTH_EMAIL_FROM || "balance <onboarding@resend.dev>", to, ...msg }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
