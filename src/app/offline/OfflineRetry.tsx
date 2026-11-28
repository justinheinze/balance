"use client";
import { useEffect, useState } from "react";

// Reloads the page the person was trying to open once the connection is back.
export function OfflineRetry() {
  const [trying, setTrying] = useState(false);
  useEffect(() => {
    const back = () => location.reload();
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, []);
  return (
    <p>
      <button type="button" className="primary" disabled={trying}
        onClick={() => { setTrying(true); location.reload(); }}>
        {trying ? "Trying…" : "Try again"}
      </button>
    </p>
  );
}
