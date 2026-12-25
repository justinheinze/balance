"use client";
import { useEffect, useRef, useState } from "react";
import { formatMoney, parseAmount } from "@/core/money";
import { addEntry, listBusinesses, listEntries, onQueueChange, type OfflineBusiness, type QueuedEntry } from "@/lib/offline-queue";

// The offline screen's working part. With no connection, a person who has
// used two pans on this device can still note a quick payment or expense; it's
// kept on the device and sent when the connection is back (the business pages
// send it, src/components/offline/OfflineSync.tsx). Everything here comes from
// this device: no business data is in the page itself.

const KINDS = { service: "Service", product: "Product", tip: "Tip" } as const;
const TENDERS = { card: "Card", cash: "Cash", check: "Check", transfer: "Transfer", other: "Other" } as const;

const pad = (n: number) => String(n).padStart(2, "0");
const localNow = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const shortDate = (iso: string) => iso.slice(5, 10).replace("-", "/");

export function OfflineScreen() {
  const [businesses, setBusinesses] = useState<OfflineBusiness[]>([]);
  const [businessId, setBusinessId] = useState("");
  const [entries, setEntries] = useState<QueuedEntry[]>([]);
  const [open, setOpen] = useState<"payment" | "expense" | null>(null);
  const [online, setOnline] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [formKey, setFormKey] = useState(0);
  const wasOffline = useRef(false);

  const b = businesses.find((x) => x.businessId === businessId) ?? businesses[0];

  useEffect(() => {
    listBusinesses().then((bs) => { setBusinesses(bs); setBusinessId(bs[0]?.businessId ?? ""); }).catch(() => {});
    const load = () => listEntries().then(setEntries).catch(() => {});
    load();
    const off = onQueueChange(load);
    setOnline(navigator.onLine);
    wasOffline.current = !navigator.onLine;
    const up = () => setOnline(true);
    const down = () => { wasOffline.current = true; setOnline(false); };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { off(); window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);

  // Back online with nothing half-typed: pick up where the person was.
  useEffect(() => {
    if (online && !open && wasOffline.current) location.reload();
  }, [online, open]);

  const waiting = entries.filter((e) => !b || e.userId === b.userId);

  async function save(kind: "payment" | "expense", form: FormData) {
    if (!b) return;
    setMessage(null);
    let amountMinor: number;
    try {
      amountMinor = Math.abs(parseAmount(String(form.get("amount") ?? "").trim(), b.currency));
    } catch {
      return setMessage({ ok: false, text: "Check the amount: it isn't a number." });
    }
    if (amountMinor === 0) return setMessage({ ok: false, text: "Enter the amount." });
    const entryId = crypto.randomUUID();
    const money = formatMoney(amountMinor, b.currency);
    if (kind === "payment") {
      const when = String(form.get("when") || localNow());
      await addEntry({
        entryId, kind, businessId: b.businessId, userId: b.userId, summary: `${money} payment, ${shortDate(when)}`,
        payload: {
          entryId, occurredLocal: when,
          lines: [{ kind: String(form.get("kind") || "service"), amountMinor }],
          tenders: [{ tender: String(form.get("tender") || "card"), amountMinor }],
        },
      });
    } else {
      const date = String(form.get("date") || localNow().slice(0, 10));
      const fields: [string, FormDataEntryValue][] = [
        ["lineCount", "1"], ["incurredOn", date], ["line.0.amount", String(form.get("amount"))], ["line.0.businessUse", "100"],
        ["line.0.categoryId", String(form.get("categoryId") ?? "")], ["newVendor", String(form.get("vendor") ?? "").trim()],
        ["memo", String(form.get("memo") ?? "").trim()],
      ];
      const receipt = form.get("receipt");
      if (receipt instanceof File && receipt.size > 0) fields.push(["receipt", receipt]);
      await addEntry({ entryId, kind, businessId: b.businessId, userId: b.userId, summary: `${money} expense, ${shortDate(date)}`, payload: fields });
    }
    setMessage({ ok: true, text: `Saved the ${money} ${kind} on this device. It sends by itself when you're back online.` });
    setOpen(null);
    setFormKey((k) => k + 1);
  }

  return (
    <>
      {online ? (
        <p className="notice ok" role="status">You&apos;re back online. <a href="">Open two pans</a></p>
      ) : (
        <p className="hint">
          two pans needs a connection to open your books.
          {b && (b.canPayment || b.canExpense) ? " You can still note a payment or an expense here. It stays on this device and is sent as soon as you're back online." : " This page picks up where you were once you're back online."}
        </p>
      )}

      {message && <p className={message.ok ? "notice ok" : "error"} role="status">{message.text}</p>}

      {b && !open && (b.canPayment || b.canExpense) && (
        <div className="actions offline-actions">
          {b.canPayment && <button type="button" className="primary" onClick={() => { setMessage(null); setOpen("payment"); }}>Record a payment</button>}
          {b.canExpense && <button type="button" onClick={() => { setMessage(null); setOpen("expense"); }}>Add an expense</button>}
        </div>
      )}

      {b && open && (
        <form key={formKey} className="card" onSubmit={(e) => { e.preventDefault(); save(open, new FormData(e.currentTarget)); }}>
          <h2>{open === "payment" ? "Quick payment" : "Quick expense"}</h2>
          {businesses.length > 1 && (
            <>
              <label htmlFor="business">Business</label>
              <select id="business" value={b.businessId} onChange={(e) => setBusinessId(e.target.value)}>
                {businesses.map((x) => <option key={x.businessId} value={x.businessId}>{x.name}</option>)}
              </select>
            </>
          )}
          {open === "payment" ? (
            <>
              <p className="hint">The amount and how it was paid. Clients, packages and gift cards can be recorded once you&apos;re back online.</p>
              <label htmlFor="when">When</label>
              <input id="when" name="when" type="datetime-local" defaultValue={localNow()} required />
              <label htmlFor="kind">For</label>
              <select id="kind" name="kind" defaultValue="service">
                {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <label htmlFor="amount">Amount</label>
              <input id="amount" name="amount" className="num" inputMode="decimal" placeholder="0.00" required autoFocus />
              <label htmlFor="tender">Paid by</label>
              <select id="tender" name="tender" defaultValue="card">
                {Object.entries(TENDERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </>
          ) : (
            <>
              <label htmlFor="date">Date on the receipt</label>
              <input id="date" name="date" type="date" defaultValue={localNow().slice(0, 10)} required />
              <label htmlFor="vendor">Vendor</label>
              <input id="vendor" name="vendor" maxLength={120} placeholder="Who you paid" />
              <p className="hint">A name you&apos;ve used before is matched to that vendor when it sends.</p>
              <label htmlFor="categoryId">Category</label>
              <select id="categoryId" name="categoryId" defaultValue="">
                <option value="">Decide later</option>
                {(b.categories ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <label htmlFor="amount">Amount</label>
              <input id="amount" name="amount" className="num" inputMode="decimal" placeholder="0.00" required autoFocus />
              <label htmlFor="memo">Note (optional)</label>
              <input id="memo" name="memo" maxLength={140} />
              <label htmlFor="receipt">Receipt</label>
              <input id="receipt" name="receipt" type="file" accept="image/jpeg,image/png,image/heic,image/webp,application/pdf" capture="environment" />
            </>
          )}
          <div className="actions">
            <button type="submit" className="primary">Save on this device</button>
            <button type="button" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </form>
      )}

      {waiting.length > 0 && (
        <section className="card">
          <h2>Waiting to send</h2>
          <ul className="plain">
            {waiting.map((e) => <li key={e.entryId}>{e.summary}{e.error ? `: not accepted (${e.error})` : ""}</li>)}
          </ul>
        </section>
      )}

      {!online && !open && (
        <p><button type="button" onClick={() => location.reload()}>Try again</button></p>
      )}
    </>
  );
}
