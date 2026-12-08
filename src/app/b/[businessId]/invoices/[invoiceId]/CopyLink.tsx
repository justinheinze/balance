"use client";
import { useState } from "react";

/** The client's link, with a button to copy it. */
export function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="share-row">
      <input readOnly value={url} aria-label="The client's link" onFocus={(e) => e.currentTarget.select()} />
      <button type="button" className="small" onClick={async () => { await navigator.clipboard?.writeText(url); setCopied(true); }}>
        {copied ? "Copied" : "Copy link"}
      </button>
    </div>
  );
}
