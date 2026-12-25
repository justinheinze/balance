import { IntentLink as Link } from "@/components/IntentLink";
import { notFound } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, Check, CheckCheck, CircleAlert, Sparkles, Undo2 } from "lucide-react";
import { atOnce } from "@/core/ahead";
import { listCategories } from "@/core/categories";
import { waitingCount } from "@/core/emailed-receipts";
import { DISMISS_REASONS, loadInbox, recentDismissals, type InboxItem } from "@/core/inbox";
import { formatMoney } from "@/core/money";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { PageHeader } from "@/components/ui";
import {
  confirmAllMatches, suggestCategoriesAction, undoSetAside,
} from "./actions";
import { whyUnavailable } from "@/core/assistance";
import { linesWaitingForSuggestions } from "@/core/category-suggestions";
import { aiDeps } from "@/lib/assistance";
import { ANSWER_ORDER, INBOX_GROUPS, questionFor } from "@/core/needs-you";
import { InboxDeck } from "./InboxDeck";
import { InboxAnswer } from "./InboxAnswer";

const DONE: Record<string, string> = {
  expense: "Expense added and matched to its bank line.",
  payment: "Recorded as a client payment and matched.",
  match: "Matched.",
  aside: "Set aside. It's listed at the bottom if you need to undo it.",
  undo: "Back in the inbox.",
  retry: "Everything from that source was read again.",
};

export default async function Inbox({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const act = can(m.role, "reviewInbox");
  const { inbox, categories, currency, dismissed, canSuggest, emailed } = await keptRead(m, "/inbox#1", [await params, await searchParams], async (db) => {
    const profile = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS} FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0];
    const { features } = planFor(profile);
    // None of these needs another's answer, so they share a trip to the database (atOnce).
    const [inbox, categories, currency, dismissed, canSuggest, emailed] = await atOnce(db, [
      () => loadInbox(db, businessId, { bank: features.bank, deposits: features.deposits }),
      async () => (await listCategories(db, businessId)).filter((c) => c.type === "expense"),
      async () => (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0].currency as string,
      () => recentDismissals(db, businessId),
      // Offer the category helper when it's on, has a key, and there's spending it hasn't looked at.
      async () => act && features.bank && !(await whyUnavailable(db, aiDeps().adapters, businessId, "categories", "choose"))
        ? linesWaitingForSuggestions(db, businessId) : 0,
      () => waitingCount(db, businessId),
    ]);
    return { inbox, categories, currency, dismissed, canSuggest, emailed };
  });
  const money = (v: number) => formatMoney(v, currency);
  const base = `/b/${businessId}`;
  const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const reviewing = q.view === "review";
  const matches = inbox.items.flatMap((item) => item.kind === "match_suggestion"
    ? [`${item.id}:${item.target.type}:${item.target.id}`] : []);

  const answer = { businessId, act, categories };
  const body = (i: InboxItem, at: "list" | "deck" = "list") => <InboxAnswer item={i} at={at} {...answer} />;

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

  return (
    <>
      {q.done && <p className="notice ok" role="status">{q.done === "matches" ? `Confirmed ${q.n ?? 0} match${q.n === "1" ? "" : "es"}.`
        : q.done === "suggested" ? (q.n === "0" ? "No confident suggestions this time. Choose those categories yourself." : `Suggested a category for ${q.n} line${q.n === "1" ? "" : "s"}. Check each one, then add the expense.`)
        : DONE[q.done]}</p>}
      {q.error && <p className="error" role="alert">{q.error}</p>}
      <PageHeader
        title="Inbox"
        description="Everything that needs a person: matches to confirm, spending to sort, and anything a source couldn't add."
      />
      {inbox.items.length > 0 && (
        <nav className="seg phone-shell-only" aria-label="Inbox view">
          <Link href={`${base}/inbox`} aria-current={!reviewing}>All items ({inbox.items.length})</Link>
          <Link href={`${base}/inbox?view=review`} aria-current={reviewing}>Review</Link>
        </nav>
      )}
      {emailed > 0 && (
        <p className="notice ok"><Link href={`/b/${businessId}/expenses/emailed`}>{emailed === 1 ? "1 receipt came by email" : `${emailed} receipts came by email`}</Link> and {emailed === 1 ? "needs" : "need"} an expense.</p>
      )}
      {inbox.items.length === 0 && emailed === 0 && (
        <section className="card"><p className="empty"><Check size={20} aria-hidden /> Nothing needs you right now.</p></section>
      )}
      {reviewing && <InboxDeck items={deck} />}
      {INBOX_GROUPS.map((g) => {
        const items = inbox.items.filter((i) => g.kinds.includes(i.kind));
        if (items.length === 0) return null;
        return (
          <section className={reviewing ? "card inbox-group wide-shell-only" : "card inbox-group"} key={g.title}>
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
                        <strong>{i.kind === "money_out" && i.vendorName ? i.vendorName : i.title}</strong>
                        <p className="hint">{"when" in i && <span className="nowrap">{day(i.when)} · </span>}{i.detail}</p>
                      </div>
                      {amount !== null && <span className="num amount">{money(amount)}</span>}
                    </div>
                    {i.kind === "money_out" && act ? (
                      <details><summary>Sort spending</summary>{body(i)}</details>
                    ) : body(i)}
                  </li>
                );
              })}
            </ul>
            {act && g.kinds.includes("match_suggestion") && matches.length > 1 && (
              <form className="match-confirm" action={confirmAllMatches.bind(null, businessId, matches)}>
                <button type="submit"><CheckCheck size={18} aria-hidden />Confirm all {matches.length} matches above</button>
              </form>
            )}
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
