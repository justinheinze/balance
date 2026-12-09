"use client";
import { useEffect, useState } from "react";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { addPasskey, newPasskeyOptions } from "./actions";

/** A name to tell this passkey apart later, from the device it's made on. */
function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android phone";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows computer";
  return "This device";
}

export function AddPasskey({ businessId }: { businessId: string }) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setSupported(browserSupportsWebAuthn()), []);
  if (supported === null) return null;
  if (!supported) {
    return <p className="hint">This browser can&apos;t make passkeys here. Passkeys need a secure (https) address, or localhost on the computer running balance.</p>;
  }

  async function add() {
    setBusy(true);
    setMessage(null);
    try {
      const start = await newPasskeyOptions();
      if ("error" in start) return setMessage({ ok: false, text: start.error });
      const answer = await startRegistration({ optionsJSON: start.options });
      const result = await addPasskey(businessId, JSON.stringify(answer), deviceName());
      setMessage(result.error ? { ok: false, text: result.error } : { ok: true, text: "Passkey added. Next time, choose Sign in with a passkey." });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === "InvalidStateError") setMessage({ ok: false, text: "This device already has a passkey for you here." });
      else if (name !== "NotAllowedError" && name !== "AbortError") setMessage({ ok: false, text: "Your device couldn't make a passkey just now. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {message && <p className={message.ok ? "notice ok" : "error"} role={message.ok ? "status" : "alert"}>{message.text}</p>}
      <button type="button" className="primary" onClick={add} disabled={busy}>{busy ? "Waiting for your device…" : "Add a passkey"}</button>
    </>
  );
}
