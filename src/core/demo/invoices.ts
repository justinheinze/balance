// Sample invoices for a sample business that bills clients: two paid, one
// with a deposit in, one late, one just sent and one draft, so every state on
// the Invoices screen has something in it. Made through the same functions
// the screens use, with their payments written the way the generator writes
// its own (source "demo").

import type pg from "pg";
import { DateTime } from "luxon";
import type { Actor } from "../ledger";
import { issueInvoice, linkPayment, saveDraft, sendsInvoices } from "../invoices";
import { DEMO_SOURCE } from "./generate";

interface Plan {
  client: string;
  email: string;
  lines: { description: string; quantityMilli: number; unitMinor: number }[];
  /** Days before today it was issued; days it had to be paid. */
  ago: number;
  dueDays: number;
  /** Payments: days before today, share of the total in percent, how. */
  paid?: { ago: number; pct: number; tender: "transfer" | "check" | "card" }[];
  sent?: boolean;
  viewed?: boolean;
  draft?: boolean;
}

const line = (description: string, unitMinor: number, quantityMilli = 1000) => ({ description, quantityMilli, unitMinor });

function plans(type: string | null): Plan[] {
  const shape = (names: string[], work: Plan["lines"][]): Plan[] => [
    { client: names[0]!, email: "billing@example.test", lines: work[0]!, ago: 75, dueDays: 14, paid: [{ ago: 66, pct: 100, tender: "transfer" }], sent: true, viewed: true },
    { client: names[1]!, email: "accounts@example.test", lines: work[1]!, ago: 46, dueDays: 14, paid: [{ ago: 38, pct: 100, tender: "check" }], sent: true, viewed: true },
    { client: names[2]!, email: "hello@example.test", lines: work[2]!, ago: 20, dueDays: 30, paid: [{ ago: 18, pct: 50, tender: "card" }], sent: true, viewed: true },
    { client: names[3]!, email: "office@example.test", lines: work[3]!, ago: 40, dueDays: 14, sent: true, viewed: false },
    { client: names[0]!, email: "billing@example.test", lines: work[4]!, ago: 3, dueDays: 14, sent: true, viewed: true },
    { client: names[4]!, email: "team@example.test", lines: work[5]!, ago: 0, dueDays: 14, draft: true },
  ];
  if (type === "software")
    return shape(["Harbor Studio (sample)", "Northwind Example Co", "Bluebird Sample Cafe", "Example Dental Group", "Placeholder Labs"], [
      [line("App development, November sprint", 12500, 32000)],
      [line("Website updates", 9500, 6000), line("Hosting setup", 15000)],
      [line("Ordering app, fixed price", 480000)],
      [line("Bug fixes and support", 12500, 4500)],
      [line("App development, December sprint", 12500, 24000), line("App Store listing and screenshots", 35000)],
      [line("Discovery workshop", 90000)],
    ]);
  if (type === "creative")
    return shape(["Jamie & Rowan Sample", "Example Realty (sample)", "Parker Placeholder", "Sample Bakery Co", "Quinn Madeup"], [
      [line("Family photo session, 2 hours", 35000), line("Printed album", 18000)],
      [line("Listing photos", 22500, 3000)],
      [line("Wedding day coverage, 8 hours", 320000), line("Engagement session", 45000)],
      [line("Product photos for the menu", 60000)],
      [line("Headshots", 15000, 2000)],
      [line("Newborn session", 40000)],
    ]);
  return shape(["Harbor Studio (sample)", "Northwind Example Co", "Bluebird Sample Cafe", "Example Dental Group", "Placeholder Labs"], [
    [line("Consultation", 15000, 3000)],
    [line("Monthly service, October", 60000)],
    [line("Project work, fixed price", 240000)],
    [line("Monthly service, November", 60000)],
    [line("Monthly service, December", 60000), line("Extra hours", 7500, 4000)],
    [line("Workshop for the team", 80000)],
  ]);
}

/** Adds the sample invoices when the business bills clients. Runs inside seedDemoBusiness's transaction. */
export async function seedDemoInvoices(db: pg.ClientBase, actor: Actor, now: Date): Promise<number> {
  const b = actor.businessId;
  const p = (await db.query("SELECT sends_invoices, business_type::text, payment_channels FROM business_profiles WHERE business_id = $1", [b])).rows[0];
  if (!sendsInvoices(p)) return 0;
  const biz = (await db.query("SELECT time_zone, currency FROM businesses WHERE id = $1", [b])).rows[0];
  const today = DateTime.fromJSDate(now).setZone(biz.time_zone).startOf("day");
  const day = (ago: number) => today.minus({ days: ago }).toISODate()!;
  const service = (await db.query("SELECT category_id FROM category_defaults WHERE business_id = $1 AND purpose = 'payment_line:service'", [b])).rows[0]?.category_id ?? null;
  const raw = (await db.query(
    "INSERT INTO raw_events (business_id, source, external_id, payload, received_by) VALUES ($1, $2, 'demo:invoices', '{}'::jsonb, $3) RETURNING id",
    [b, DEMO_SOURCE, actor.userId],
  )).rows[0].id as string;
  await db.query(
    `INSERT INTO invoice_settings (business_id, from_details, payment_instructions, due_days)
     VALUES ($1, $2, $3, 14) ON CONFLICT (business_id) DO NOTHING`,
    [b, "123 Sample Street\nSampleton, ST 00000\nhello@example.test", "Bank transfer or a payment app to pay@example.test (sample)\nChecks payable to the business name"],
  );

  const clients = new Map<string, string>();
  let n = 0;
  for (const [i, plan] of plans(p?.business_type ?? null).entries()) {
    let partyId = clients.get(plan.client);
    if (!partyId) {
      partyId = (await db.query(
        `INSERT INTO parties (business_id, type, display_name, email, source, external_id, raw_event_id)
         VALUES ($1, 'client', $2, $3, $4, $5, $6) RETURNING id`,
        [b, plan.client, plan.email, DEMO_SOURCE, `demo:invoice-client:${clients.size}`, raw],
      )).rows[0].id as string;
      clients.set(plan.client, partyId);
    }
    const id = await saveDraft(db, b, {
      partyId, issuedOn: day(plan.ago), dueOn: day(plan.ago - plan.dueDays), salesTaxRateId: null,
      note: "Thank you for your business. This is a sample invoice with made-up numbers.",
      lines: plan.lines.map((l) => ({ kind: "service", ...l, categoryId: service, taxable: false })),
    });
    n++;
    if (plan.draft) continue;
    await issueInvoice(db, b, id);
    const total = Number((await db.query("SELECT total_minor FROM invoices WHERE id = $1", [id])).rows[0].total_minor);
    if (plan.sent) {
      await db.query(
        `UPDATE invoices SET sent_at = $2::date::timestamp AT TIME ZONE $4, sent_to = $3, viewed_at = CASE WHEN $5 THEN ($2::date + 1)::timestamp AT TIME ZONE $4 END
          WHERE id = $1`,
        [id, day(plan.ago), plan.email, biz.time_zone, Boolean(plan.viewed)],
      );
    }
    for (const [k, pay] of (plan.paid ?? []).entries()) {
      const amount = Math.round((total * pay.pct) / 100);
      const at = today.minus({ days: pay.ago }).set({ hour: 11 }).toISO();
      const paymentId = (await db.query(
        `INSERT INTO payments (business_id, occurred_at, party_id, currency, gross_minor, source, external_id, raw_event_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [b, at, partyId, biz.currency, amount, DEMO_SOURCE, `demo:invoice-payment:${i}:${k}`, raw],
      )).rows[0].id as string;
      await db.query("INSERT INTO payment_lines (business_id, payment_id, line_key, kind, amount_minor, category_id) VALUES ($1, $2, '1', 'service', $3, $4)", [b, paymentId, amount, service]);
      await db.query("INSERT INTO payment_tenders (business_id, payment_id, tender_key, tender, amount_minor) VALUES ($1, $2, '1', $3, $4)", [b, paymentId, pay.tender, amount]);
      await linkPayment(db, b, id, paymentId, null);
    }
  }
  return n;
}
