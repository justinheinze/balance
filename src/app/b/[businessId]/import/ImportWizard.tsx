"use client";
import Papa from "papaparse";
import { useMemo, useState, useTransition } from "react";
import { formatMoney } from "@/core/money";
import { guessColumnsAction, previewImport, runImport, type GuessState, type ImportState } from "./actions";
import { Sparkles } from "lucide-react";
import { FIELDS, TARGETS, type Field, type Target } from "@/core/import-fields";

const DATE_FORMATS = ["MM/DD/YYYY", "M/D/YYYY", "YYYY-MM-DD", "DD/MM/YYYY", "D/M/YYYY"];
const TENDER_LABELS: Record<string, string> = { card: "Card", cash: "Cash", check: "Check", transfer: "Bank transfer", gift_card: "Gift card", other: "Other" };
const ACCOUNT_TYPES: [string, string][] = [
  ["checking", "Checking"], ["savings", "Savings"], ["credit_card", "Credit card"], ["processor_balance", "Processor balance"],
  ["cash_drawer", "Cash drawer"], ["other", "Other"],
];

function guessColumns(fields: Field[], headers: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const used = new Set<string>();
  for (const f of fields) {
    const hit = headers.find((h) => !used.has(h) && f.guess.test(h.toLowerCase()));
    if (hit) { out[f.key] = hit; used.add(hit); }
  }
  // A statement has either one amount column or a debit/credit pair, not both.
  if (out.debit && out.credit) delete out.amount;
  else { delete out.debit; delete out.credit; }
  return out;
}

function guessDateFormat(value: string | undefined): string {
  if (!value) return "MM/DD/YYYY";
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return "YYYY-MM-DD";
  const parts = value.split("/");
  const padded = parts.slice(0, 2).every((p) => p.length === 2);
  if (Number(parts[0]) > 12) return padded ? "DD/MM/YYYY" : "D/M/YYYY";
  return padded ? "MM/DD/YYYY" : "M/D/YYYY";
}

function guessTender(value: string): string {
  const v = value.toLowerCase();
  if (/gift/.test(v)) return "gift_card";
  if (/cash/.test(v)) return "cash";
  if (/check|cheque/.test(v)) return "check";
  if (/transfer|ach|bank/.test(v)) return "transfer";
  if (/card|credit|debit|visa|master|amex|discover/.test(v)) return "card";
  return "other";
}

export function ImportWizard({ businessId, formats, accounts, currency, tenders, show, canGuess = false }: {
  businessId: string;
  /** The column helper is on and has a key. */
  canGuess?: boolean;
  formats: { id: string; name: string; target: string }[];
  accounts: { id: string; label: string }[];
  currency: string;
  tenders: string[];
  show: Record<"giftCards" | "packages" | "retail" | "salesTax", boolean>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [fileError, setFileError] = useState("");
  const [formatId, setFormatId] = useState(formats[0]?.id ?? "");
  const [target, setTarget] = useState<Target>("payments");
  const [name, setName] = useState("");
  const [cols, setCols] = useState<Record<string, string>>({});
  const [dateFormat, setDateFormat] = useState("MM/DD/YYYY");
  const [decimal, setDecimal] = useState(".");
  const [amountSign, setAmountSign] = useState("positive_is_money_in");
  const [tenderValues, setTenderValues] = useState<Record<string, string>>({});
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [accountNickname, setAccountNickname] = useState("");
  const [accountType, setAccountType] = useState("checking");
  const [state, setState] = useState<ImportState>({});
  const [pending, start] = useTransition();
  const [guess, setGuess] = useState<GuessState | null>(null);
  const [guessing, startGuess] = useTransition();

  const fields = FIELDS[target].filter((f) => !f.only || show[f.only]);
  // Any change to the choices makes an earlier check stale.
  const changed = () => setState({});

  function applyGuesses(t: Target, hs: string[], rs: Record<string, string>[]) {
    const g = guessColumns(FIELDS[t].filter((f) => !f.only || show[f.only]), hs);
    setCols(g);
    setDateFormat(guessDateFormat(g.date ? rs[0]?.[g.date]?.trim() : undefined));
    setTenderValues({});
    setGuess(null);
  }

  function askHelper() {
    startGuess(async () => {
      const g = await guessColumnsAction(businessId, { target, fieldKeys: fields.map((f) => f.key), headers, rows: rows.slice(0, 20) });
      setGuess(g);
      if (g.error || !g.columns) return;
      const next = { ...cols };
      // The helper's picks replace the name-based guesses; a column it used can't stay on another field.
      for (const [k, v] of Object.entries(next)) if (Object.values(g.columns).includes(v) && g.columns[k] !== v) delete next[k];
      Object.assign(next, g.columns);
      if (target === "bank_transactions") {
        if (g.columns.amount) { delete next.debit; delete next.credit; }
        if (g.columns.debit && g.columns.credit) delete next.amount;
      }
      setCols(next);
      if (g.columns.date) setDateFormat(guessDateFormat(rows[0]?.[g.columns.date]?.trim()));
      changed();
    });
  }

  function chooseFile(f: File | null) {
    changed();
    setFile(f);
    setHeaders([]);
    setRows([]);
    setFileError("");
    if (!f) return;
    Papa.parse<Record<string, string>>(f, {
      header: true,
      skipEmptyLines: "greedy",
      complete: (res) => {
        const hs = (res.meta.fields ?? []).filter(Boolean);
        if (hs.length === 0 || res.data.length === 0) return setFileError("That file has no header row or no rows. Export it as CSV and try again.");
        setHeaders(hs);
        setRows(res.data);
        if (!name) setName(f.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").slice(0, 80));
        applyGuesses(target, hs, res.data);
      },
      error: () => setFileError("That file couldn't be read as CSV."),
    });
  }

  const tenderSeen = useMemo(() => {
    const col = cols.tender;
    if (!col) return [];
    return [...new Set(rows.map((r) => (r[col] ?? "").trim()).filter(Boolean))].slice(0, 30);
  }, [cols.tender, rows]);

  const example = (h: string) => {
    const v = rows.find((r) => (r[h] ?? "").trim())?.[h]?.trim();
    return v ? `${h} (e.g. ${v.length > 24 ? `${v.slice(0, 24)}…` : v})` : h;
  };

  function mapping() {
    const columns: Record<string, unknown> = {};
    const lines: Record<string, string> = {};
    for (const f of fields) {
      const v = cols[f.key];
      if (!v) continue;
      if (f.key.startsWith("lines.")) lines[f.key.slice(6)] = v;
      else columns[f.key] = v;
    }
    if (target === "payments") {
      columns.lines = lines;
      return {
        target, dateFormat, decimalSeparator: decimal, columns,
        tenderValues: Object.fromEntries(tenderSeen.map((v) => [v, tenderValues[v] ?? guessTender(v)])),
        defaultTender: "card",
      };
    }
    if (target === "payouts") return { target, dateFormat, decimalSeparator: decimal, columns };
    return { target, dateFormat, decimalSeparator: decimal, columns, amountSign, ...(accountId ? { accountId } : {}) };
  }

  function problem(): string | null {
    if (!file) return "Choose a CSV file first.";
    if (formatId) return null;
    const missing = fields.filter((f) => f.required && !cols[f.key]).map((f) => f.label);
    if (missing.length) return `Choose a column for: ${missing.join(", ")}.`;
    if (target === "payments" && !fields.some((f) => f.key.startsWith("lines.") && cols[f.key])) return "Choose at least one amount column (service, product, tip…).";
    if (target === "bank_transactions" && !cols.amount && !(cols.debit && cols.credit)) return "Choose either the amount column, or both the money out and money in columns.";
    if (target === "bank_transactions" && cols.amount && (cols.debit || cols.credit)) return "Choose either one amount column or the money out and money in pair, not both.";
    if (!name.trim()) return "Give this format a name, so you can reuse it next time.";
    return null;
  }

  function submit(action: typeof previewImport) {
    const p = problem();
    if (p) return setState({ error: p });
    const form = new FormData();
    form.set("file", file!);
    if (formatId) form.set("formatId", formatId);
    else {
      form.set("mapping", JSON.stringify(mapping()));
      form.set("name", name);
      form.set("accountNickname", accountNickname);
      form.set("accountType", accountType);
      if (guess?.suggestionId) form.set("suggestionId", guess.suggestionId);
    }
    start(async () => setState(await action(businessId, form)));
  }

  const money = (v: number) => formatMoney(v, currency);
  const { preview, outcome } = state;

  if (outcome) {
    return (
      <section className="card">
        <h2>Import finished</h2>
        <p className="notice" role="status">
          {outcome.added} of {outcome.rows} rows added.
          {outcome.alreadyImported > 0 && ` ${outcome.alreadyImported} were already imported and were skipped.`}
          {outcome.problems.length > 0 && ` ${outcome.problems.length} could not be read and were left out.`}
        </p>
        <Problems items={outcome.problems} />
        {outcome.problems.length > 0 && <p className="hint">Fix those rows in the file and upload it again. Rows already added are skipped.</p>}
        <p><a href={`/b/${businessId}/import`}>Import another file</a>{" · "}<a href={`/b/${businessId}/deposits`}>Deposits</a>{" · "}
          <a href={`/b/${businessId}/bank`}>Bank and card lines</a>{" · "}<a href={`/b/${businessId}/reports/pnl`}>Profit and loss</a></p>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <label htmlFor="file">CSV file</label>
        <input id="file" type="file" accept=".csv,text/csv" onChange={(e) => chooseFile(e.target.files?.[0] ?? null)} />
        {fileError && <p className="error" role="alert">{fileError}</p>}
        {headers.length > 0 && <p className="hint">{rows.length} rows, {headers.length} columns.</p>}
        <label htmlFor="format">Format</label>
        <select id="format" value={formatId} onChange={(e) => { setFormatId(e.target.value); changed(); }}>
          {formats.map((f) => <option key={f.id} value={f.id}>{f.name} ({TARGETS[f.target as Target] ?? f.target})</option>)}
          <option value="">Set up a new format</option>
        </select>
      </section>

      {!formatId && headers.length > 0 && (
        <>
          <section className="card">
            <h2>What is this file?</h2>
            <label htmlFor="target">It contains</label>
            <select id="target" value={target} onChange={(e) => { const t = e.target.value as Target; setTarget(t); applyGuesses(t, headers, rows); changed(); }}>
              {(Object.keys(TARGETS) as Target[]).map((t) => <option key={t} value={t}>{TARGETS[t]}</option>)}
            </select>
            <label htmlFor="name">Name for this format</label>
            <input id="name" value={name} maxLength={80} onChange={(e) => { setName(e.target.value); changed(); }} placeholder="e.g. Card processor payments" />
            {target === "bank_transactions" && (
              <>
                <label htmlFor="account">Account this statement is for</label>
                <select id="account" value={accountId} onChange={(e) => { setAccountId(e.target.value); changed(); }}>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  <option value="">Add a new account</option>
                </select>
                {!accountId && (
                  <div className="row">
                    <div>
                      <label htmlFor="nick">Account nickname</label>
                      <input id="nick" value={accountNickname} maxLength={60} placeholder="e.g. Operating checking" onChange={(e) => { setAccountNickname(e.target.value); changed(); }} />
                    </div>
                    <div>
                      <label htmlFor="atype">Type</label>
                      <select id="atype" value={accountType} onChange={(e) => { setAccountType(e.target.value); changed(); }}>
                        {ACCOUNT_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </div>
                  </div>
                )}
                {!accountId && <p className="hint">A nickname only. Never enter the account number.</p>}
              </>
            )}
          </section>

          <section className="card">
            <h2>Which column is which?</h2>
            <p className="hint">We guessed from the column names. Check each one, and leave blank anything the file doesn't have.</p>
            {canGuess && (
              <div className="add-row">
                <button type="button" onClick={askHelper} disabled={guessing}>
                  <Sparkles size={18} aria-hidden />{guessing ? "Asking the column helper…" : "Ask the column helper"}
                </button>
              </div>
            )}
            {canGuess && !guess && <p className="hint">It sees the column names and what kind of values each holds, never names or descriptions from the file.</p>}
            {guess?.error && <p className="error" role="alert">{guess.error}</p>}
            {guess?.columns && (
              <p className="notice" role="status">
                {Object.keys(guess.columns).length === 0
                  ? "The helper wasn't sure of any column. Choose them below."
                  : `The helper chose ${Object.keys(guess.columns).length} column${Object.keys(guess.columns).length === 1 ? "" : "s"}. Check them before importing.`}
              </p>
            )}
            {fields.map((f) => (
              <div key={f.key}>
                <label htmlFor={`col-${f.key}`}>{f.label}{f.required && " (required)"}</label>
                <select id={`col-${f.key}`} value={cols[f.key] ?? ""} onChange={(e) => { setCols({ ...cols, [f.key]: e.target.value }); changed(); }}>
                  <option value="">Not in this file</option>
                  {headers.map((h) => <option key={h} value={h}>{example(h)}</option>)}
                </select>
                {f.hint && <p className="hint">{f.hint}</p>}
              </div>
            ))}
            <div className="row">
              <div>
                <label htmlFor="datefmt">Dates look like</label>
                <select id="datefmt" value={dateFormat} onChange={(e) => { setDateFormat(e.target.value); changed(); }}>
                  {DATE_FORMATS.map((d) => <option key={d}>{d}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="decimal">Amounts look like</label>
                <select id="decimal" value={decimal} onChange={(e) => { setDecimal(e.target.value); changed(); }}>
                  <option value=".">1,234.56</option>
                  <option value=",">1.234,56</option>
                </select>
              </div>
            </div>
            {target === "bank_transactions" && cols.amount && (
              <>
                <label htmlFor="sign">In the amount column, a positive number means</label>
                <select id="sign" value={amountSign} onChange={(e) => { setAmountSign(e.target.value); changed(); }}>
                  <option value="positive_is_money_in">Money in</option>
                  <option value="positive_is_money_out">Money out</option>
                </select>
              </>
            )}
          </section>

          {target === "payments" && tenderSeen.length > 0 && (
            <section className="card">
              <h2>Payment methods in this file</h2>
              {tenderSeen.map((v) => (
                <div className="row" key={v}>
                  <label htmlFor={`tender-${v}`}>“{v}” means</label>
                  <select id={`tender-${v}`} value={tenderValues[v] ?? guessTender(v)} onChange={(e) => { setTenderValues({ ...tenderValues, [v]: e.target.value }); changed(); }}>
                    {tenders.map((t) => <option key={t} value={t}>{TENDER_LABELS[t] ?? t}</option>)}
                  </select>
                </div>
              ))}
            </section>
          )}
        </>
      )}

      {state.error && <p className="error" role="alert">{state.error}</p>}

      {preview && (
        <section className="card">
          <h2>Check before importing</h2>
          <p>
            {preview.ready} of {preview.rows} rows are ready.
            {preview.empty > 0 && ` ${preview.empty} have no amount and will be skipped.`}
            {preview.problems.length > 0 && ` ${preview.problems.length} can't be read.`}
          </p>
          {preview.samples.length > 0 && (
            <table>
              <thead><tr><th>Line</th><th>Date</th><th>Read as</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {preview.samples.map((s) => (
                  <tr key={s.line}><td>{s.line}</td><td className="nowrap">{s.date}</td><td>{s.description}</td><td className="num">{money(s.amountMinor)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          <Problems items={preview.problems} />
          {preview.problems.length > 0 && preview.ready > 0 && (
            <p className="hint">You can import the rows that are ready now and upload a corrected file later, or change the column choices and check again.</p>
          )}
        </section>
      )}

      {preview && preview.ready > 0 ? (
        <button className="primary" type="button" disabled={pending} onClick={() => submit(runImport)}>
          {pending ? "Importing…" : `Import ${preview.ready} ${preview.ready === 1 ? "row" : "rows"}`}
        </button>
      ) : (
        <button className="primary" type="button" disabled={pending || !file} onClick={() => submit(previewImport)}>
          {pending ? "Checking…" : "Check the file"}
        </button>
      )}
    </>
  );
}

function Problems({ items }: { items: { line: number; error: string }[] }) {
  if (items.length === 0) return null;
  return (
    <>
      <table>
        <thead><tr><th>Line</th><th>Problem</th></tr></thead>
        <tbody>
          {items.slice(0, 20).map((p) => <tr key={p.line}><td>{p.line}</td><td>{p.error}</td></tr>)}
        </tbody>
      </table>
      {items.length > 20 && <p className="hint">And {items.length - 20} more.</p>}
    </>
  );
}
