// Sample books for an app, software or digital products business.
//
// Sales come in the ways onboarding said: an app store's monthly statement
// (each product's sales with the tax the store collected, the store's
// commission, the odd return, and one deposit about five weeks after the
// month), licences sold on the business's own site through a card processor
// (paid out weekly), and client work paid by bank transfer. Spending is what
// an indie developer pays for: hosting, AI and API usage, tools, the
// developer program, domains, a laptop, a contractor now and then.
//
// Same rules as the service generator: pure, repeatable, every name made up,
// every sourced row stored with the canonical draft it would have arrived as.

import { DateTime } from "luxon";
import type { CanonicalRecord } from "../canonical";
import { DEMO_SOURCE, DEMO_TABLES, idFor, rng, type DemoDataset, type DemoInput, type DemoTable, type ReceiptPlan } from "./generate";

type Row = Record<string, unknown>;

/** What the sample business sells through the store. */
const STORE_PRODUCTS = [
  { id: "notes", title: "Sample Notes (fake app)", kind: "digital_sale", priceMinor: 499, base: 140 },
  { id: "notes_pro", title: "Pro upgrade (sample)", kind: "in_app_purchase", priceMinor: 999, base: 60 },
  { id: "notes_plus", title: "Plus monthly (sample)", kind: "subscription", priceMinor: 299, base: 220 },
] as const;
/** A licence sold on the business's own site. */
const SITE_LICENCE_MINOR = 2900;

interface Vendor { key: string; name: string; bank: string }
const VENDORS: Vendor[] = [
  { key: "hosting", name: "Sample Cloud Hosting", bank: "SAMPLE CLOUD HOSTING" },
  { key: "ai", name: "Example AI API (sample)", bank: "EXAMPLE AI API SAMPLE" },
  { key: "design", name: "Sample Design Tool", bank: "SAMPLE DESIGN TOOL" },
  { key: "devprogram", name: "Store developer program (sample)", bank: "DEVELOPER PROGRAM SAMPLE" },
  { key: "domains", name: "Example Domains (sample)", bank: "EXAMPLE DOMAINS SAMPLE" },
  { key: "laptop", name: "Sample Computer Store", bank: "SAMPLE COMPUTER STORE" },
  { key: "phone", name: "Example Mobile (sample)", bank: "EXAMPLE MOBILE SAMPLE" },
  { key: "ads", name: "Sample Ad Network", bank: "SAMPLE AD NETWORK" },
  { key: "cowork", name: "Sample Coworking", bank: "SAMPLE COWORKING" },
  { key: "landlord", name: "Sample Property Management", bank: "SAMPLE PROPERTY MGMT RENT" },
  { key: "power", name: "Brightline Power (sample)", bank: "BRIGHTLINE POWER SAMPLE" },
  { key: "insurance", name: "Placeholder Mutual Insurance", bank: "PLACEHOLDER MUTUAL INS" },
  { key: "cpa", name: "Example Bookkeeping Co", bank: "EXAMPLE BOOKKEEPING CO" },
  { key: "course", name: "Example Coding Academy", bank: "EXAMPLE CODING ACADEMY" },
  { key: "cafe", name: "Corner Cafe (sample)", bank: "CORNER CAFE SAMPLE" },
  { key: "bank", name: "First Sample Bank", bank: "MONTHLY SERVICE FEE" },
  { key: "treasury", name: "Estimated tax payment (sample)", bank: "ESTIMATED TAX PMT SAMPLE" },
  { key: "market", name: "Corner Market (sample)", bank: "CORNER MARKET SAMPLE" },
];
const CLIENTS = ["Example Bakery Co (sample)", "Placeholder Fitness LLC (sample)", "Sample Dental Group"];
const CONTRACTOR = "Jordan Example (design, sample)";

const pct = (minor: number, bps: number) => Math.round((minor * bps) / 10000);
const isoDate = (d: DateTime) => d.toISODate()!;

export function generateAppBooks(input: DemoInput): DemoDataset {
  const { businessId, userId, currency } = input;
  const tz = input.timeZone;
  const r = rng(`${businessId}:demo`);
  const now = DateTime.fromJSDate(input.now, { zone: tz });
  const today = now.startOf("day");
  const start = DateTime.fromObject({ year: now.month >= 4 ? now.year : now.year - 1, month: 1, day: 1 }, { zone: tz });

  const p = input.profile;
  const channels = new Set(p.paymentChannels ?? ["app_store", "card_processor", "transfer"]);
  const store = channels.has("app_store") || channels.size === 0;
  const site = channels.has("card_processor");
  const invoices = channels.has("transfer") || channels.has("check");
  const bank = p.bankFeedMode !== "none";
  const where = new Set(p.workLocations ?? ["home"]);
  const arrangement = p.practitionerArrangement ?? "mixed";
  const contractors = arrangement === "contractors" || arrangement === "mixed";
  const commissionBps = 1500;

  const cat = (key: string) => {
    const id = input.categories[key];
    if (!id) throw new Error(`Category ${key} is missing`);
    return id;
  };
  const has = (key: string) => Boolean(input.categories[key]);
  const def = (purpose: string) => input.defaults[purpose] ?? null;

  const rows = Object.fromEntries(DEMO_TABLES.map((t) => [t, [] as Row[]])) as unknown as Record<DemoTable, Row[]>;
  const receipts: ReceiptPlan[] = [];
  function sourced(table: string, recordId: string, draft: CanonicalRecord, at: DateTime, details: Row = {}, connection: string | null = null): string {
    const rawId = idFor(businessId, `raw:${table}:${draft.externalId}`);
    rows.raw_events.push({
      id: rawId, business_id: businessId, connection_id: connection, source: DEMO_SOURCE, external_id: draft.externalId,
      payload: draft, received_at: at.toUTC().toISO(), received_by: userId, normalized_at: at.toUTC().toISO(),
    });
    if ("review" in draft && draft.review) details = { ...details, review: draft.review };
    rows.external_refs.push({
      id: idFor(businessId, `ref:${table}:${draft.externalId}`), business_id: businessId, record_table: table,
      record_id: recordId, source: DEMO_SOURCE, external_id: draft.externalId, raw_event_id: rawId, details,
      created_at: at.toUTC().toISO(),
    });
    return rawId;
  }
  const stamp = (at: DateTime) => ({ created_by: userId, created_at: at.toUTC().toISO() });

  // ------------------------------------------------------------ sources and accounts
  const storeConn = idFor(businessId, "connection:store");
  const siteConn = idFor(businessId, "connection:cards");
  const bankConn = idFor(businessId, "connection:bank");
  const connection = (id: string, name: string) => rows.connections.push({
    id, business_id: businessId, adapter_key: DEMO_SOURCE, display_name: name, status: "active", settings: {},
    connected_by: userId, last_synced_at: now.toUTC().toISO(), created_at: start.toUTC().toISO(),
  });
  if (store) connection(storeConn, "App store reports (sample)");
  // The app the store products belong to; its P&L is the app's report.
  const appId = idFor(businessId, "app:notes");
  if (store) {
    rows.apps.push({ id: appId, business_id: businessId, name: "Sample Notes (fake app)", ...stamp(start) });
    for (const prod of STORE_PRODUCTS)
      rows.app_products.push({ business_id: businessId, source: DEMO_SOURCE, product_key: prod.id, title: prod.title, app_id: appId, created_at: start.toUTC().toISO() });
  }
  if (site) connection(siteConn, "Payments on my site (sample)");
  if (bank) connection(bankConn, "Bank feed (sample)");

  const checking = idFor(businessId, "account:checking");
  const creditCard = idFor(businessId, "account:card");
  rows.accounts.push(
    { id: checking, business_id: businessId, type: "checking", nickname: "Business checking (sample)", last_four: "4821", currency },
    { id: creditCard, business_id: businessId, type: "credit_card", nickname: "Business credit card (sample)", last_four: "7730", currency },
  );

  // ------------------------------------------------------------ people
  function party(ext: string, type: "client" | "vendor" | "practitioner", name: string, extra: Row = {}): string {
    const id = idFor(businessId, `party:${ext}`);
    const draft: CanonicalRecord = { type: "party", externalId: ext, partyType: type, displayName: name, is1099Contractor: extra.is_1099_contractor === true };
    rows.parties.push({
      id, business_id: businessId, type, display_name: name, email: null, phone: null, is_1099_contractor: false,
      pay_arrangement: null, w9_on_file: false, source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("parties", id, draft, start), ...stamp(start), ...extra,
    });
    return id;
  }
  const payees = new Map<string, { id: string; ext: string; name: string; bank: string }>();
  for (const v of VENDORS) payees.set(v.key, { id: party(`vendor-${v.key}`, "vendor", v.name), ext: `vendor-${v.key}`, name: v.name, bank: v.bank });
  if (contractors) {
    // No W-9 on file yet, so the contractors screen has something to flag.
    const id = party("contractor-1", "practitioner", CONTRACTOR, { pay_arrangement: "contractor", is_1099_contractor: true, w9_on_file: false });
    payees.set("contractor", { id, ext: "contractor-1", name: CONTRACTOR, bank: "TRANSFER TO JORDAN EXAMPLE" });
  }
  const clients = invoices ? CLIENTS.map((name, i) => ({ ext: `client-${i + 1}`, name, id: party(`client-${i + 1}`, "client", name) })) : [];
  const payee = (key: string) => {
    const found = payees.get(key);
    if (!found) throw new Error(`No sample payee ${key}`);
    return found;
  };

  // ------------------------------------------------------------ payments
  interface PaymentRec { ext: string; id: string; at: DateTime; gross: number; lineIds: string[]; conn: string | null }
  let paymentSeq = 0;
  function payment(at: DateTime, client: { ext: string; id: string } | null, lines: { kind: string; amountMinor: number }[], tender: string,
    conn: string | null, payoutRef?: string, soldForYou = false, product?: { key: string; title: string }): PaymentRec {
    const gross = lines.reduce((s, l) => s + l.amountMinor, 0);
    const ext = `pay-${String(++paymentSeq).padStart(5, "0")}`;
    const id = idFor(businessId, `payment:${ext}`);
    const brand = r.pick(["visa", "visa", "mastercard", "amex"]);
    const lastFour = String(r.int(1000, 9999));
    const card = tender === "card";
    const draft: CanonicalRecord = {
      type: "payment", externalId: ext, occurredAt: at.toUTC().toISO()!, partyRef: client?.ext, status: "completed", grossMinor: gross,
      lines: lines.map((l, i) => ({ key: String(i + 1), kind: l.kind as never, amountMinor: l.amountMinor, quantity: 1 })),
      tenders: [{ key: "1", tender: tender as never, amountMinor: gross, ...(card ? { cardBrand: brand, cardLastFour: lastFour } : {}) }],
      payoutRef, ...(soldForYou ? { soldForYou } : {}), ...(product ? { product } : {}),
    };
    const rawId = sourced("payments", id, draft, at, payoutRef ? { payoutRef } : {}, conn);
    rows.payments.push({
      id, business_id: businessId, occurred_at: at.toUTC().toISO(), party_id: client?.id ?? null, status: "completed", currency,
      gross_minor: gross, source: DEMO_SOURCE, external_id: ext, raw_event_id: rawId, sold_for_you: soldForYou, product_key: product?.key ?? null, ...stamp(at),
    });
    const lineIds = lines.map((l, i) => {
      const lineId = idFor(businessId, `line:${ext}:${i + 1}`);
      rows.payment_lines.push({
        id: lineId, business_id: businessId, payment_id: id, line_key: String(i + 1), kind: l.kind, amount_minor: l.amountMinor,
        quantity: 1, practitioner_party_id: null, category_id: def(`payment_line:${l.kind}`), taxable: null, sales_tax_rate_id: null, gift_card_id: null,
      });
      return lineId;
    });
    rows.payment_tenders.push({
      id: idFor(businessId, `tender:${ext}:1`), business_id: businessId, payment_id: id, tender_key: "1", tender, amount_minor: gross,
      card_brand: card ? brand : null, card_last_four: card ? lastFour : null, gift_card_id: null,
    });
    return { ext, id, at, gross, lineIds, conn };
  }

  function fee(ext: string, at: DateTime, pay: PaymentRec | null, payoutId: string, payoutExt: string, kind: "processor" | "store_commission" | "store_tax", amount: number, conn: string) {
    const id = idFor(businessId, `fee:${ext}`);
    rows.fees.push({
      id, business_id: businessId, occurred_at: at.toUTC().toISO(), payment_id: pay?.id ?? null, payout_id: payoutId, currency,
      amount_minor: amount, category_id: def(`fee:${kind}`), source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("fees", id, { type: "fee", externalId: ext, occurredAt: at.toUTC().toISO()!, paymentRef: pay?.ext, payoutRef: payoutExt, kind, amountMinor: amount }, at, { payoutRef: payoutExt }, conn),
      ...stamp(at),
    });
    rows.payout_items.push({ id: idFor(businessId, `item:fee:${ext}`), business_id: businessId, payout_id: payoutId, payment_id: null, refund_id: null, fee_id: id });
    return ext;
  }

  interface PayoutRec { id: string; arrival: DateTime; net: number; label: string }
  const payouts: PayoutRec[] = [];
  function payout(ext: string, at: DateTime, arrival: DateTime, gross: number, fees: number, refunds: number, refs: { payments: string[]; refunds: string[]; fees: string[] }, conn: string, label: string, soldForYou = false) {
    const id = idFor(businessId, `payout:${ext}`);
    const net = gross - fees - refunds;
    const status = arrival <= today ? "paid" : "in_transit";
    const draft: CanonicalRecord = {
      type: "payout", externalId: ext, arrivalOn: isoDate(arrival), status, grossMinor: gross, feesMinor: fees, refundsMinor: refunds,
      netMinor: net, destinationAccountId: checking, itemRefs: refs, ...(soldForYou ? { soldForYou } : {}),
    };
    rows.payouts.push({
      id, business_id: businessId, arrival_on: isoDate(arrival), initiated_at: at.toUTC().toISO(), status, destination_account_id: checking,
      currency, gross_minor: gross, fees_minor: fees, refunds_minor: refunds, net_minor: net, source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("payouts", id, draft, at, { itemRefs: refs }, conn), sold_for_you: soldForYou, ...stamp(at),
    });
    payouts.push({ id, arrival, net, label });
    return id;
  }
  const inPayout = (payoutId: string, pay: PaymentRec) =>
    rows.payout_items.push({ id: idFor(businessId, `item:pay:${pay.ext}`), business_id: businessId, payout_id: payoutId, payment_id: pay.id, refund_id: null, fee_id: null });

  const monthStarts: DateTime[] = [];
  for (let m = start; m <= today; m = m.plus({ months: 1 })) monthStarts.push(m);
  const onDay = (m: DateTime, day: number) => m.set({ day: Math.min(day, m.daysInMonth!) });

  // App store: one statement a month, paid about five weeks after it ends.
  let returnSeq = 0;
  if (store) {
    monthStarts.forEach((m, i) => {
      const end = m.endOf("month").startOf("day");
      if (end >= today) return;
      const payoutExt = `store-${m.toFormat("yyyy-MM")}`;
      const payoutId = idFor(businessId, `payout:${payoutExt}`);
      const at = end.set({ hour: 12 });
      const refs = { payments: [] as string[], refunds: [] as string[], fees: [] as string[] };
      let gross = 0;
      let fees = 0;
      let refunded = 0;
      const growth = 1 + 0.06 * i;
      for (const prod of STORE_PRODUCTS) {
        const units = Math.max(1, Math.round(prod.base * growth * (0.8 + r.next() * 0.4)));
        const sold = units * prod.priceMinor;
        // Tax the store added for buyers abroad, inside what they paid.
        const tax = pct(sold, 450);
        const pay = payment(at, null, [{ kind: prod.kind, amountMinor: sold - tax }, { kind: "store_tax", amountMinor: tax }], "other", storeConn, payoutExt, true, { key: prod.id, title: prod.title });
        inPayout(payoutId, pay);
        refs.payments.push(pay.ext);
        gross += sold;
        // Now and then a buyer gets their money back.
        let back = 0;
        if (prod.kind === "digital_sale" && r.chance(0.6)) {
          back = prod.priceMinor * r.int(1, 3);
          const ext = `return-${++returnSeq}`;
          const id = idFor(businessId, `refund:${ext}`);
          const draft: CanonicalRecord = {
            type: "refund", externalId: ext, paymentRef: pay.ext, occurredAt: at.toUTC().toISO()!, amountMinor: back, tender: "other",
            lines: [{ key: "1", paymentLineKey: "1", amountMinor: back }],
          };
          rows.refunds.push({
            id, business_id: businessId, payment_id: pay.id, occurred_at: at.toUTC().toISO(), currency, amount_minor: back, tender: "other",
            source: DEMO_SOURCE, external_id: ext, raw_event_id: sourced("refunds", id, draft, at, {}, storeConn), ...stamp(at),
          });
          rows.refund_lines.push({ id: idFor(businessId, `refundline:${ext}:1`), business_id: businessId, refund_id: id, line_key: "1", payment_line_id: pay.lineIds[0], amount_minor: back });
          rows.payout_items.push({ id: idFor(businessId, `item:ref:${ext}`), business_id: businessId, payout_id: payoutId, payment_id: null, refund_id: id, fee_id: null });
          refs.refunds.push(ext);
          refunded += back;
        }
        const commission = pct(sold - tax - back, commissionBps);
        refs.fees.push(fee(`${payoutExt}-${prod.id}-commission`, at, pay, payoutId, payoutExt, "store_commission", commission, storeConn));
        refs.fees.push(fee(`${payoutExt}-${prod.id}-tax`, at, pay, payoutId, payoutExt, "store_tax", tax, storeConn));
        fees += commission + tax;
      }
      payout(payoutExt, at, end.plus({ days: 33 }), gross, fees, refunded, refs, storeConn, "APP STORE PROCEEDS", true);
    });
  }

  // Licences sold on the business's own site, paid out each Monday for the week before.
  if (site) {
    let week: PaymentRec[] = [];
    let weekStart = start;
    const flush = (monday: DateTime) => {
      if (week.length === 0) return;
      const ext = `site-${isoDate(monday)}`;
      const payoutId = idFor(businessId, `payout:${ext}`);
      const refs = { payments: [] as string[], refunds: [] as string[], fees: [] as string[] };
      let fees = 0;
      for (const pay of week) {
        inPayout(payoutId, pay);
        refs.payments.push(pay.ext);
        const f = pct(pay.gross, 290) + 30;
        refs.fees.push(fee(`${pay.ext}-fee`, pay.at, pay, payoutId, ext, "processor", f, siteConn));
        fees += f;
        (rows.raw_events.find((x) => x.id === idFor(businessId, `raw:payments:${pay.ext}`))!.payload as { payoutRef?: string }).payoutRef = ext;
      }
      payout(ext, monday.minus({ days: 1 }).endOf("day"), monday, week.reduce((s, x) => s + x.gross, 0), fees, 0, refs, siteConn, "CARD PROCESSOR DEPOSIT");
      week = [];
    };
    for (let d = start; d <= today; d = d.plus({ days: 1 })) {
      if (d.weekday === 1 && d > weekStart) { flush(d); weekStart = d; }
      const n = r.chance(0.55) ? r.int(1, 3) : 0;
      for (let k = 0; k < n; k++) {
        const at = d.set({ hour: r.int(7, 22), minute: r.int(0, 59) });
        if (at > now) break;
        week.push(payment(at, null, [{ kind: "digital_sale", amountMinor: SITE_LICENCE_MINOR }], "card", siteConn));
      }
    }
  }

  // Client work, invoiced and paid by bank transfer every month or two.
  const transferIns: PaymentRec[] = [];
  if (invoices) {
    for (const m of monthStarts) {
      if (!r.chance(0.6)) continue;
      const at = onDay(m, r.int(10, 26)).set({ hour: 10 });
      if (at > now) continue;
      const client = r.pick(clients);
      const tender = channels.has("transfer") ? "transfer" : "check";
      transferIns.push(payment(at, client, [{ kind: "service", amountMinor: r.int(12, 40) * 10000 }], tender, null));
    }
  }

  // ------------------------------------------------------------ expenses
  interface ExpenseRec { id: string; date: DateTime; amount: number; account: string | null; bankText: string }
  const expenses: ExpenseRec[] = [];
  const receiptCategories = new Set(Object.entries(input.categories)
    .filter(([k]) => k.startsWith("exp_") || k.startsWith("cogs_") || k === "asset_equipment").map(([, v]) => v));
  let expenseSeq = 0;
  function expense(date: DateTime, vendorKey: string, lines: { category: string | null; amountMinor: number; useBps?: number; label?: string }[],
    account: string | null, opts: { memo?: string; bankText?: string; app?: boolean } = {}) {
    if (date > today) return;
    const ext = `exp-${String(++expenseSeq).padStart(4, "0")}`;
    const id = idFor(businessId, `expense:${ext}`);
    const v = payee(vendorKey);
    const amount = lines.reduce((s, l) => s + l.amountMinor, 0);
    const at = date.set({ hour: 12 });
    const draft: CanonicalRecord = {
      type: "expense", externalId: ext, incurredOn: isoDate(date), vendorRef: v.ext, paymentAccountId: account ?? undefined,
      amountMinor: amount, memo: opts.memo,
      lines: lines.map((l, i) => ({ key: String(i + 1), categoryId: l.category ?? undefined, amountMinor: l.amountMinor, businessUseBps: l.useBps ?? 10000 })),
    };
    rows.expenses.push({
      id, business_id: businessId, incurred_on: isoDate(date), vendor_party_id: v.id, payment_account_id: account, currency,
      amount_minor: amount, memo: opts.memo ?? null, source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("expenses", id, draft, at), app_id: opts.app && store ? appId : null, ...stamp(at),
    });
    lines.forEach((l, i) => rows.expense_lines.push({
      id: idFor(businessId, `expline:${ext}:${i + 1}`), business_id: businessId, expense_id: id, line_key: String(i + 1),
      category_id: l.category, amount_minor: l.amountMinor, business_use_bps: l.useBps ?? 10000,
    }));
    const threshold = input.tax.receiptThresholdMinor ?? 0;
    if (lines.some((l) => l.category !== null && receiptCategories.has(l.category)) && amount >= threshold && r.chance(0.95)) {
      receipts.push({
        expenseId: id, vendor: v.name, date: isoDate(date), totalMinor: amount,
        items: lines.map((l) => ({ label: l.label ?? opts.memo ?? "Purchase", amountMinor: l.amountMinor })),
        uploadedAt: date.plus({ days: r.int(0, 3) }).set({ hour: 17 }).toUTC().toISO()!,
      });
    }
    expenses.push({ id, date, amount, account, bankText: opts.bankText ?? v.bank });
  }
  const cents = (lo: number, hi: number) => r.int(lo, hi) * 100 + r.pick([0, 0, 25, 49, 50, 99]);

  for (const m of monthStarts) {
    if (where.has("own_space")) expense(onDay(m, 1), "landlord", [{ category: cat("exp_rent"), amountMinor: 90000 }], checking, { memo: "Office rent" });
    else if (where.has("rented_space")) expense(onDay(m, 1), "cowork", [{ category: cat("exp_rent"), amountMinor: 25000 }], creditCard, { memo: "Coworking membership" });
    if (where.has("home") && has("home_rent")) {
      expense(onDay(m, 1), "landlord", [{ category: cat("home_rent"), amountMinor: 195000 }], checking, { memo: "Home rent (whole home)" });
      expense(onDay(m, 14), "power", [{ category: cat("home_utilities"), amountMinor: cents(140, 230) }], checking, { memo: "Home electric and gas (whole home)" });
    }
    expense(onDay(m, 2), "hosting", [{ category: cat("exp_hosting"), amountMinor: cents(20, 65) }], creditCard, { memo: "Hosting and database" });
    expense(onDay(m, 4), "ai", [{ category: cat("exp_ai"), amountMinor: cents(20, 140) }], creditCard, { memo: "AI API usage" });
    expense(onDay(m, 6), "design", [{ category: cat("exp_software"), amountMinor: 2900 }], creditCard, { memo: "Design tool" });
    expense(onDay(m, 9), "ads", [{ category: cat("exp_advertising"), amountMinor: cents(50, 200), label: "Search ads" }], creditCard, { memo: "App search ads", app: true });
    expense(onDay(m, 18), "phone", [{ category: cat("exp_phone"), amountMinor: 9450, useBps: 7500 }], creditCard, { memo: "Phone and internet" });
    expense(m.endOf("month").startOf("day"), "bank", [{ category: cat("exp_bank_fees"), amountMinor: 1500 }], checking, { memo: "Monthly service fee" });
    expense(onDay(m, 25), "bank", [{ category: cat("eq_draws"), amountMinor: 150000 }], checking, { memo: "Owner draw", bankText: "TRANSFER TO OWNER SAVINGS" });
    if (contractors && r.chance(0.5)) expense(onDay(m, 20), "contractor", [{ category: cat("exp_contractors"), amountMinor: r.int(6, 14) * 10000 }], checking, { memo: "Design work, invoice", bankText: "TRANSFER TO JORDAN EXAMPLE" });
  }
  const y = start.year;
  const on = (month: number, day: number) => DateTime.fromObject({ year: y, month, day }, { zone: tz });
  expense(on(1, 10), "devprogram", [{ category: cat("exp_dev_program"), amountMinor: 9900, label: "Developer program, one year" }], creditCard, { memo: "Developer program renewal" });
  expense(on(1, 28), "cpa", [{ category: cat("exp_professional"), amountMinor: 45000, label: "Year-end bookkeeping review" }], checking, { memo: "Bookkeeping review" });
  expense(on(2, 14), "laptop", [{ category: cat("asset_equipment"), amountMinor: 239900, label: "Laptop for development" }], creditCard, { memo: "New laptop" });
  expense(on(3, 21), "domains", [{ category: cat("exp_domains"), amountMinor: 4500, label: "Two domains, one year" }], creditCard, { memo: "Domain renewals" });
  expense(on(4, 8), "insurance", [{ category: cat("exp_insurance"), amountMinor: 42000 }], checking, { memo: "Business liability insurance, one year" });
  expense(on(5, 12), "course", [{ category: cat("exp_education"), amountMinor: 19900, label: "Online course" }], creditCard, { memo: "Course on app design" });
  for (const [month, day] of [[3, 6], [6, 19], [10, 2]] as const)
    expense(on(month, day), "cafe", [{ category: cat("exp_meals"), amountMinor: cents(30, 70), label: "Lunch with a client" }], creditCard, { memo: "Client lunch" });

  // Estimated tax payments, when the owner chose a set-aside rate.
  if (input.tax.setAsideBps !== null) {
    const sched = input.tax.estimatePeriods === "uneven"
      ? [[1, 4, 4, 15], [4, 6, 6, 15], [6, 9, 9, 15]]
      : [[1, 4, 4, 15], [4, 7, 7, 15], [7, 10, 10, 15]];
    for (const [fm, tm, dm, dd] of sched as [number, number, number, number][]) {
      const from = DateTime.fromObject({ year: y, month: fm, day: 1 }, { zone: tz });
      const to = DateTime.fromObject({ year: y, month: tm, day: 1 }, { zone: tz });
      const due = DateTime.fromObject({ year: y, month: dm, day: dd }, { zone: tz });
      if (due > today) continue;
      const income = rows.payments.filter((x) => DateTime.fromISO(x.occurred_at as string) >= from && DateTime.fromISO(x.occurred_at as string) < to)
        .reduce((s, x) => s + (x.gross_minor as number), 0);
      const spent = expenses.filter((e) => e.date >= from && e.date < to).reduce((s, e) => s + e.amount, 0);
      const amount = Math.floor(pct(Math.max(0, income - spent), input.tax.setAsideBps) / 5000) * 5000;
      if (amount > 0) expense(due, "treasury", [{ category: cat("eq_estimated_tax"), amountMinor: amount }], checking, { memo: "Estimated tax payment" });
    }
  }

  // A recent purchase nobody has categorized yet.
  expense(today.minus({ days: 3 }), "market", [{ category: null, amountMinor: 2380 }], null, { memo: "Snacks for a meetup" });

  // Home workspace facts, for a business run from home.
  if (where.has("home") && has("home_rent")) {
    for (let yr = start.year; yr <= today.year; yr++) {
      rows.home_office_facts.push({
        business_id: businessId, tax_year: yr, workspace_sq_ft: 120, home_sq_ft: 1300, months_used: yr === today.year ? today.month : 12,
        used_only_for_business: true, note: "Spare bedroom used as an office (sample)", updated_by: userId,
      });
    }
  }

  // ------------------------------------------------------------ bank lines
  let bankSeq = 0;
  function bankLine(account: string, date: DateTime, amount: number, description: string, match: { payout?: string; expense?: string; payment?: string } = {}) {
    if (date > today) return null;
    const ext = `bank-${String(++bankSeq).padStart(5, "0")}`;
    const id = idFor(businessId, `bank:${ext}`);
    const at = date.set({ hour: 6 });
    rows.bank_transactions.push({
      id, business_id: businessId, account_id: account, posted_on: isoDate(date), currency, amount_minor: amount, description,
      matched_payout_id: match.payout ?? null, matched_expense_id: match.expense ?? null, matched_payment_id: match.payment ?? null,
      source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("bank_transactions", id, { type: "bank_transaction", externalId: ext, accountId: account, postedOn: isoDate(date), amountMinor: amount, description }, at, {}, bankConn),
      ...stamp(at),
    });
    return id;
  }
  const dismiss = (recordId: string, at: DateTime) => rows.review_dismissals.push({
    id: idFor(businessId, `dismiss:${recordId}`), business_id: businessId, kind: "bank_line", record_table: "bank_transactions",
    record_id: recordId, reason: "transfer", dismissed_by: userId, dismissed_at: at.toUTC().toISO(),
  });

  if (bank) {
    // Deposits land on the arrival date. The newest isn't matched yet, so the inbox suggests it.
    const landed = payouts.filter((x) => x.arrival <= today).sort((a, b) => a.arrival.toMillis() - b.arrival.toMillis());
    landed.forEach((po, i) => bankLine(checking, po.arrival, po.net, po.label, i === landed.length - 1 ? {} : { payout: po.id }));
    const paid = expenses.filter((e) => e.account);
    const lastCard = paid.filter((e) => e.account === creditCard).slice(-1)[0];
    for (const e of paid) {
      const posted = e.account === creditCard ? e.date : e.date.plus({ days: r.int(0, 2) });
      bankLine(e.account!, posted > today ? today : posted, -e.amount, e.bankText, e === lastCard ? {} : { expense: e.id });
    }
    for (const pay of transferIns) bankLine(checking, pay.at.startOf("day"), pay.gross, "TRANSFER FROM CLIENT", { payment: pay.id });
    for (const m of monthStarts.slice(1)) {
      const prev = m.minus({ months: 1 });
      const owed = expenses.filter((e) => e.account === creditCard && e.date.hasSame(prev, "month")).reduce((s, e) => s + e.amount, 0);
      const date = onDay(m, 6);
      if (owed === 0 || date > today) continue;
      const out = bankLine(checking, date, -owed, "PAYMENT TO BUSINESS CARD");
      const inn = bankLine(creditCard, date, owed, "PAYMENT RECEIVED THANK YOU");
      if (out) dismiss(out, date.plus({ days: 1 }));
      if (inn) dismiss(inn, date.plus({ days: 1 }));
    }
    // A few recent lines nobody has looked at, for the inbox.
    bankLine(creditCard, today.minus({ days: 1 }), -1999, "SAMPLE CLOUD HOSTING");
    bankLine(creditCard, today.minus({ days: 4 }), -1425, "CORNER CAFE SAMPLE");
  }

  // A rule the owner set up: hosting bills go to hosting.
  rows.categorization_rules.push({
    id: idFor(businessId, "rule:hosting"), business_id: businessId, name: "Hosting bills", priority: 100,
    conditions: { applies_to: "bank_transaction", description_contains: "SAMPLE CLOUD", direction: "out" },
    category_id: cat("exp_hosting"), active: true, auto_apply: false, vendor_party_id: payee("hosting").id, ...stamp(start),
  });

  return {
    rows,
    receipts,
    summary: {
      from: isoDate(start), to: isoDate(today), payments: rows.payments.length, expenses: rows.expenses.length,
      bankLines: rows.bank_transactions.length, deposits: rows.payouts.length,
    },
  };
}
