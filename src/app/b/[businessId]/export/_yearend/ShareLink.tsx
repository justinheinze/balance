"use client";
import { useActionState, useState } from "react";
import { Copy, Link2 } from "lucide-react";
import type { ShareState } from "../actions";

/** Makes a share link and shows it once, with a copy button. */
export function ShareLink({ action, shared, timeZone }: {
  action: (prev: ShareState) => Promise<ShareState>;
  shared: boolean;
  /** The business's time zone, for the expiry date. */
  timeZone: string;
}) {
  const [state, run, pending] = useActionState(action, {});
  const [copied, setCopied] = useState(false);
  if (state.url) {
    return (
      <div className="share-link">
        <label htmlFor="share-url">Link for your preparer, until {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(state.expires!))}</label>
        <div className="share-row">
          <input id="share-url" readOnly value={state.url} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="small" onClick={async () => { await navigator.clipboard?.writeText(state.url!); setCopied(true); }}>
            <Copy size={16} aria-hidden />{copied ? "Copied" : "Copy"}
          </button>
        </div>
        <p className="hint">Anyone with this link can download the package, so send it only to your preparer. It isn&apos;t shown again.</p>
      </div>
    );
  }
  return (
    <form action={run} className="inline">
      <button type="submit" className="small" disabled={pending}><Link2 size={16} aria-hidden />{shared ? "New link" : "Share a link"}</button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </form>
  );
}
