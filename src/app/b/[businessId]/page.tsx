import { IntentLink as Link } from "@/components/IntentLink";
import { redirect } from "next/navigation";
import { loadInbox, type InboxItem } from "@/core/inbox";
import { ANSWER_ORDER, firstToAnswer, inboxSummary, questionFor } from "@/core/needs-you";
import { atOnce } from "@/core/ahead";
import { listCategories } from "@/core/categories";
import { formatMoney } from "@/core/money";
import { InboxAnswer } from "./inbox/InboxAnswer";
import { NeedsDeck } from "./NeedsDeck";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { keptScreen, requireMembership } from "@/lib/session";
import { planFor, PROFILE_SOURCE_COLUMNS } from "@/lib/sources";
import { ChevronRight, Plus } from "lucide-react";
import { Initials, Money, Stat } from "@/components/ui";
import { DateTime } from "luxon";
import { appToday } from "@/core/app-today";
import { getAdapter } from "@/adapters/registry";
import { AppToday } from "./AppToday";
import { moneyOwed } from "@/core/invoices";
import { OwedLink } from "./invoices/OwedLink";

export default async function Today({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { businessId } = await params;
  const justFilled = (await searchParams).sample === "1";
  const m = await requireMembership(businessId);
  // The accountant's home is Reports.
  if (m.role === "accountant") redirect(`/b/${businessId}/reports`);
  const reports = can(m.role, "viewReports");
  const review = can(m.role, "reviewInbox");
  // Everything the screen needs is read in one visit to the database, and the
  // answer is kept until something in the business is saved or the day turns
  // (keptScreen), so coming back to Today doesn't ask again.
  const data = await keptScreen(m, ["today"], (today) => ledger.tx(m.actor, async (db) => {
    const p = reports || review
      ? (await db.query(`SELECT business_type, ${PROFILE_SOURCE_COLUMNS} FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0]
      : undefined;
    const { features, steps } = planFor(p);
    // The rest don't need each other's answers, so they share a trip to the database (atOnce).
    const inboxItems = async () => (review ? (await loadInbox(db, businessId, { bank: features.bank, deposits: features.deposits })).items : []);
    const owedNow = async () => {
      const all = reports ? await moneyOwed(db, businessId, today) : null;
      return all && all.count > 0 ? all : null;
    };
    // A business that sells apps opens on its month, not on today's till.
    if (reports && p?.business_type === "software") {
      const [inbox, owed, v] = await atOnce(db, [inboxItems, owedNow, () => appToday(db, businessId)]);
      return { app: { v, inbox: inbox.length, owed } };
    }
    // Owners and bookkeepers see how much is waiting in the inbox.
    const step = review ? steps.find((x) => x.purpose === "history") : undefined;
    const [biz, inbox, owed, rows, lastWeekRows, started, categories] = await atOnce(db, [
      async () => (await db.query("SELECT time_zone, currency FROM businesses WHERE id = $1", [businessId])).rows[0],
      inboxItems,
      owedNow,
      // Staff see only what they entered today (enforced by RLS); others see everyone's.
      async () => (
        await db.query(
          `SELECT p.id, p.occurred_at, p.gross_minor, p.currency, pa.display_name,
                  (SELECT array_agg(DISTINCT CASE WHEN l.kind IN ('package_sale', 'gift_card_sale') THEN l.kind::text ELSE COALESCE(ci.name, c.name, l.kind::text) END)
                     FROM payment_lines l LEFT JOIN catalog_items ci ON ci.id = l.catalog_item_id LEFT JOIN categories c ON c.id = l.category_id
                    WHERE l.payment_id = p.id AND l.voided_at IS NULL AND l.kind IN ('service', 'product', 'package_sale', 'gift_card_sale', 'digital_sale', 'in_app_purchase', 'subscription')) AS what,
                  EXISTS (SELECT 1 FROM payment_lines l WHERE l.payment_id = p.id AND l.voided_at IS NULL AND l.kind = 'tip') AS tip,
                  (SELECT array_agg(DISTINCT t.tender::text) FROM payment_tenders t WHERE t.payment_id = p.id AND t.voided_at IS NULL) AS tenders
             FROM payments p LEFT JOIN parties pa ON pa.id = p.party_id
            WHERE p.business_id = $1 AND p.voided_at IS NULL AND app.local_date($1, p.occurred_at) = app.local_date($1, now())
            ORDER BY p.occurred_at DESC`,
          [businessId],
        )
      ).rows,
      // The same weekday last week, for one line of context. Every payment of that
      // day is kept with its time, so "by now" can be worked out when the screen is drawn.
      async () => (
        await db.query(
          `SELECT occurred_at, gross_minor FROM payments
            WHERE business_id = $1 AND voided_at IS NULL AND app.local_date($1, occurred_at) = app.local_date($1, now()) - 7`,
          [businessId],
        )
      ).rows as { occurred_at: Date; gross_minor: string }[],
      // Until the first history file comes in, remind the owner they said they're bringing records over.
      async () => step && (await db.query("SELECT 1 FROM connections WHERE business_id = $1 AND adapter_key = 'history' LIMIT 1", [businessId])).rowCount,
      async () => (review ? (await listCategories(db, businessId)).filter((c) => c.type === "expense") : []),
    ]);
    const timeZone: string = biz?.time_zone ?? "UTC";
    return {
      rows, timeZone, lastWeekRows, owed,
      bizCurrency: (biz?.currency as string | undefined) ?? "USD",
      waiting: inbox.length,
      first: firstToAnswer(inbox),
      // Every item, in the order the phone's cards offer them.
      items: ANSWER_ORDER.flatMap((k) => inbox.filter((i) => i.kind === k)),
      categories,
      history: can(m.role, "importCsv") && step && !started ? step.label : null,
    };
  }));
  if ("app" in data && data.app) {
    const app = data.app;
    const sourceName = (key: string) => {
      try { return getAdapter(key).displayName; } catch { return "Store"; }
    };
    return <AppToday businessId={businessId} v={app.v} waiting={app.inbox} sourceName={sourceName} justFilled={justFilled} owed={app.owed} />;
  }
  const { rows, timeZone, lastWeekRows, owed, waiting, first, items, categories, history, bizCurrency } = data as Exclude<typeof data, { app: unknown }>;
  const now = DateTime.now().setZone(timeZone);
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const lastWeek = lastWeekRows.filter((r) => new Date(r.occurred_at).getTime() <= weekAgo).reduce((sum, r) => sum + Number(r.gross_minor), 0);
  const total = rows.reduce((s, r) => s + Number(r.gross_minor), 0);
  const currency: string = rows[0]?.currency ?? bizCurrency;
  const time = (r: (typeof rows)[number]) => DateTime.fromJSDate(new Date(r.occurred_at)).setZone(now.zone).toFormat("h:mm a");
  const detail = (r: (typeof rows)[number]) => {
    const what: string[] = (r.what ?? []).map((w: string) => KIND_WORDS[w] ?? w);
    const parts = [what.slice(0, 2).join(", ") + (what.length > 2 ? ", more" : ""), r.tip ? "tip" : "", (r.tenders ?? []).map((t: string) => TENDER_WORDS[t] ?? t).join(" and ")];
    const text = parts.filter(Boolean).join(", ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  // Context as two small figures beside the big one, after Mercury's balance header.
  const base = `/b/${businessId}`;
  return (
    <>
      <div className="today-overview">
        <header className="today-head">
          <p className="today-label">Taken today, {now.toFormat("cccc LLL d")}</p>
          <Stat amount={total} currency={currency} />
          <dl className="mini-stats">
            <div><dt>Payments</dt><dd>{rows.length}</dd></div>
            {lastWeek > 0 && <div><dt>Last {now.toFormat("cccc")} by now</dt><dd><Money amount={lastWeek} currency={currency} /></dd></div>}
          </dl>
        </header>
        {(waiting > 0 || history || owed) && (
          <nav className={first && !owed && !history ? "today-next wide-shell-only" : "today-next"} aria-label="Waiting for you">
            {waiting > 0 && (
              <Link href={`${base}/inbox`} className={first ? "wide-shell-only" : undefined}>
                <span><strong>Inbox <span className="badge warn">{waiting}</span></strong><span className="hint block">{inboxSummary(items)}</span></span>
                <ChevronRight size={18} aria-hidden />
              </Link>
            )}
            {owed && <OwedLink base={base} owed={owed} />}
            {history && (
              <Link href={`${base}/import/history`}>
                <span><strong>Bring in your history</strong><span className="hint block">{history}, whenever you're ready</span></span>
                <ChevronRight size={18} aria-hidden />
              </Link>
            )}
          </nav>
        )}
      </div>
      {first && <NeedsYou businessId={businessId} items={items} categories={categories} currency={currency} act={can(m.role, "reviewInbox")} />}
      {justFilled && (
        <p className="notice ok" role="status">
          Your sample business is ready, with made-up books from January to today that follow your answers. Try{" "}
          <Link href={`${base}/inbox`}>the inbox</Link>, <Link href={`${base}/reports`}>Reports</Link> and{" "}
          <Link href={`${base}/payments`}>Payments</Link>.
        </p>
      )}
      <section className="card">
        <h2>Payments</h2>
        {rows.length === 0 ? (
          <div className="today-empty">
            <p className="empty">Nothing recorded yet today.</p>
            {can(m.role, "recordPayment") && (
              <Link className="button primary" href={`${base}/payments/new`}><Plus size={18} aria-hidden />Record a payment</Link>
            )}
          </div>
        ) : (
          <table className="today-list">
            <thead><tr><th className="wide-only">Time</th><th>Client</th><th className="wide-only">Paid for</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap time wide-only">{time(r)}</td>
                  <td>
                    <div className="who">
                      <Initials name={r.display_name} />
                      <div>
                        <Link href={`${base}/payments/${r.id}`}>{r.display_name ?? "Walk-in"}</Link>
                        <span className="hint block narrow-only">{time(r)} · {detail(r)}</span>
                      </div>
                    </div>
                  </td>
                  <td className="wide-only hint-cell">{detail(r)}</td>
                  <td className="num"><Money amount={Number(r.gross_minor)} currency={currency} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

/**
 * Phones and tablets: below the daily total, show
 * every inbox item as a card. A swipe moves between the cards; a card only
 * leaves when it's answered with one of its buttons, and the answer returns here.
 */
function NeedsYou({ businessId, items, categories, currency, act }: {
  businessId: string; items: InboxItem[]; categories: { id: string; name: string }[]; currency: string; act: boolean;
}) {
  const base = `/b/${businessId}`;
  const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const cards = items.map((i) => ({
    key: `${i.kind}:${i.id}`,
    node: (
      <>
        <p className="needs-q">{questionFor(i, (v) => formatMoney(Math.abs(v), currency))}</p>
        <p className="hint">{"when" in i && `${day(i.when)}, `}{i.detail}</p>
        <div className="needs-answer"><InboxAnswer item={i} at="today" businessId={businessId} act={act} categories={categories} /></div>
      </>
    ),
  }));
  return (
    <section className="needs-you" aria-label="Waiting for you">
      <NeedsDeck cards={cards} href={`${base}/inbox`} />
    </section>
  );
}

const KIND_WORDS: Record<string, string> = {
  service: "service", product: "retail", package_sale: "package", gift_card_sale: "gift card",
};
const TENDER_WORDS: Record<string, string> = {
  card: "card", cash: "cash", check: "check", transfer: "transfer", gift_card: "gift card", other: "other",
};
