import { IntentLink as Link } from "@/components/IntentLink";
import { Check, Link2, PlugZap, Sparkles } from "lucide-react";
import { DISMISS_REASONS, type InboxItem } from "@/core/inbox";
import type { Category } from "@/core/categories";
import { addExpenseFromLine, confirmSuggestedMatch, recordPaymentFromLine, retryConnection, setAside } from "./actions";

const OUT_REASONS = ["not_expense", "transfer", "owner_draw"] as const;
const IN_REASONS = ["not_income", "transfer", "owner_draw"] as const;

/**
 * The ways to answer one inbox item: its buttons and, for spending, the
 * category form. Used by the Inbox page (as a list or one at a time
 * in Review) and by the swipeable "needs you" cards on Today.
 *
 * `at` keeps field ids apart, since a page can render the same item twice, and
 * says how the buttons read: "list" is the grouped list, "deck" and "today"
 * are the phone cards. Answers given on Today return to Today.
 */
export function InboxAnswer({ item: i, at, businessId, act, categories }: {
  item: InboxItem;
  at: "list" | "deck" | "today";
  businessId: string;
  /** Can this person answer it, or only look. */
  act: boolean;
  /** Expense categories, for sorting spending. */
  categories: Pick<Category, "id" | "name">[];
}) {
  const base = `/b/${businessId}`;
  const card = at !== "list";
  const returnTo = card ? <input type="hidden" name="returnTo" value={at === "today" ? "today" : "review"} /> : null;
  const aside = (reasons: readonly (keyof typeof DISMISS_REASONS)[]) => act && (
    <form action={setAside.bind(null, businessId, i.kind, i.id)} className="aside-form">
      {returnTo}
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

  switch (i.kind) {
    case "connection_problem":
      return <Link className="button small primary" href={`${base}/settings/sources`}><PlugZap size={16} aria-hidden />Open money sources</Link>;
    case "unreadable":
      return (
        <div className="item-actions">
          {act && i.connectionId && <form action={retryConnection.bind(null, businessId, i.connectionId)}>{returnTo}<button className="small" type="submit">Try again</button></form>}
          {aside(["not_needed"])}
        </div>
      );
    case "source_flag":
      return <div className="item-actions">{i.href && <Link className="button small" href={`${base}/${i.href}`}>Open it</Link>}{aside(["looks_right"])}</div>;
    case "deposit_off":
      return <div className="item-actions"><Link className="button small" href={`${base}/deposits/${i.id}`}>Open deposit</Link>{aside(["looks_right"])}</div>;
    case "deposit_no_bank_line":
      return <div className="item-actions"><Link className="button small" href={`${base}/deposits/${i.id}`}>Open deposit</Link>{aside(["not_needed"])}</div>;
    case "match_suggestion":
      return (
        <div className={card ? "item-actions pair" : "item-actions"}>
          {!card && <span className="hint"><Link2 size={14} aria-hidden /> {i.target.label}</span>}
          {card && <Link className="button small" href={`${base}/bank?month=${i.when.slice(0, 7)}`}>No</Link>}
          {act && (
            <form action={confirmSuggestedMatch.bind(null, businessId, i.id, i.target.type, i.target.id, at === "today" ? "today" : card ? "review" : "inbox")}>
              <button className="small primary" type="submit">{card ? "Yes, same one" : <><Check size={16} aria-hidden />Confirm</>}</button>
            </form>
          )}
          {!card && <Link className="button small" href={`${base}/bank?month=${i.when.slice(0, 7)}`}>Not this</Link>}
        </div>
      );
    case "money_out":
      return act ? (
        <div className="sort-out">
          {/* Keyed by the suggestion so a new suggestion replaces the preselected category after the page refreshes. */}
          <form action={addExpenseFromLine.bind(null, businessId, i.id)} className="sort-form"
            key={i.suggestion?.categoryId ?? i.aiSuggestion?.categoryId ?? "none"}>
            {returnTo}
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
            {!i.suggestion && i.phrase && at !== "today" && (
              <div className="remember">
                <label className="choice"><input type="checkbox" name="remember" /> Remember this for descriptions containing</label>
                <input name="phrase" defaultValue={i.phrase} maxLength={80} aria-label="Words to look for" />
                <label className="choice"><input type="checkbox" name="autoApply" /> Add these automatically, without asking</label>
              </div>
            )}
            <button className="small primary" type="submit">Add expense</button>
          </form>
          {aside(OUT_REASONS)}
        </div>
      ) : null;
    case "money_in":
      return act ? (
        <div className="item-actions">
          <form action={recordPaymentFromLine.bind(null, businessId, i.id)}>{returnTo}<button className="small primary" type="submit">Client payment by transfer</button></form>
          {aside(IN_REASONS)}
        </div>
      ) : null;
    case "uncategorized_expense":
      return <Link className="button small" href={`${base}/expenses/${i.id}`}>Pick a category</Link>;
  }
}
