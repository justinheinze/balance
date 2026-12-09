"use client";
import { useEffect, useState } from "react";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { passkeyOptions, passkeySignIn } from "./actions";

// "Sign in with a passkey": Face ID, Touch ID, Windows Hello or a phone. Only
// shown where the browser can do passkeys (a secure https or localhost page).
export function PasskeyButton({ next }: { next: string }) {
  const [supported, setSupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setSupported(browserSupportsWebAuthn()), []);
  if (!supported) return null;

  async function go() {
    setBusy(true);
    setError(null);
    try {
      const start = await passkeyOptions();
      if ("error" in start) return setError(start.error);
      const answer = await startAuthentication({ optionsJSON: start.options });
      const result = await passkeySignIn(JSON.stringify(answer), next);
      if (result?.error) setError(result.error);
    } catch (e) {
      // Cancelled, or no passkey for this site on this device.
      const name = (e as { name?: string })?.name;
      if (name !== "NotAllowedError" && name !== "AbortError") setError("Your device couldn't use a passkey just now. Try again, or sign in another way.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="signin-method" onClick={go} disabled={busy}>
        <PasskeyIcon />{busy ? "Waiting for your device…" : "Sign in with a passkey"}
      </button>
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

function PasskeyIcon() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="8" r="4" /><path d="M2 20c0-3.3 3.1-6 7-6 1.3 0 2.6.3 3.6.8" />
      <circle cx="18" cy="13" r="2.5" /><path d="M18 15.5V21l1.5-1.5L18 18" />
    </svg>
  );
}
