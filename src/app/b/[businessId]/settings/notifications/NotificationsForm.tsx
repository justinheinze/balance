"use client";
import { useEffect, useState, useTransition } from "react";
import { savePrefs, sendTest, turnOffDevice, turnOn } from "./actions";

type Support = "checking" | "unsupported" | "install-first" | "no-worker" | "ok";

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  return "This device";
}

const standalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function NotificationsForm({ businessId, publicKey, devices, topics, prefs: initial }: {
  businessId: string; publicKey: string;
  devices: { endpoint: string; device: string }[];
  topics: { inbox: boolean; yearEnd: boolean };
  prefs: { inbox: boolean; yearEnd: boolean };
}) {
  const [support, setSupport] = useState<Support>("checking");
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [prefs, setPrefs] = useState(initial);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    (async () => {
      const ios = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        return setSupport(ios && !standalone() ? "install-first" : "unsupported");
      }
      setPermission(Notification.permission);
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) return setSupport("no-worker");
      const sub = await reg.pushManager.getSubscription();
      setEndpoint(sub && devices.some((d) => d.endpoint === sub.endpoint) ? sub.endpoint : null);
      setSupport("ok");
    })().catch(() => setSupport("unsupported"));
  }, [devices]);

  const on = Boolean(endpoint);
  const others = devices.filter((d) => d.endpoint !== endpoint);

  function enable() {
    setMessage(null);
    start(async () => {
      try {
        const p = await Notification.requestPermission();
        setPermission(p);
        if (p !== "granted") return setMessage({ ok: false, text: "Notifications are blocked for two pans on this device. Allow them in the device's settings, then try again." });
        const reg = await navigator.serviceWorker.ready;
        const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
        const r = await turnOn(businessId, sub.toJSON(), deviceName());
        if (!r.ok) return setMessage({ ok: false, text: r.error });
        setEndpoint(sub.endpoint);
        setMessage({ ok: true, text: "Notifications are on for this device." });
      } catch {
        setMessage({ ok: false, text: "This device didn't allow notifications. Try again, or check the browser's settings." });
      }
    });
  }

  function disable() {
    setMessage(null);
    start(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) { await turnOffDevice(businessId, sub.endpoint); await sub.unsubscribe().catch(() => {}); }
      setEndpoint(null);
      setMessage({ ok: true, text: "Notifications are off for this device." });
    });
  }

  function change(next: typeof prefs) {
    setPrefs(next);
    start(async () => { await savePrefs(businessId, next); });
  }

  return (
    <>
      <section className="card">
        <h2>This device</h2>
        {support === "checking" && <p className="hint">Checking…</p>}
        {support === "install-first" && (
          <p>On an iPhone or iPad, notifications work once two pans is on your Home Screen. In Safari, tap Share, then Add to Home Screen, then open two pans from there and come back here.</p>
        )}
        {support === "unsupported" && <p>This browser can&apos;t show notifications from two pans. Try Safari, Chrome, Edge or Firefox.</p>}
        {support === "no-worker" && <p>Notifications need two pans&apos; background helper, which runs only on a secure (https) address or on this computer&apos;s own localhost. Open two pans there to turn them on.</p>}
        {support === "ok" && (
          on ? (
            <>
              <p><span className="badge ok">On</span> This device gets notifications from two pans.</p>
              <div className="actions">
                <button type="button" disabled={pending} onClick={() => start(async () => {
                  const r = await sendTest(businessId);
                  setMessage(r.ok ? { ok: true, text: "Sent. It should appear in a few seconds." } : { ok: false, text: r.error });
                })}>Send a test</button>
                <button type="button" disabled={pending} onClick={disable}>Turn off on this device</button>
              </div>
            </>
          ) : (
            <>
              <p className="hint">{permission === "denied"
                ? "Notifications are blocked for two pans on this device. Allow them in the device's or browser's settings, then come back."
                : "Your device will ask you to allow them."}</p>
              <button type="button" className="primary" disabled={pending || permission === "denied"} onClick={enable}>Turn on notifications</button>
            </>
          )
        )}
        {message && <p className={message.ok ? "notice ok" : "error"} role="status">{message.text}</p>}
        {others.length > 0 && <p className="hint">Also on: {others.map((d) => d.device || "another device").join(", ")}.</p>}
      </section>

      {(topics.inbox || topics.yearEnd) && (
        <section className="card">
          <h2>Tell me about</h2>
          <fieldset className="options">
            {topics.inbox && (
              <label className="choice">
                <input type="checkbox" checked={prefs.inbox} onChange={(e) => change({ ...prefs, inbox: e.target.checked })} />
                <span>New things in the Inbox<br /><span className="hint">Once a day at most, after the daily sync, when there&apos;s something new.</span></span>
              </label>
            )}
            {topics.yearEnd && (
              <label className="choice">
                <input type="checkbox" checked={prefs.yearEnd} onChange={(e) => change({ ...prefs, yearEnd: e.target.checked })} />
                <span>A year-end package is ready<br /><span className="hint">When one you asked for finishes building.</span></span>
              </label>
            )}
          </fieldset>
          <p className="hint">These apply to this business on every device where notifications are on.</p>
        </section>
      )}
    </>
  );
}
