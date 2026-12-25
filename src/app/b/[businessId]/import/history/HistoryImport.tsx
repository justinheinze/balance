"use client";
import { useState, useTransition } from "react";
import { FileUp } from "lucide-react";
import type { HistoryAccountSummary, HistoryChoice } from "@/core/history";
import { formatMoney } from "@/core/money";
import { importHistory, readHistory, recordHistoryBatch, type HistoryImportState, type HistoryReadState } from "./actions";

const ACCOUNT_TYPES: [string, string][] = [
  ["checking", "Checking"], ["savings", "Savings"], ["credit_card", "Credit card"], ["cash_drawer", "Cash"], ["other", "Other"],
];
const DATE_ORDERS: [string, string][] = [
  ["auto", "Work it out from the file"], ["mdy", "Month first (1/31/2025)"], ["dmy", "Day first (31/1/2025)"], ["ymd", "Year first (2025-01-31)"],
];
const SET_ASIDE: [HistoryChoice, string][] = [
  ["transfer", "Transfer between my own accounts"],
  ["owner_draw", "Owner draw or contribution"],
  ["not_business", "Not business (personal), set aside"],
];

type AccountPick = { mode: "use"; id: string } | { mode: "create"; nickname: string; type: string } | { mode: "skip" };
interface Totals { checked: number; expenses: number; payments: number; setAside: number; left: number }
const ZERO: Totals = { checked: 0, expenses: 0, payments: 0, setAside: 0, left: 0 };

export function HistoryImport({ businessId, currency, accounts, categories, fileTypes, waiting }: {
  businessId: string;
  currency: string;
  accounts: { id: string; label: string }[];
  categories: { id: string; name: string; type: string; onPnl: boolean }[];
  fileTypes: string[];
  /** Lines from earlier files still open. */
  waiting: number;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [dateOrder, setDateOrder] = useState("auto");
  const [read, setRead] = useState<HistoryReadState>({});
  const [picks, setPicks] = useState<Record<string, AccountPick>>({});
  const [choices, setChoices] = useState<Record<string, HistoryChoice>>({});
  const [imported, setImported] = useState<HistoryImportState["outcome"]>();
  const [totals, setTotals] = useState<Totals | null>(null);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const money = (v: number) => formatMoney(v, currency);
  const summary = read.summary;

  function form() {
    const f = new FormData();
    for (const file of files) f.append("files", file);
    f.set("dateOrder", dateOrder);
    return f;
  }

  function defaultPick(a: HistoryAccountSummary, saved: Record<string, string>): AccountPick {
    if (saved[a.key] && accounts.some((x) => x.id === saved[a.key])) return { mode: "use", id: saved[a.key]! };
    const same = accounts.find((x) => x.label.toLowerCase() === a.name.toLowerCase());
    if (same) return { mode: "use", id: same.id };
    // Other asset and liability accounts (a house, a loan) are rarely the business's.
    if (a.type === "other") return { mode: "skip" };
    return { mode: "create", nickname: a.name.replace(/\d{5,}/g, "").slice(0, 60).trim() || "Imported account", type: a.type };
  }

  function readFiles() {
    setError("");
    setImported(undefined);
    setTotals(null);
    if (files.length === 0) return setError("Choose one or more files first.");
    start(async () => {
      const r = await readHistory(businessId, form());
      setRead(r);
      if (!r.summary) return;
      setPicks(Object.fromEntries(r.summary.accounts.map((a) => [a.key, defaultPick(a, r.summary!.savedAccounts)])));
      setChoices(r.summary.choices);
    });
  }

  async function record() {
    setRecording(true);
    let sum = { ...ZERO };
    setTotals(sum);
    let after: string | null = null;
    try {
      do {
        const r = await recordHistoryBatch(businessId, after);
        if (r.error || !r.progress) {
          setError(r.error ?? "Recording stopped. Try again; lines already recorded are kept.");
          break;
        }
        const p = r.progress;
        sum = { checked: sum.checked + p.checked, expenses: sum.expenses + p.expenses, payments: sum.payments + p.payments, setAside: sum.setAside + p.setAside, left: sum.left + p.left };
        setTotals(sum);
        after = p.next;
      } while (after);
    } catch {
      setError("Recording stopped. Try again; lines already recorded are kept.");
    } finally {
      setRecording(false);
    }
  }

  function bringIn() {
    setError("");
    const accountChoices: Record<string, unknown> = {};
    for (const a of summary!.accounts) {
      const p = picks[a.key]!;
      if (p.mode === "skip") accountChoices[a.key] = "skip";
      else if (p.mode === "use") accountChoices[a.key] = { use: p.id };
      else {
        if (!p.nickname.trim()) return setError(`Give the new account for ${a.name} a nickname.`);
        accountChoices[a.key] = { create: { nickname: p.nickname.trim(), type: p.type } };
      }
    }
    if (Object.values(accountChoices).every((c) => c === "skip")) return setError("Choose at least one account to bring in.");
    const f = form();
    f.set("choices", JSON.stringify({ accounts: accountChoices, categories: choices }));
    start(async () => {
      const r = await importHistory(businessId, f);
      if (r.error || !r.outcome) return setError(r.error ?? "Nothing was brought in.");
      setImported(r.outcome);
      await record();
    });
  }

  const pick = (key: string, p: AccountPick) => setPicks({ ...picks, [key]: p });
  const groups: [string, (c: (typeof categories)[number]) => boolean][] = [
    ["Expense categories", (c) => c.type === "expense" && c.onPnl],
    ["Income categories", (c) => c.type === "income"],
    ["Not on profit and loss", (c) => !(c.type === "expense" && c.onPnl) && c.type !== "income"],
  ];
  const counted = summary ? summary.categories.reduce(
    (t, c) => {
      const v = choices[c.key] ?? "leave";
      if (v === "leave") t.leave++;
      else if (v.startsWith("cat:")) t.matched++;
      else t.aside++;
      return t;
    }, { matched: 0, aside: 0, leave: 0 }) : null;
  const keptRows = summary ? summary.accounts.filter((a) => picks[a.key]?.mode !== "skip").reduce((s, a) => s + a.rows, 0) : 0;
  const busy = pending || recording;

  if (imported && totals && !recording) {
    return (
      <section className="card">
        <h2>Your history is in</h2>
        <p className="notice ok" role="status">
          {imported.added} new line{imported.added === 1 ? "" : "s"} brought in
          {imported.alreadyImported > 0 && `, and ${imported.alreadyImported} that were already here were skipped`}.
        </p>
        <ul>
          <li>{totals.expenses} recorded as expenses</li>
          <li>{totals.payments} recorded as income</li>
          <li>{totals.setAside} set aside as transfers, owner draws or personal</li>
          <li>{totals.left} waiting in the inbox for you to sort</li>
        </ul>
        {imported.problems.length > 0 && (
          <>
            <p className="error" role="alert">{imported.problems.length} line{imported.problems.length === 1 ? "" : "s"} couldn't be brought in:</p>
            <ul>{imported.problems.map((p, i) => <li key={i} className="hint">{p}</li>)}</ul>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <p><a href={`/b/${businessId}/inbox`}>Open the inbox</a>{" · "}<a href={`/b/${businessId}/reports/pnl`}>Profit and loss</a>{" · "}
          <a href={`/b/${businessId}/import/history`}>Bring in more files</a></p>
      </section>
    );
  }

  return (
    <>
      {waiting > 0 && !summary && !totals && (
        <section className="card">
          <h2>Lines from earlier files</h2>
          <p className="hint">
            {waiting} line{waiting === 1 ? " is" : "s are"} still open. two pans can go through {waiting === 1 ? "it" : "them"} again with
            your saved category choices; anything it can't record stays in the inbox.
          </p>
          <button type="button" disabled={busy} onClick={() => { setImported({ rows: 0, added: 0, alreadyImported: 0, problems: [] }); void record(); }}>
            {recording ? "Recording…" : "Record them with my choices"}
          </button>
        </section>
      )}

      <section className="card">
        <h2>Choose the files</h2>
        <label htmlFor="files">Files ({fileTypes.join(", ")})</label>
        <input id="files" type="file" multiple accept={fileTypes.join(",")}
          onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); setRead({}); setError(""); }} />
        <p className="hint">Pick every account's file at once, so transfers between them are matched. Up to 5 MB each.</p>
        <label htmlFor="dateOrder">Dates in the files</label>
        <select id="dateOrder" value={dateOrder} onChange={(e) => { setDateOrder(e.target.value); setRead({}); }}>
          {DATE_ORDERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {!summary && (
          <div className="submit-bar">
            <button className="primary" type="button" disabled={busy || files.length === 0} onClick={readFiles}>
              <FileUp size={18} aria-hidden />{pending ? "Reading…" : "Read the files"}
            </button>
          </div>
        )}
      </section>

      {read.error && <p className="error" role="alert">{read.error}</p>}

      {summary && (
        <>
          {summary.notes.map((n) => <p className="notice" key={n}>{n}</p>)}

          <section className="card">
            <h2>Accounts</h2>
            <p className="hint">Each account in the files goes to one two pans account. Leave out any that are personal.</p>
            {summary.accounts.map((a) => {
              const p = picks[a.key] ?? { mode: "skip" };
              const value = p.mode === "use" ? p.id : p.mode;
              return (
                <div key={a.key}>
                  <label htmlFor={`acct-${a.key}`}>{a.name}</label>
                  <select id={`acct-${a.key}`} value={value} onChange={(e) => {
                    const v = e.target.value;
                    if (v === "skip") pick(a.key, { mode: "skip" });
                    else if (v === "create") pick(a.key, { mode: "create", nickname: a.name.replace(/\d{5,}/g, "").slice(0, 60).trim(), type: a.type });
                    else pick(a.key, { mode: "use", id: v });
                  }}>
                    <option value="create">Create a new account</option>
                    {accounts.map((x) => <option key={x.id} value={x.id}>Add to {x.label}</option>)}
                    <option value="skip">Leave this account out</option>
                  </select>
                  <p className="hint">{a.rows} transaction{a.rows === 1 ? "" : "s"}, {a.firstOn} to {a.lastOn}</p>
                  {p.mode === "create" && (
                    <div className="field-row">
                      <div>
                        <label htmlFor={`nick-${a.key}`}>Nickname</label>
                        <input id={`nick-${a.key}`} value={p.nickname} maxLength={60} onChange={(e) => pick(a.key, { ...p, nickname: e.target.value })} />
                      </div>
                      <div>
                        <label htmlFor={`type-${a.key}`}>Type</label>
                        <select id={`type-${a.key}`} value={p.type} onChange={(e) => pick(a.key, { ...p, type: e.target.value })}>
                          {ACCOUNT_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </section>

          <section className="card">
            <h2>Categories</h2>
            <p className="hint">
              two pans guessed a match for each category from its name. Check them: what you pick here is recorded straight into your
              books. A split that mixes business and personal, and anything you leave for later, waits in the inbox.
            </p>
            {counted && (
              <p className="hint" role="status">
                {summary.categories.length} categories: {counted.matched} matched, {counted.aside} set aside, {counted.leave} left for you to sort.
              </p>
            )}
            {summary.categories.map((c) => (
              <div key={c.key}>
                <label htmlFor={`cat-${c.key}`}>
                  {c.label}{summary.saved.includes(c.key) && <span className="badge ok">Saved</span>}
                </label>
                <select id={`cat-${c.key}`} value={choices[c.key] ?? "leave"} onChange={(e) => setChoices({ ...choices, [c.key]: e.target.value as HistoryChoice })}>
                  <option value="leave">Leave in the inbox to sort</option>
                  <optgroup label="Set aside">
                    {SET_ASIDE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </optgroup>
                  {groups.map(([label, test]) => {
                    const list = categories.filter(test);
                    return list.length ? (
                      <optgroup key={label} label={label}>
                        {list.map((x) => <option key={x.id} value={`cat:${x.id}`}>{x.name}</option>)}
                      </optgroup>
                    ) : null;
                  })}
                </select>
                <p className="hint">
                  {c.rows} transaction{c.rows === 1 ? "" : "s"}
                  {c.outMinor > 0 && `, ${money(c.outMinor)} out`}
                  {c.inMinor > 0 && `, ${money(c.inMinor)} in`}
                </p>
              </div>
            ))}
          </section>

          {error && <p className="error" role="alert">{error}</p>}
          <div className="submit-bar">
            <button className="primary" type="button" disabled={busy || keptRows === 0} onClick={bringIn}>
              {pending && !recording ? "Bringing in…" : recording ? "Recording…" : `Bring in ${keptRows} transaction${keptRows === 1 ? "" : "s"}`}
            </button>
          </div>
        </>
      )}

      {!summary && error && <p className="error" role="alert">{error}</p>}
      {recording && totals && (
        <p className="notice" role="status">Recording your history: {totals.checked} lines gone through so far. Keep this page open.</p>
      )}
    </>
  );
}
