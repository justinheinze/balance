"use client";
import Papa from "papaparse";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { FIELDS, type Target } from "@/core/import-fields";
import { saveFormat, type SaveFormatState } from "./actions";

const DATE_FORMATS = ["MM/DD/YYYY", "M/D/YYYY", "YYYY-MM-DD", "DD/MM/YYYY", "D/M/YYYY"];
const TENDER_LABELS: Record<string, string> = { card: "Card", cash: "Cash", check: "Check", transfer: "Bank transfer", gift_card: "Gift card", other: "Other" };

export interface FormatInitial {
  name: string;
  target: Target;
  cols: Record<string, string>;
  dateFormat: string;
  decimal: string;
  amountSign: string;
  accountId: string;
  tenderValues: Record<string, string>;
  defaultTender: string;
  destinationAccountId?: string;
}

export function FormatEditor({ businessId, formatId, initial, accounts, tenders, show }: {
  businessId: string;
  formatId: string;
  initial: FormatInitial;
  accounts: { id: string; label: string }[];
  tenders: string[];
  show: Record<"giftCards" | "packages" | "retail" | "salesTax", boolean>;
}) {
  const router = useRouter();
  const { target } = initial;
  const [name, setName] = useState(initial.name);
  const [cols, setCols] = useState(initial.cols);
  const [dateFormat, setDateFormat] = useState(initial.dateFormat);
  const [decimal, setDecimal] = useState(initial.decimal);
  const [amountSign, setAmountSign] = useState(initial.amountSign);
  const [accountId, setAccountId] = useState(initial.accountId || accounts[0]?.id || "");
  const [tenderValues, setTenderValues] = useState(initial.tenderValues);
  const [fileHeaders, setFileHeaders] = useState<string[]>([]);
  const [fileTenders, setFileTenders] = useState<string[]>([]);
  const [fileNote, setFileNote] = useState("");
  const [state, setState] = useState<SaveFormatState>({});
  const [confirmed, setConfirmed] = useState(false);
  const [pending, start] = useTransition();

  // A field stays listed while the format uses it, even if onboarding answers now hide it.
  const fields = FIELDS[target].filter((f) => !f.only || show[f.only] || initial.cols[f.key]);
  const headers = useMemo(() => [...new Set([...Object.values(initial.cols), ...fileHeaders])], [initial.cols, fileHeaders]);
  const tenderWords = [...new Set([...Object.keys(tenderValues), ...fileTenders])];
  const changed = () => { setState({}); setConfirmed(false); };

  function chooseFile(f: File | null) {
    setFileNote("");
    if (!f) return;
    Papa.parse<Record<string, string>>(f, {
      header: true, skipEmptyLines: "greedy", preview: 500,
      complete: (res) => {
        const hs = (res.meta.fields ?? []).filter(Boolean);
        if (hs.length === 0) return setFileNote("That file has no header row.");
        setFileHeaders(hs);
        const missing = Object.values(cols).filter((c) => c && !hs.includes(c));
        if (cols.tender) setFileTenders([...new Set(res.data.map((r) => (r[cols.tender!] ?? "").trim()).filter(Boolean))].slice(0, 30));
        setFileNote(missing.length
          ? `This file doesn't have ${missing.map((c) => `“${c}”`).join(", ")}. Choose the columns it uses instead.`
          : "Every column this format reads is in the file. Its other columns are now in the lists below.");
      },
      error: () => setFileNote("That file couldn't be read as CSV."),
    });
  }

  function settings() {
    const columns: Record<string, unknown> = {};
    const lines: Record<string, string> = {};
    for (const f of fields) {
      const v = cols[f.key];
      if (!v) continue;
      if (f.key.startsWith("lines.")) lines[f.key.slice(6)] = v;
      else columns[f.key] = v;
    }
    if (target === "payments") {
      const tv = Object.fromEntries(Object.entries(tenderValues).filter(([, t]) => t));
      return { target, dateFormat, decimalSeparator: decimal, columns: { ...columns, lines }, tenderValues: tv, defaultTender: initial.defaultTender };
    }
    if (target === "payouts") {
      return { target, dateFormat, decimalSeparator: decimal, columns, ...(initial.destinationAccountId ? { destinationAccountId: initial.destinationAccountId } : {}) };
    }
    return { target, dateFormat, decimalSeparator: decimal, columns, amountSign, accountId };
  }

  function problem(): string | null {
    const missing = fields.filter((f) => f.required && !cols[f.key]).map((f) => f.label);
    if (missing.length) return `Choose a column for: ${missing.join(", ")}.`;
    if (target === "payments" && !fields.some((f) => f.key.startsWith("lines.") && cols[f.key])) return "Choose at least one amount column (service, product, tip…).";
    if (target === "bank_transactions" && !cols.amount && !(cols.debit && cols.credit)) return "Choose either the amount column, or both the money out and money in columns.";
    if (target === "bank_transactions" && cols.amount && (cols.debit || cols.credit)) return "Choose either one amount column or the money out and money in pair, not both.";
    if (!name.trim()) return "Give this format a name.";
    return null;
  }

  function save() {
    const p = problem();
    if (p) return setState({ error: p });
    start(async () => {
      const res = await saveFormat(businessId, formatId, { name, settings: settings(), confirmed });
      setState(res);
      if (res.saved) router.push(`/b/${businessId}/import?formatSaved=1`);
    });
  }

  return (
    <>
      <section className="card">
        <label htmlFor="name">Name</label>
        <input id="name" value={name} maxLength={80} onChange={(e) => { setName(e.target.value); changed(); }} />
        {target === "bank_transactions" && (
          <>
            <label htmlFor="account">Account this statement is for</label>
            <select id="account" value={accountId} onChange={(e) => { setAccountId(e.target.value); changed(); }}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </>
        )}
        <label htmlFor="sample">A recent file in this format (optional)</label>
        <input id="sample" type="file" accept=".csv,text/csv" onChange={(e) => chooseFile(e.target.files?.[0] ?? null)} />
        <p className="hint">Add one if the export's columns changed, so you can pick the new ones. Nothing is imported from it.</p>
        {fileNote && <p className="notice" role="status">{fileNote}</p>}
      </section>

      <section className="card">
        <h2>Which column is which?</h2>
        {fields.map((f) => (
          <div key={f.key}>
            <label htmlFor={`col-${f.key}`}>{f.label}{f.required && " (required)"}</label>
            <select id={`col-${f.key}`} value={cols[f.key] ?? ""} onChange={(e) => { setCols({ ...cols, [f.key]: e.target.value }); changed(); }}>
              <option value="">Not in this file</option>
              {headers.map((h) => <option key={h} value={h}>{h}</option>)}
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

      {target === "payments" && cols.tender && tenderWords.length > 0 && (
        <section className="card">
          <h2>Payment methods</h2>
          <p className="hint">What each word in the payment method column means. Words not listed are read as card.</p>
          {tenderWords.map((v) => (
            <div className="row" key={v}>
              <label htmlFor={`tender-${v}`}>“{v}” means</label>
              <select id={`tender-${v}`} value={tenderValues[v] ?? ""} onChange={(e) => { setTenderValues({ ...tenderValues, [v]: e.target.value }); changed(); }}>
                <option value="">Card (not set)</option>
                {tenders.map((t) => <option key={t} value={t}>{TENDER_LABELS[t] ?? t}</option>)}
              </select>
            </div>
          ))}
        </section>
      )}

      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.risk && (
        <>
          <p className="notice" role="alert">{state.risk} Only import files you haven't imported before with it.</p>
          <div className="options">
            <label className="choice">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I understand, save it anyway
            </label>
          </div>
        </>
      )}
      <button className="primary" type="button" disabled={pending || (!!state.risk && !confirmed)} onClick={save}>
        {pending ? "Saving…" : "Save changes"}
      </button>
    </>
  );
}
