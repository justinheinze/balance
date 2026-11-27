"use client";
import { useActionState, useState } from "react";
import { Copy } from "lucide-react";
import type { TokenState } from "./actions";

/** Makes a personal access token and shows it once, with a copy button. */
export function TokenForm({ action, canRecord }: { action: (prev: TokenState, form: FormData) => Promise<TokenState>; canRecord: boolean }) {
  const [state, run, pending] = useActionState(action, {});
  const [copied, setCopied] = useState(false);
  if (state.token) {
    return (
      <div className="share-link">
        <label htmlFor="new-token">Token for {state.name}</label>
        <div className="share-row">
          <input id="new-token" readOnly value={state.token} onFocus={(e) => e.currentTarget.select()} spellCheck={false} />
          <button type="button" className="small" onClick={async () => { await navigator.clipboard?.writeText(state.token!); setCopied(true); }}>
            <Copy size={16} aria-hidden />{copied ? "Copied" : "Copy"}
          </button>
        </div>
        <p className="hint">Copy it now; it isn&apos;t shown again. Anyone with it can read your books as you, so keep it out of shared files.</p>
      </div>
    );
  }
  return (
    <form action={run}>
      <label htmlFor="token-name">What is it for?</label>
      <input id="token-name" name="name" required maxLength={80} placeholder="Month-end script" autoComplete="off" />
      {canRecord && (
        <label className="choice confirm">
          <input type="checkbox" name="write" /> Let it record payments and expenses and sort bank lines
        </label>
      )}
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <div className="submit-bar"><button className="primary" type="submit" disabled={pending}>Make a token</button></div>
    </form>
  );
}
