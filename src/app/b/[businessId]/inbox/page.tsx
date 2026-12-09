import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, Check, CheckCheck, CircleAlert, Link2, PlugZap, Sparkles, Undo2 } from "lucide-react";
import { listCategories } from "@/core/categories";
import { waitingCount } from "@/core/emailed-receipts";
import { DISMISS_REASONS, loadInbox, recentDismissals, type InboxItem } from "@/core/inbox";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { PageHeader } from "@/components/ui";
import {
  addExpenseFromLine, confirmAllMatches, confirmSuggestedMatch, recordPaymentFromLine, retryConnection, setAside, suggestCategoriesAction, undoSetAside,
} from "./actions";
import { whyUnavailable } from "@/core/assistance";
import { linesWaitingForSuggestions } from "@/core/category-suggestions";
import { aiDeps } from "@/lib/assistance";
import { ANSWER_ORDER, questionFor } from "@/core/needs-you";
import { InboxDeck } from "./InboxDeck";

const DONE: Record<string, string> = {
  expense: "Expense added and matched to its bank line.",
  payment: "Recorded as a client payment and matched.",
  match: "Matched.",
  aside: "Set aside. It's listed at the bottom if you need to undo it.",
  undo: "Back in the inbox.",
  retry: "Everything from that source was read again.",
};

const GROUPS: { title: string; kinds: InboxItem["kind"][] }[] = [
  { title: "Connections", kinds: ["connection_problem", "unreadable"] },
  { title: "Confirm these matches", kinds: ["match_suggestion"] },
  { title: "Spending to sort", kinds: ["money_out"] },
  { title: "Money in to explain", kinds: ["money_in"] },
  { title: "Deposits", kinds: ["deposit_off", "deposit_no_bank_line"] },
  { title: "Check these", kinds: ["source_flag", "uncategorized_expense"] },
];

const OUT_REASONS = ["not_expense", "transfer", "owner_draw"] as const;
const IN_REASONS = ["not_income", "transfer", "owner_draw"] as const;

export default async function Inbox({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const act = can(m.role, "reviewInbox");
  const { inbox, categories, currency, dismissed, canSuggest } = await ledger.tx(m.actor, async (db) => {
    const profile = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS} FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0];
    const { features } = planFor(profile);
    return {
      inbox: await loadInbox(db, businessId, { bank: features.bank, deposits: features.deposits }),
      categories: (await listCategories(db, businessId)).filter((c) => c.type === "expense"),
      currency: (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0].currency as string,
      dismissed: await recentDismissals(db, businessId),
      // Offer the category helper when it's on, has a key, and there's spending it hasn't looked at.
      canSuggest: act && features.bank && !(await whyUnavailable(db, aiDeps().adapters, businessId, "categories", "choose"))
        ? await linesWaitingForSuggestions(db, businessId) : 0,
    };
  });
  const money = (v: number) => formatMoney(v, currency);
  const base = `/b/${businessId}`;
  const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const matchCount = inbox.counts.match_suggestion ?? 0;

  const aside = (i: InboxItem, reasons: readonly (keyof typeof DISMISS_REASONS)[]) => act && (
    <form action={setAside.bind(null, businessId, i.kind, i.id)} className="aside-form">
      {reasons.length > 1 ? (
        <>
          <select name="reason" aria-label="Why it isn't one" defaultValue={reasons[0]}>
            {reasons.map((r) => <option key={r} value={r}>{DISMISS_REASONS[r]}</option>)}
          </select>
          <button className="small" type="submit">Set aside</button>
        </>
      ) : (
        <><input type="hidden" name="reason" value={reasons[0]} /><button className="small" type="submit">{reasons[0] === "looks_right" ? "Looks right" : "Set aside"}</button></>
      )}
    </form>
  );

  // `at` keeps field ids apart: the desktop list and the phone deck each render every form.
  const body = (i: InboxItem, at: "list" | "deck" = "list") => {
    switch (i.kind) {
      case "connection_problem":
        return <Link className="button small primary" href={`${base}/settings/sources`}><PlugZap size={16} aria-hidden />Open money sources</Link>;
      case "unreadable":
        return (
          <div className="item-actions">
            {act && i.connectionId && <form action={retryConnection.bind(null, businessId, i.connectionId)}><button className="small" type="submit">Try again</button></form>}
            {aside(i, ["not_needed"])}
          </div>
        );
      case "source_flag":
        return <div className="item-actions">{i.href && <Link className="button small" href={`${base}/${i.href}`}>Open it</Link>}{aside(i, ["looks_right"])}</div>;
      case "deposit_off":
        return <div className="item-actions"><Link className="button small" href={`${base}/deposits/${i.id}`}>Open deposit</Link>{aside(i, ["looks_right"])}</div>;
      case "deposit_no_bank_line":
        return <div className="item-actions"><Link className="button small" href={`${base}/deposits/${i.id}`}>Open deposit</Link>{aside(i, ["not_needed"])}</div>;
      case "match_suggestion":
        return (
          <div className="item-actions">
            {at === "list" && <span className="hint"><Link2 size={14} aria-hidden /> {i.target.label}</span>}
            {act && <form action={confirmSuggestedMatch.bind(null, businessId, i.id, i.target.type, i.target.id, "inbox")}><button className="small primary" type="submit">{at === "deck" ? "Yes, same one" : <><Check size={16} aria-hidden />Confirm</>}</button></form>}
            <Link className="button small" href={`${base}/bank?month=${i.when.slice(0, 7)}`}>{at === "deck" ? "No" : "Not this"}</Link>
          </div>
        );
      case "money_out":
        return act ? (
          <div className="sort-out">
            {/* Keyed by the suggestion so a new suggestion replaces the preselected category after the page refreshes. */}
            <form action={addExpenseFromLine.bind(null, businessId, i.id)} className="sort-form"
              key={i.suggestion?.categoryId ?? i.aiSuggestion?.categoryId ?? "none"}>
              <div className="row">
                <div>
                  <label htmlFor={`${at}-cat-${i.id}`}>Category</label>
                  <select id={`${at}-cat-${i.id}`} name="categoryId" required defaultValue={i.suggestion?.categoryId ?? i.aiSuggestion?.categoryId ?? ""}>
                    <option value="" disabled>Choose…</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {i.suggestion && <p className="hint">Suggested by your rule: {i.suggestion.ruleName}</p>}
                  {i.aiSuggestion && (
                    <p className="hint"><Sparkles size={14} aria-hidden /> {i.aiSuggestion.confidence >= 0.7 ? "Suggested by the category helper" : "The category helper's guess. Check it"}</p>
                  )}
                </div>
                <div>
                  <label htmlFor={`${at}-vendor-${i.id}`}>Vendor</label>
                  <input id={`${at}-vendor-${i.id}`} name="vendorName" defaultValue={i.vendorName} maxLength={120} />
                  {i.suggestion?.vendorPartyId && <input type="hidden" name="vendorPartyId" value={i.suggestion.vendorPartyId} />}
                </div>
              </div>
              {!i.suggestion && i.phrase && (
                <div className="remember">
                  <label className="choice"><input type="checkbox" name="remember" /> Remember this for descriptions containing</label>
                  <input name="phrase" defaultValue={i.phrase} maxLength={80} aria-label="Words to look for" />
                  <label className="choice"><input type="checkbox" name="autoApply" /> Add these automatically, without asking</label>
                </div>
              )}
              <button className="small primary" type="submit">Add expense</button>
            </form>
            {aside(i, OUT_REASONS)}
          </div>
        ) : null;
      case "money_in":
        return act ? (
          <div className="item-actions">
            <form action={recordPaymentFromLine.bind(null, businessId, i.id)}><button className="small primary" type="submit">Client payment by transfer</button></form>
            {aside(i, IN_REASONS)}
          </div>
        ) : null;
      case "uncategorized_expense":
        return <Link className="button small" href={`${base}/expenses/${i.id}`}>Pick a category</Link>;
    }
  };

  const amountOf = (i: InboxItem) =>
    "amountMinor" in i ? i.amountMinor : i.kind === "deposit_off" ? i.differenceMinor : null;
  const icon = (i: InboxItem) =>
    i.kind === "money_out" ? <ArrowUpRight size={18} aria-hidden /> : i.kind === "money_in" ? <ArrowDownLeft size={18} aria-hidden /> : <CircleAlert size={18} aria-hidden />;

  // Phones and tablets: every item in answering order, each put as a question with its own form.
  const deck = ANSWER_ORDER.flatMap((k) => inbox.items.filter((i) => i.kind === k)).map((i) => ({
    key: `${i.kind}:${i.id}`,
    node: (
      <article className="deck-card">
        <h2 className="say">{questionFor(i, (v) => money(Math.abs(v)))}</h2>
        <p className="hint">{"when" in i && `${day(i.when)}, `}{i.detail}</p>
        {body(i, "deck")}
      </article>
    ),
  }));

  const emailed = can(m.role, "viewReports") ? await ledger.tx(m.actor, (db) => waitingCount(db, businessId)) : 0;
  return (
    <>
      {q.done && <p className="notice ok" role="status">{q.done === "matches" ? `Confirmed ${q.n ?? 0} match${q.n === "1" ? "" : "es"}.`
        : q.done === "suggested" ? (q.n === "0" ? "No confident suggestions this time. Choose those categories yourself." : `Suggested a category for ${q.n} line${q.n === "1" ? "" : "s"}. Check each one, then add the expense.`)
        : DONE[q.done]}</p>}
      {q.error && <p className="error" role="alert">{q.error}</p>}
      <PageHeader
        title="Inbox"
        description="Everything that needs a person: matches to confirm, spending to sort, and anything a source couldn't add."
        actions={act && matchCount > 1 && (
          <form action={confirmAllMatches.bind(null, businessId)}><button className="primary inbox-all" type="submit"><CheckCheck size={18} aria-hidden />Confirm all {matchCount} matches</button></form>
        )}
      />
      {emailed > 0 && (
        <p className="notice ok"><Link href={`/b/${businessId}/expenses/emailed`}>{emailed === 1 ? "1 receipt came by email" : `${emailed} receipts came by email`}</Link> and {emailed === 1 ? "needs" : "need"} an expense.</p>
      )}
      {inbox.items.length === 0 && emailed === 0 && (
        <section className="card"><p className="empty"><Check size={20} aria-hidden /> Nothing needs you right now.</p></section>
      )}
      <InboxDeck items={deck} />
      {GROUPS.map((g) => {
        const items = inbox.items.filter((i) => g.kinds.includes(i.kind));
        if (items.length === 0) return null;
        return (
          <section className="card inbox-group wide-shell-only" key={g.title}>
            <h2>{g.title} <span className="badge">{items.length}</span></h2>
            {g.kinds.includes("money_out") && canSuggest > 0 && (
              <form action={suggestCategoriesAction.bind(null, businessId)} className="item-actions">
                <button className="small" type="submit"><Sparkles size={16} aria-hidden />Suggest categories for {Math.min(canSuggest, 40)} line{canSuggest === 1 ? "" : "s"}</button>
              </form>
            )}
            <ul className="inbox-items">
              {items.map((i) => {
                const amount = amountOf(i);
                return (
                  <li key={`${i.kind}:${i.id}`} className="inbox-item">
                    <div className="item-head">
                      {icon(i)}
                      <div className="grow">
                        <strong>{i.title}</strong>
                        <p className="hint">{"when" in i && <span className="nowrap">{day(i.when)} · </span>}{i.detail}</p>
                      </div>
                      {amount !== null && <span className="num amount">{money(amount)}</span>}
                    </div>
                    {body(i)}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {dismissed.length > 0 && (
        <details className="deck-aside phone-shell-only">
          <summary>Recently set aside ({dismissed.length})</summary>
          {dismissed.map((d) => (
            <div className="day-row" key={d.id}>
              <span className="day-main">
                <span className="day-title">{d.label}</span>
                <span className="day-sub"><span className="day-sub-text">{day(d.day)}, {DISMISS_REASONS[d.reason]}{d.amountMinor !== null && `, ${money(d.amountMinor)}`}</span></span>
              </span>
              {act && <form action={undoSetAside.bind(null, businessId, d.id)}><button className="link" type="submit">Undo</button></form>}
            </div>
          ))}
        </details>
      )}
      {dismissed.length > 0 && (
        <section className="card wide-shell-only">
          <h2>Recently set aside</h2>
          <table>
            <tbody>
              {dismissed.map((d) => (
                <tr key={d.id}>
                  <td className="nowrap">{day(d.day)}</td>
                  <td>{d.label}<span className="hint block">{DISMISS_REASONS[d.reason]}</span></td>
                  <td className="num">{d.amountMinor !== null ? money(d.amountMinor) : ""}</td>
                  <td className="num">{act && <form action={undoSetAside.bind(null, businessId, d.id)}><button className="link" type="submit"><Undo2 size={16} aria-hidden />Undo</button></form>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
