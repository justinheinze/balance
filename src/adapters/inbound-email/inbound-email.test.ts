import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { inboundEmailFromEnv, InboundSignatureError, resendInbound, verifySignature } from "./index";

const secret = `whsec_${Buffer.from("a-test-signing-secret").toString("base64")}`;
function signed(body: string, at = Math.floor(Date.now() / 1000)) {
  const sig = createHmac("sha256", Buffer.from("a-test-signing-secret")).update(`msg_1.${at}.${body}`).digest("base64");
  return { "svix-id": "msg_1", "svix-timestamp": String(at), "svix-signature": `v1,AAAA v1,${sig}` };
}

describe("inbound email notifications", () => {
  it("accepts a correctly signed body and refuses a changed, stale or unsigned one", () => {
    const body = '{"type":"email.received"}';
    expect(() => verifySignature(secret, signed(body), body)).not.toThrow();
    expect(() => verifySignature(secret, signed(body), body + " ")).toThrow(InboundSignatureError);
    expect(() => verifySignature(secret, signed(body, Math.floor(Date.now() / 1000) - 3600), body)).toThrow(InboundSignatureError);
    expect(() => verifySignature(secret, {}, body)).toThrow(InboundSignatureError);
    expect(() => verifySignature("whsec_" + Buffer.from("another").toString("base64"), signed(body), body)).toThrow(InboundSignatureError);
  });

  it("fetches the email and its attachments by id, and ignores other events", async () => {
    const id = "4ef9a417-02e9-4d39-ad75-9611e0fcc33c";
    const calls: string[] = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      if (u.endsWith(`/emails/receiving/${id}`)) {
        expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer key");
        return Response.json({ to: ["someone@example.test"], received_for: ["receipts-abc@in.example.test"], from: "shop@example.test", headers: { from: "Shop <shop@example.test>" }, subject: "Receipt", text: "Total $5.00", html: null });
      }
      if (u.includes("/attachments")) return Response.json({ data: [{ filename: "r.pdf", content_type: "application/pdf", size: 3, content_disposition: "attachment", download_url: "https://files.example.test/r.pdf" }] });
      if (u === "https://files.example.test/r.pdf") return new Response(new Uint8Array([1, 2, 3]));
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const svc = resendInbound({ domain: "in.example.test", secret, apiKey: "key", fetch: fake });

    const other = JSON.stringify({ type: "email.delivered", data: { email_id: id } });
    expect(await svc.receive(signed(other), other)).toBeNull();
    expect(calls).toEqual([]);

    const body = JSON.stringify({ type: "email.received", data: { email_id: id } });
    const email = (await svc.receive(signed(body), body))!;
    expect(email).toMatchObject({ to: ["receipts-abc@in.example.test", "someone@example.test"], from: "Shop <shop@example.test>", subject: "Receipt", text: "Total $5.00" });
    expect(email.attachments[0]).toMatchObject({ filename: "r.pdf", contentType: "application/pdf", size: 3, inline: false });
    expect([...(await email.attachments[0]!.download())]).toEqual([1, 2, 3]);
    await expect(svc.receive({}, body)).rejects.toBeInstanceOf(InboundSignatureError);
  });

  it("is off unless the domain, the signing secret and the key are all set", () => {
    const env = { RECEIPTS_EMAIL_DOMAIN: "In.Example.Test", RECEIPTS_WEBHOOK_SECRET: secret, AUTH_RESEND_KEY: "key" };
    expect(inboundEmailFromEnv(env)?.domain).toBe("in.example.test");
    expect(inboundEmailFromEnv({ ...env, RECEIPTS_WEBHOOK_SECRET: "" })).toBeNull();
    expect(inboundEmailFromEnv({ ...env, AUTH_RESEND_KEY: undefined })).toBeNull();
    expect(inboundEmailFromEnv({ ...env, RECEIPTS_EMAIL_DOMAIN: "not a domain" })).toBeNull();
  });
});
