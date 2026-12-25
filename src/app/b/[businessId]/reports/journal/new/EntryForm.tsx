"use client";
import { useActionState, useState } from "react";
import { Plus, X } from "lucide-react";
import type { AccountKind, PostableAccount } from "@/core/journal";
import { formatMoney, parseAmount } from "@/core/money";
import { postEntry, type EntryState } from "../actions";

interface Row { id: number; account: string; debit: string; credit: string; note: string }

const GROUPS: { kind: AccountKind; label: string }[] = [
  { kind: "asset", label: "Assets" }, { kind: "liability", label: "Liabilities" }, { kind: "equity", label: "Equity" },
  { kind: "income", label: "Income" }, { kind: "expense", label: "Expenses" },
];

/** A journal entry: a date, what it's for, and lines whose debits and credits add up to the same amount. */
export function EntryForm({ businessId, accounts, currency, today, opening }: {
  businessId: string; accounts: PostableAccount[]; currency: string; today: string;
  /** Opening balances: one line per bank and card account to start with, and the balancing line works itself out. */
  opening: boolean;
}) {
  const [state, action, pending] = useActionState<EntryState, FormData>(postEntry.bind(null, businessId), {});
  const blank = (id: number, account = ""): Row => ({ id, account, debit: "", credit: "", note: "" });
  const [rows, setRows] = useState<Row[]>(() => {
    const money = opening ? accounts.filter((a) => a.key.startsWith("a:")) : [];
    return money.length > 0 ? money.map((a, i) => blank(i, a.key)) : [blank(0), blank(1)];
  });
  const [nextId, setNextId] = useState(rows.length);
  const [entryOn, setEntryOn] = useState(today);
  const [memo, setMemo] = useState(opening ? "Opening balances" : "");
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const minor = (typed: string): number | null => {
    if (!typed.trim()) return 0;
    try {
      const v = parseAmount(typed.trim(), currency);
      return v < 0 ? null : v;
    } catch {
      return null;
    }
  };
  const debits = rows.reduce((t, r) => t + (minor(r.debit) ?? 0), 0);
  const credits = rows.reduce((t, r) => t + (minor(r.credit) ?? 0), 0);
  const off = debits - credits;
  const money = (v: number) => formatMoney(v, currency);
  // Opening balances never post to themselves: that line is worked out.
  const choices = opening ? accounts.filter((a) => a.key !== "s:opening") : accounts;

  return (
    <form action={action}>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <div className="field-row">
        <div>
          <label htmlFor="entryOn">{opening ? "The day before your books start" : "Date"}</label>
          <input id="entryOn" name="entryOn" type="date" value={entryOn} onChange={(e) => setEntryOn(e.target.value)} required />
        </div>
        <div>
          <label htmlFor="memo">What it&apos;s for</label>
          <input id="memo" name="memo" maxLength={200} value={memo} onChange={(e) => setMemo(e.target.value)} autoComplete="off" required />
        </div>
      </div>
      <input type="hidden" name="lineCount" value={rows.length} />
      {opening && <input type="hidden" name="opening" value="1" />}

      {rows.map((r, i) => (
        <div className="entry-line" key={r.id}>
          <div className="row wide">
            <div>
              <label htmlFor={`acct-${r.id}`}>Account</label>
              <select id={`acct-${r.id}`} name={`line.${i}.account`} value={r.account} onChange={(e) => set(i, { account: e.target.value })}>
                <option value="">Choose an account</option>
                {GROUPS.map((g) => {
                  const list = choices.filter((a) => a.kind === g.kind);
                  return list.length === 0 ? null : (
                    <optgroup key={g.kind} label={g.label}>{list.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}</optgroup>
                  );
                })}
              </select>
            </div>
            <div>
              <label htmlFor={`debit-${r.id}`}>Debit</label>
              <input id={`debit-${r.id}`} name={`line.${i}.debit`} className="num" inputMode="decimal" placeholder="0.00" autoComplete="off"
                value={r.debit} onChange={(e) => set(i, { debit: e.target.value })} aria-invalid={minor(r.debit) === null} />
            </div>
            <div>
              <label htmlFor={`credit-${r.id}`}>Credit</label>
              <input id={`credit-${r.id}`} name={`line.${i}.credit`} className="num" inputMode="decimal" placeholder="0.00" autoComplete="off"
                value={r.credit} onChange={(e) => set(i, { credit: e.target.value })} aria-invalid={minor(r.credit) === null} />
            </div>
            <button type="button" className="remove" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} disabled={rows.length <= 1} aria-label={`Remove line ${i + 1}`}>
              <X size={20} aria-hidden />
            </button>
          </div>
          <div className="sub">
            <input name={`line.${i}.note`} aria-label={`Note for line ${i + 1} (optional)`} placeholder="Note (optional)" maxLength={140} autoComplete="off"
              value={r.note} onChange={(e) => set(i, { note: e.target.value })} />
          </div>
        </div>
      ))}
      <div className="add-row">
        <button type="button" onClick={() => { setRows((rs) => [...rs, blank(nextId)]); setNextId((n) => n + 1); }} disabled={rows.length >= 99}>
          <Plus size={18} aria-hidden /> Add a line
        </button>
      </div>

      <div className="total" aria-live="polite">
        <span>Debits {money(debits)} · Credits {money(credits)}</span>
        <span>
          {opening
            ? `Opening balances: ${money(Math.abs(off))}${off === 0 ? "" : off > 0 ? " credit" : " debit"}`
            : off === 0 ? (debits === 0 ? "Nothing entered yet" : "Balanced") : `Off by ${money(Math.abs(off))}`}
        </span>
      </div>
      {opening
        ? <p className="hint">The difference between what the accounts held and what was owed goes to Opening balances by itself.</p>
        : <p className="hint">An entry posts when its debits and credits add up to the same amount. It can be voided later, not edited.</p>}
      <div className="submit-bar"><button className="primary" type="submit" disabled={pending}>{pending ? "Posting…" : "Post entry"}</button></div>
    </form>
  );
}
