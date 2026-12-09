"use client";
import { useState, useTransition } from "react";
import { formatMoney } from "@/core/money";
import { importStoreMonth, previewStoreMonth, type StoreMonthState } from "./actions";

const RATES: [number, string][] = [
  [1500, "15%, small business program or a subscription past its first year"],
  [3000, "30%, the standard rate"],
];

export function StoreMonthImport({ businessId, currency, stores, commissionBps, fileTypes, waiting }: {
  businessId: string;
  currency: string;
  stores: { key: string; label: string; asks: ("commission" | "depositDate")[]; reseller: boolean }[];
  /** The rate from onboarding or the last import, if known. */
  commissionBps: number | null;
  fileTypes: string[];
  /** Months the automatic feed downloaded that need only the payments file. */
  waiting: { id: string; adapterKey: string; label: string; waitingFor: string }[];
}) {
  const [finishing, setFinishing] = useState(waiting[0]?.id ?? "");
  const [store, setStore] = useState(waiting[0]?.adapterKey ?? stores[0]?.key ?? "");
  const [files, setFiles] = useState<File[]>([]);
  const [rate, setRate] = useState(commissionBps ?? 1500);
  const [depositOn, setDepositOn] = useState("");
  const [state, setState] = useState<StoreMonthState>({});
  const [pending, start] = useTransition();
  const money = (v: number) => formatMoney(v, currency);
  const picked = stores.find((s) => s.key === store);
  const asks = picked?.asks ?? ["commission", "depositDate"];
  const reseller = picked?.reseller ?? false;

  function form() {
    const f = new FormData();
    for (const file of files) f.append("files", file);
    f.set("adapterKey", store);
    if (asks.includes("commission")) f.set("commissionBps", String(rate));
    if (asks.includes("depositDate")) f.set("depositOn", depositOn);
    if (finishing) f.set("waiting", finishing);
    return f;
  }
  const changed = () => setState({});

  return (
    <section className="card">
      <h2>{reseller ? "Bring in a payout report" : "Bring in a month"}</h2>
      {waiting.length > 0 && (
        <fieldset>
          <legend>Months waiting for the payments file</legend>
          {waiting.map((w) => (
            <label key={w.id} className="choice">
              <input type="radio" name="waiting" checked={finishing === w.id} onChange={() => { setFinishing(w.id); setStore(w.adapterKey); changed(); }} />
              {" "}{w.label}. <span className="hint">{w.waitingFor}</span>
            </label>
          ))}
          <label className="choice">
            <input type="radio" name="waiting" checked={finishing === ""} onChange={() => { setFinishing(""); changed(); }} /> A different month
          </label>
        </fieldset>
      )}
      {stores.length > 1 && !finishing && (
        <label>
          Where it&apos;s from
          <select value={store} onChange={(e) => { setStore(e.target.value); changed(); }}>
            {stores.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
      )}
      <label>
        {finishing ? "The payments file" : reseller ? "The report" : <>The month&apos;s files</>}
        <input type="file" multiple accept={fileTypes.join(",")} onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); changed(); }} />
        <span className="hint">
          {finishing
            ? "Add only that month's payments file (financial_report.csv). The report itself was already downloaded."
            : reseller
              ? "Add the report as you downloaded it (CSV). It can cover any dates."
              : "Add the financial reports and the payments file together. Zipped and .gz downloads are fine."}
        </span>
      </label>
      {asks.includes("commission") && <fieldset>
        <legend>The store&apos;s commission</legend>
        {RATES.map(([bps, label]) => (
          <label key={bps} className="choice">
            <input type="radio" name="commissionBps" checked={rate === bps} onChange={() => { setRate(bps); changed(); }} /> {label}
          </label>
        ))}
        <span className="hint">It&apos;s used to split the tax the store collected from its commission. You can change it for any month.</span>
      </fieldset>}
      {asks.includes("depositDate") && <label>
        Date the deposit reached your bank
        <input type="date" value={depositOn} onChange={(e) => { setDepositOn(e.target.value); changed(); }} />
      </label>}
      <div className="actions">
        <button type="button" disabled={pending || files.length === 0} onClick={() => start(async () => setState(await previewStoreMonth(businessId, form())))}>
          {pending && !state.preview ? "Reading…" : reseller ? "Check the report" : "Check the month"}
        </button>
        {state.preview && (
          <button type="button" className="primary" disabled={pending} onClick={() => start(async () => setState(await importStoreMonth(businessId, form())))}>
            {pending ? "Recording…" : reseller ? "Record it" : "Record this month"}
          </button>
        )}
      </div>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.summary && (
        <div className="preview">
          <table>
            <tbody>
              {state.summary.from && <tr><th scope="row">Sales dated</th><td className="num">{state.summary.from === state.summary.to ? state.summary.from : `${state.summary.from} to ${state.summary.to}`}</td></tr>}
              <tr><th scope="row">Sales ({state.summary.sales}), what buyers paid</th><td className="num">{money(state.summary.salesMinor)}</td></tr>
              {state.summary.refundsMinor !== 0 && <tr><th scope="row">Refunds</th><td className="num">−{money(state.summary.refundsMinor)}</td></tr>}
              {state.summary.taxMinor !== 0 && <tr><th scope="row">Sales tax {picked?.label ?? "the marketplace"} collected and paid</th><td className="num">−{money(state.summary.taxMinor)}</td></tr>}
              <tr><th scope="row">{picked?.label ?? "Marketplace"} fees</th><td className="num">−{money(state.summary.feesMinor)}</td></tr>
              {state.summary.labelsMinor !== 0 && <tr><th scope="row">Shipping labels and discounts</th><td className="num">−{money(state.summary.labelsMinor)}</td></tr>}
              <tr><th scope="row">Payouts to your bank ({state.summary.payouts})</th><td className="num">{money(state.summary.payoutsMinor)}</td></tr>
            </tbody>
          </table>
          {state.summary.payouts === 0 && <p className="hint">This report lists no payouts. When money from {picked?.label ?? "the marketplace"} reaches your bank, mark that bank line as a transfer from your {picked?.label ?? "marketplace"} balance.</p>}
        </div>
      )}
      {state.preview?.length === 0 && !state.summary && (
        <p className="notice">Nothing in this report has been paid out yet. Its sales are recorded now, and linked to the payout when you bring in the report that has it.</p>
      )}
      {state.preview?.map((d) => (
        <div key={`${d.arrivalOn}-${d.depositMinor}`} className="preview">
          <table>
            <tbody>
              <tr><th scope="row">Sales ({d.sales} {reseller ? "sale" : "product"}{d.sales === 1 ? "" : "s"}), what customers paid</th><td className="num">{money(d.salesMinor)}</td></tr>
              {d.refundsMinor !== 0 && <tr><th scope="row">Returns</th><td className="num">−{money(d.refundsMinor)}</td></tr>}
              {(!reseller || d.commissionMinor !== 0) && <tr><th scope="row">Store commission</th><td className="num">−{money(d.commissionMinor)}</td></tr>}
              {d.storeTaxMinor !== 0 && <tr><th scope="row">Tax {reseller ? picked?.label ?? "the reseller" : "the store"} collected and paid</th><td className="num">−{money(d.storeTaxMinor)}</td></tr>}
              {d.otherFeesMinor !== 0 && <tr><th scope="row">{reseller ? `${picked?.label ?? "The reseller"}'s fees` : "Other amounts the store kept"}</th><td className="num">−{money(d.otherFeesMinor)}</td></tr>}
              <tr><th scope="row">Deposit on {d.arrivalOn}</th><td className="num"><strong>{money(d.depositMinor)}</strong></td></tr>
            </tbody>
          </table>
          {d.review && <p className="notice">{d.review}</p>}
        </div>
      ))}
      {state.outcome && (
        <p className="notice ok" role="status">
          {state.outcome.added > 0
            ? reseller ? "Recorded. Its payouts are under Deposits, ready to match to the bank." : "Month recorded. Its deposit is under Deposits, ready to match to the bank."
            : reseller ? "This report was already in your books, so nothing was added." : "This month was already in your books, so nothing was added."}
          {(state.outcome.itemsLinked ?? 0) > 0 && <> {state.outcome.itemsLinked} sale{state.outcome.itemsLinked === 1 ? " was" : "s were"} matched to items by their code.</>}
          {state.outcome.problems.length > 0 && <> Some of it couldn&apos;t be recorded: {state.outcome.problems.map((p) => p.error).join("; ")}</>}
        </p>
      )}
    </section>
  );
}
