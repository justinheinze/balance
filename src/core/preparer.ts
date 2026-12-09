// The preparer question list for a business, read from its settings and
// onboarding answers. Shown on Tax settings and put in the year-end package.

import { businessTypeInfo } from "./business-types";
import { describeHomeFacts, loadHomeAndMileage } from "./home-mileage";
import type pg from "pg";
import { formatMoney } from "./money";
import { preparerQuestions, TAX_QUESTIONS, type PreparerQuestion } from "./onboarding";

export interface PreparerList {
  questions: PreparerQuestion[];
  /** The settings row and profile, for pages that show the answers too. */
  settings: Record<string, any>;
  profile: Record<string, any>;
  /** Setting key → the date the preparer confirmed it (YYYY-MM-DD). */
  confirmed: Record<string, string>;
}

/** Must run inside a transaction with the user's RLS context set. */
export async function loadPreparerQuestions(db: pg.ClientBase, businessId: string): Promise<PreparerList> {
  const t = (await db.query(
    `SELECT t.*, b.entity_type, b.name, b.currency, b.time_zone FROM business_tax_settings t JOIN businesses b ON b.id = t.business_id WHERE t.business_id = $1`,
    [businessId],
  )).rows[0];
  if (!t) throw new Error("Business not found");
  // also_does is an array of an enum type, which the driver returns as text unless cast.
  const p = (await db.query("SELECT *, also_does::text[] AS also_does FROM business_profiles WHERE business_id = $1", [businessId])).rows[0] ?? {};
  const values: Record<string, string> = Object.fromEntries(TAX_QUESTIONS.map((q) => [q.key, String(q.key === "entity_type" ? t.entity_type : t[q.key])]));
  const threshold = t.missing_receipt_threshold_minor === null ? null : Number(t.missing_receipt_threshold_minor);
  const questions = preparerQuestions({
    askPreparer: t.ask_preparer, values, confirmed: t.confirmed_by_preparer, profile: {
      sells_retail: p.sells_retail ?? null, collects_sales_tax: p.collects_sales_tax ?? null, sells_gift_cards: p.sells_gift_cards ?? null,
      sells_packages: p.sells_packages ?? null, practitioner_arrangement: p.practitioner_arrangement ?? null, accepts_hsa_fsa: p.accepts_hsa_fsa ?? null,
    },
    receiptThreshold: { minor: threshold, label: threshold === null ? null : formatMoney(threshold, t.currency) },
    salesTaxFiling: t.sales_tax_filing_frequency,
    terms: businessTypeInfo(p.business_type).terms,
    home: p.work_locations ? await homeSummary(db, businessId, p.work_locations, t.time_zone) : undefined,
    estimates: { bps: t.estimate_set_aside_bps === null ? null : Number(t.estimate_set_aside_bps), periods: t.estimate_periods },
    business: {
      type: p.business_type ?? null, paymentChannels: p.payment_channels ?? null, alsoDoes: p.also_does ?? null,
      marketplaceSells: p.marketplace_sells ?? null, sellsPersonalItems: p.sells_personal_items ?? null,
    },
  });
  return { questions, settings: t, profile: p, confirmed: t.confirmed_by_preparer ?? {} };
}

export interface PreparerNote {
  id: string;
  topic: string;
  body: string;
  authorRole: "owner" | "accountant";
  mine: boolean;
  createdAt: Date;
}

/** Notes on the preparer questions, oldest first, grouped by question. */
export async function preparerNotes(db: pg.ClientBase, businessId: string, userId: string | null): Promise<Map<string, PreparerNote[]>> {
  const { rows } = await db.query(
    `SELECT id, topic, body, author_role, coalesce(author_id = $2::uuid, false) AS mine, created_at FROM preparer_notes
      WHERE business_id = $1 AND withdrawn_at IS NULL ORDER BY created_at`,
    [businessId, userId],
  );
  const out = new Map<string, PreparerNote[]>();
  for (const r of rows) {
    const list = out.get(r.topic) ?? [];
    list.push({ id: r.id, topic: r.topic, body: r.body, authorRole: r.author_role, mine: r.mine, createdAt: r.created_at });
    out.set(r.topic, list);
  }
  return out;
}

const TOPIC = /^[a-z_]{2,40}$/;

export async function addPreparerNote(db: pg.ClientBase, businessId: string, role: "owner" | "accountant", topic: string, body: string): Promise<void> {
  const text = body.trim();
  if (!TOPIC.test(topic)) throw new Error("Unknown question");
  if (!text || text.length > 2000) throw new Error("A note can be 1 to 2,000 characters");
  await db.query("INSERT INTO preparer_notes (business_id, topic, body, author_role) VALUES ($1, $2, $3, $4)", [businessId, topic, text, role]);
}

/** Withdraws one of your own notes. */
export async function withdrawPreparerNote(db: pg.ClientBase, id: string): Promise<boolean> {
  return Boolean((await db.query("UPDATE preparer_notes SET withdrawn_at = now() WHERE id = $1 AND withdrawn_at IS NULL RETURNING id", [id])).rowCount);
}

/** Marks a question confirmed by the preparer (today) or not. Owners and accountants. */
export async function setPreparerConfirmed(db: pg.ClientBase, businessId: string, topic: string, confirmed: boolean): Promise<void> {
  if (!TOPIC.test(topic)) throw new Error("Unknown question");
  await db.query("SELECT app.set_preparer_confirmed($1, $2, $3)", [businessId, topic, confirmed]);
}

/** This year's home and mileage facts for the preparer list. */
async function homeSummary(db: pg.ClientBase, businessId: string, workLocations: string[], timeZone: string) {
  const year = Number(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(new Date()));
  const h = await loadHomeAndMileage(db, businessId, year);
  return { workLocations, facts: describeHomeFacts(h.facts), miles: h.totalMiles };
}
