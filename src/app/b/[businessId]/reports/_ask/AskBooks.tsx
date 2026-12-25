"use client";
import { useActionState } from "react";
import { CircleCheck, Sparkles, TriangleAlert } from "lucide-react";
import type { AskSource } from "@/core/ask";
import { ask, type AskState } from "./actions";

export function AskBooks({ businessId }: { businessId: string }) {
  const [state, action, pending] = useActionState(ask.bind(null, businessId), {} as AskState);
  const r = state.result;
  return (
    <section className="card">
      <h2>Ask about your books</h2>
      <form action={action}>
        <label htmlFor="question">Your question</label>
        <input id="question" name="question" maxLength={500} required defaultValue={state.question}
          placeholder="e.g. What did we spend on supplies last month?" />
        <p className="hint">Answers come from your reports, with the rows behind them. Client names are swapped for codes before anything is sent.</p>
        <button className="primary" type="submit" disabled={pending}><Sparkles size={18} aria-hidden />{pending ? "Looking it up…" : "Ask"}</button>
      </form>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {r?.kind === "answer" && (
        <div className="notice" role="status">
          <p>{r.answer}</p>
          <p className="hint"><CircleCheck size={14} aria-hidden /> Every amount was checked against the rows below.</p>
        </div>
      )}
      {r?.kind === "unchecked" && (
        <p className="error" role="alert">
          <TriangleAlert size={16} aria-hidden /> The answer had {r.unmatched.length === 1 ? "an amount" : "amounts"} ({r.unmatched.join(", ")}) that two pans
          couldn&apos;t find in your reports, so it isn&apos;t shown. Here are the rows it looked at.
        </p>
      )}
      {(r?.kind === "preparer" || r?.kind === "no_data") && <p className="notice" role="status">{r.message}</p>}
      {(r?.kind === "answer" || r?.kind === "unchecked") && r.sources.map((s, i) => <Source key={i} s={s} />)}
    </section>
  );
}

function Source({ s }: { s: AskSource }) {
  const args = Object.entries(s.args).map(([k, v]) => `${k} ${String(v)}`).join(", ");
  return (
    <details style={{ marginTop: 12 }}>
      <summary>{s.title}{args && ` (${args})`}</summary>
      <Data value={s.data} />
    </details>
  );
}

const label = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Shows a report result: lists of rows as tables, everything else as labeled values. */
function Data({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    if (value.length === 0) return <p className="hint">None.</p>;
    if (value.every((v) => v && typeof v === "object" && !Array.isArray(v))) {
      const cols = [...new Set(value.flatMap((v) => Object.keys(v as object)))]
        .filter((c) => value.some((v) => { const x = (v as Record<string, unknown>)[c]; return x === null || typeof x !== "object"; }));
      return (
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead><tr>{cols.map((c) => <th key={c}>{label(c)}</th>)}</tr></thead>
            <tbody>
              {value.slice(0, 200).map((row, i) => (
                <tr key={i}>{cols.map((c) => { const x = (row as Record<string, unknown>)[c]; return <td key={c}>{x === null || x === undefined ? "" : String(x)}</td>; })}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return <p>{value.map(String).join(", ")}</p>;
  }
  if (value && typeof value === "object") {
    return (
      <dl>
        {Object.entries(value).map(([k, v]) => (
          <div key={k}>
            <dt className="hint">{label(k)}</dt>
            <dd>{v !== null && typeof v === "object" ? <Data value={v} /> : String(v ?? "")}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return <p>{String(value ?? "")}</p>;
}
