// Sample books for a demo business, shaped by its onboarding answers.
//
// Pure: given the answers, the business's categories and rates, and "now", it
// returns every row to insert, already linked by id. Nothing here touches the
// database or names a platform: card activity comes from "the card
// processor", bank lines from "the bank". Every name is obviously made up.
//
// Each sourced record also gets the canonical draft it would have arrived as
// (stored on its raw event, source "demo"), so the rows look exactly like
// records the ledger wrote from a source. The same random seed and "now" give
// the same books.

import { createHash } from "node:crypto";
import { DateTime } from "luxon";
import type { CanonicalRecord } from "../canonical";
import { isBusinessType } from "../business-types";
import { DEMO_FLAVORS } from "./flavors";
import { generateMarketplaceBooks } from "./marketplace";
import { generateAppBooks } from "./apps";

export const DEMO_SOURCE = "demo";

export interface DemoProfile {
  /** wellness | hair | beauty | fitness | other. Leave out for wellness. */
  businessType?: string | null;
  /** own_space | rented_space | home | clients, or null when not sure (a space of its own). */
  workLocations?: string[] | null;
  sellsRetail: boolean | null;
  collectsSalesTax: boolean | null;
  sellsGiftCards: boolean | null;
  sellsPackages: boolean | null;
  /** owner_only | employees | contractors | room_renters | mixed, or null when not sure. */
  practitionerArrangement: string | null;
  /** null = not answered: every channel. */
  paymentChannels: string[] | null;
  /** automatic | statement_upload | none, or null when not sure. */
  bankFeedMode: string | null;
  /** Marketplace sellers: resale | made | royalties, or null when not answered. */
  marketplaceSells?: string[] | null;
  /** Marketplace sellers who also sell their own things on the same account. */
  sellsPersonalItems?: boolean | null;
}

export interface DemoTaxSettings {
  salesTaxFiling: "monthly" | "quarterly" | "yearly" | null;
  taxableDefault: "products" | "services" | "both" | "none" | null;
  giftCardTracking: "total" | "per_card";
  setAsideBps: number | null;
  estimatePeriods: "quarters" | "uneven";
  receiptThresholdMinor: number | null;
}

export interface DemoInput {
  businessId: string;
  userId: string;
  timeZone: string;
  currency: string;
  now: Date;
  profile: DemoProfile;
  tax: DemoTaxSettings;
  /** The business's named rates, first = the default. Empty when it doesn't collect sales tax. */
  rates: { id: string; rateMilliPct: number }[];
  /** Category id by template key (inc_massage, exp_rent, ...). */
  categories: Record<string, string>;
  /** Default category id by purpose (payment_line:service, fee:processor, ...). */
  defaults: Record<string, string>;
}

type Row = Record<string, unknown>;

/** A receipt to draw and upload for an expense. */
export interface ReceiptPlan {
  expenseId: string;
  vendor: string;
  date: string;
  items: { label: string; amountMinor: number }[];
  totalMinor: number;
  uploadedAt: string;
}

export interface DemoDataset {
  rows: Record<DemoTable, Row[]>;
  receipts: ReceiptPlan[];
  /** What was made, for the welcome note and tests. */
  summary: { from: string; to: string; payments: number; expenses: number; bankLines: number; deposits: number };
}

export const DEMO_TABLES = [
  "connections", "raw_events", "accounts", "parties", "apps", "app_products", "gift_cards", "payouts", "payments", "payment_lines", "payment_tenders",
  "client_packages", "package_redemptions", "refunds", "refund_lines", "fees", "payout_items", "expenses",
  "expense_lines", "item_lots", "items", "bank_transactions", "categorization_rules", "review_dismissals", "external_refs",
  "home_office_facts", "mileage_trips",
] as const;
export type DemoTable = (typeof DEMO_TABLES)[number];

// ---------------------------------------------------------------------------
// Made-up names and price lists
// ---------------------------------------------------------------------------

const FIRST = ["Alex", "Bailey", "Cameron", "Dakota", "Emerson", "Finley", "Harper", "Jamie", "Kendall", "Logan",
  "Marley", "Noel", "Oakley", "Parker", "Quinn", "Reese", "Sawyer", "Skyler", "Taylor", "Rowan"];
const LAST = ["Example", "Sample", "Placeholder", "Madeup", "Pretend", "Fictional", "Testwell", "Notreal"];

const PRACTITIONER_NAMES = ["Avery Sample", "Jordan Example", "Morgan Placeholder", "Riley Demo", "Casey Fictional"];

const CARD_BRANDS = ["visa", "visa", "visa", "mastercard", "mastercard", "amex", "discover"];

interface Vendor { key: string; name: string; bank: string }
const BASE_VENDORS: Vendor[] = [
  { key: "landlord", name: "Sample Property Management", bank: "SAMPLE PROPERTY MGMT RENT" },
  { key: "power", name: "Brightline Power (sample)", bank: "BRIGHTLINE POWER SAMPLE" },
  { key: "phone", name: "Example Mobile (sample)", bank: "EXAMPLE MOBILE SAMPLE" },
  { key: "software", name: "Sample Scheduling Software", bank: "SAMPLE SCHEDULING SW" },
  { key: "insurance", name: "Placeholder Mutual Insurance", bank: "PLACEHOLDER MUTUAL INS" },
  { key: "linens", name: "Fresh Linen Co (sample)", bank: "FRESH LINEN CO SAMPLE" },
  { key: "supplies", name: "Lavender Lane Supply (sample)", bank: "LAVENDER LANE SUPPLY" },
  { key: "wholesale", name: "Sample Wellness Wholesale", bank: "SAMPLE WELLNESS WHOLESALE" },
  { key: "ads", name: "Sample Neighborhood Ads", bank: "SAMPLE NEIGHBORHOOD ADS" },
  { key: "cleaning", name: "Sparkle Sample Cleaning", bank: "SPARKLE SAMPLE CLEANING" },
  { key: "education", name: "Example Massage Institute", bank: "EXAMPLE MASSAGE INST" },
  { key: "city", name: "City of Sampleton Licensing", bank: "CITY OF SAMPLETON" },
  { key: "cpa", name: "Example Bookkeeping Co", bank: "EXAMPLE BOOKKEEPING CO" },
  { key: "bank", name: "First Sample Bank", bank: "MONTHLY SERVICE FEE" },
  { key: "cafe", name: "Corner Cafe (sample)", bank: "CORNER CAFE SAMPLE" },
  { key: "tables", name: "Example Table Works", bank: "EXAMPLE TABLE WORKS" },
  { key: "payroll", name: "Sample Payroll Service", bank: "SAMPLE PAYROLL SVC" },
  { key: "state", name: "State Revenue Department (sample)", bank: "STATE REVENUE DEPT SAMPLE" },
  { key: "treasury", name: "Estimated tax payment (sample)", bank: "ESTIMATED TAX PMT SAMPLE" },
  { key: "hardware", name: "Sample Hardware Store", bank: "SAMPLE HARDWARE STORE" },
  { key: "market", name: "Corner Market (sample)", bank: "CORNER MARKET SAMPLE" },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A small seeded random source (mulberry32), so a business's books are repeatable. */
export function rng(seed: string) {
  let a = createHash("sha256").update(seed).digest().readUInt32LE(0);
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
    weighted: <T extends { weight: number }>(xs: readonly T[]): T => {
      let r = next() * xs.reduce((s, x) => s + x.weight, 0);
      for (const x of xs) if ((r -= x.weight) < 0) return x;
      return xs[xs.length - 1]!;
    },
  };
}

/** A UUID derived from the business and a name, so ids are stable and never collide across businesses. */
export function idFor(businessId: string, name: string): string {
  const h = createHash("sha256").update(`${businessId}:${name}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const pct = (minor: number, bps: number) => Math.round((minor * bps) / 10000);
const isoDate = (d: DateTime) => d.toISODate()!;

/** US holidays the center is closed (all fake businesses keep the same ones). */
function closed(d: DateTime): boolean {
  if (d.weekday === 7) return true;
  const md = d.toFormat("MM-dd");
  if (md === "01-01" || md === "07-04" || md === "12-25") return true;
  // Thanksgiving: fourth Thursday of November.
  return d.month === 11 && d.weekday === 4 && d.day >= 22 && d.day <= 28;
}

/** The next weekday after a date, when a card processor deposit lands. */
function nextWeekday(d: DateTime): DateTime {
  let n = d.plus({ days: 1 });
  while (n.weekday > 5) n = n.plus({ days: 1 });
  return n;
}

// ---------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------

export function generateDemoBooks(input: DemoInput): DemoDataset {
  // Apps and digital products sell through stores, not visits: their own generator.
  if (input.profile.businessType === "software") return generateAppBooks(input);
  // Marketplace sellers sell items through marketplaces: their own generator too.
  if (input.profile.businessType === "marketplace") return generateMarketplaceBooks(input);
  const { businessId, userId, currency } = input;
  const tz = input.timeZone;
  const r = rng(`${businessId}:demo`);
  const now = DateTime.fromJSDate(input.now, { zone: tz });
  const today = now.startOf("day");
  // From January 1: this year once it's April, otherwise last year too, so
  // there is always at least a quarter of history and a full year at tax time.
  const start = DateTime.fromObject({ year: now.month >= 4 ? now.year : now.year - 1, month: 1, day: 1 }, { zone: tz });

  // What the answers turn on. "Not sure yet" keeps a feature, as the app's screens do.
  const p = input.profile;
  // Where the work happens. Not answered: a space of its own, as before.
  const where = new Set(p.workLocations ?? ["own_space"]);
  const atHome = where.has("home");
  const rentedSpace = where.has("rented_space") && !where.has("own_space");
  const ownSpace = where.has("own_space") || (!atHome && !rentedSpace);
  const travels = where.has("clients") || atHome;
  const flavorType = isBusinessType(p.businessType) ? p.businessType : "wellness";
  const flavor = DEMO_FLAVORS[flavorType === "software" || flavorType === "marketplace" ? "other" : flavorType]; // neither gets here
  const { services: SERVICES, products: PRODUCTS, packages: PACKAGES, membership: MEMBERSHIP, roomRentMinor: ROOM_RENT_MINOR, memos } = flavor;
  const VENDORS: Vendor[] = [
    ...BASE_VENDORS.map((v) => ({ ...v, ...flavor.vendors[v.key] })),
    ...flavor.extraVendors,
  ];
  const retail = p.sellsRetail !== false;
  const salesTax = p.collectsSalesTax !== false && input.rates.length > 0;
  const giftCards = p.sellsGiftCards !== false;
  const packages = p.sellsPackages !== false;
  const arrangement = p.practitionerArrangement ?? "mixed";
  const channels = new Set(p.paymentChannels ?? ["card_processor", "booking_platform", "cash", "check", "transfer"]);
  const cards = channels.has("card_processor") || channels.has("booking_platform") || channels.size === 0;
  const bank = p.bankFeedMode !== "none";
  const perCard = input.tax.giftCardTracking === "per_card";
  const rate = input.rates[0];
  const taxDefault = input.tax.taxableDefault;
  // Products are taxed unless the owner said only services are; services only when they said so.
  const productsTaxed = salesTax && taxDefault !== "services";
  const servicesTaxed = salesTax && (taxDefault === "services" || taxDefault === "both");
  const cat = (key: string) => {
    const id = input.categories[key];
    if (!id) throw new Error(`Category ${key} is missing`);
    return id;
  };
  const def = (purpose: string) => input.defaults[purpose] ?? null;

  const rows = Object.fromEntries(DEMO_TABLES.map((t) => [t, [] as Row[]])) as unknown as Record<DemoTable, Row[]>;
  const receipts: ReceiptPlan[] = [];
  /** Stores the draft a record arrived as and the link back to it; returns the raw event id. */
  const rawByKey = new Map<string, Row>();
  const refByKey = new Map<string, Row>();
  function sourced(table: string, recordId: string, draft: CanonicalRecord, at: DateTime, details: Row = {}, connection: string | null = null): string {
    const rawId = idFor(businessId, `raw:${table}:${draft.externalId}`);
    const raw: Row = {
      id: rawId, business_id: businessId, connection_id: connection, source: DEMO_SOURCE, external_id: draft.externalId,
      payload: draft, received_at: at.toUTC().toISO(), received_by: userId, normalized_at: at.toUTC().toISO(),
    };
    rows.raw_events.push(raw);
    if ("review" in draft && draft.review) details = { ...details, review: draft.review };
    const ref: Row = {
      id: idFor(businessId, `ref:${table}:${draft.externalId}`), business_id: businessId, record_table: table,
      record_id: recordId, source: DEMO_SOURCE, external_id: draft.externalId, raw_event_id: rawId, details,
      created_at: at.toUTC().toISO(),
    };
    rows.external_refs.push(ref);
    rawByKey.set(`${table}:${draft.externalId}`, raw);
    refByKey.set(`${table}:${draft.externalId}`, ref);
    return rawId;
  }
  const stamp = (at: DateTime) => ({ created_by: userId, created_at: at.toUTC().toISO() });

  // ------------------------------------------------------------ sources
  // Card activity and bank lines arrive from sample sources, so reports group
  // them as they would a connected processor or bank. They hold no sign-in,
  // so nothing ever tries to sync them. Cash, checks and expenses were typed in.
  const cardConn = idFor(businessId, "connection:cards");
  const bankConn = idFor(businessId, "connection:bank");
  const connection = (id: string, name: string) => rows.connections.push({
    id, business_id: businessId, adapter_key: DEMO_SOURCE, display_name: name, status: "active", settings: {},
    connected_by: userId, last_synced_at: now.toUTC().toISO(), created_at: start.toUTC().toISO(),
  });

  // ------------------------------------------------------------ accounts
  const checking = idFor(businessId, "account:checking");
  const creditCard = idFor(businessId, "account:card");
  rows.accounts.push(
    { id: checking, business_id: businessId, type: "checking", nickname: "Business checking (sample)", last_four: "4821", currency },
    { id: creditCard, business_id: businessId, type: "credit_card", nickname: "Business credit card (sample)", last_four: "7730", currency },
  );

  // ------------------------------------------------------------ people
  const partyIds = new Map<string, string>();
  function party(ext: string, type: "client" | "vendor" | "practitioner", name: string, extra: Row = {}): string {
    const id = idFor(businessId, `party:${ext}`);
    const draft: CanonicalRecord = { type: "party", externalId: ext, partyType: type, displayName: name, is1099Contractor: extra.is_1099_contractor === true };
    rows.parties.push({
      id, business_id: businessId, type, display_name: name, email: null, phone: null, is_1099_contractor: false,
      pay_arrangement: null, w9_on_file: false, source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("parties", id, draft, start), ...stamp(start), ...extra,
    });
    partyIds.set(ext, id);
    return id;
  }

  interface Practitioner { ext: string; id: string; name: string; arrangement: "employee" | "contractor" | "room_renter"; weight: number }
  const layouts: Record<string, Practitioner["arrangement"][]> = {
    owner_only: [],
    employees: ["employee", "employee", "employee"],
    contractors: ["contractor", "contractor", "contractor"],
    room_renters: ["room_renter", "room_renter"],
    mixed: ["employee", "contractor", "contractor", "room_renter"],
  };
  const practitioners: Practitioner[] = (layouts[arrangement] ?? layouts.mixed!).map((a, i) => {
    const ext = `practitioner-${i + 1}`;
    const name = PRACTITIONER_NAMES[i]!;
    // One contractor still owes a W-9, so the Practitioners screen has something to flag.
    const w9 = a !== "contractor" || i !== 2;
    const id = party(ext, "practitioner", name, {
      pay_arrangement: a, w9_on_file: a === "employee" ? false : w9, is_1099_contractor: a === "contractor",
    });
    return { ext, id, name, arrangement: a, weight: [5, 4, 3, 2, 2][i]! };
  });
  /** Practitioners who treat the business's own clients. Room renters keep their own. */
  const treating = practitioners.filter((x) => x.arrangement !== "room_renter");
  const renters = practitioners.filter((x) => x.arrangement === "room_renter");

  const clientNames: string[] = [];
  for (let i = 0; clientNames.length < 64; i++) clientNames.push(`${FIRST[i % FIRST.length]} ${LAST[(i * 7 + Math.floor(i / FIRST.length)) % LAST.length]}`);
  const clients = [...new Set(clientNames)].map((name, i) => ({ ext: `client-${i + 1}`, name, id: party(`client-${i + 1}`, "client", name) }));
  const regulars = clients.slice(0, 24);

  // Who an expense pays: a vendor by key, or a practitioner as "practitioner:<ext>".
  interface Payee { id: string; ext: string; name: string; bank: string }
  const payees = new Map<string, Payee>();
  for (const v of VENDORS) payees.set(v.key, { id: party(`vendor-${v.key}`, "vendor", v.name), ext: `vendor-${v.key}`, name: v.name, bank: v.bank });
  for (const x of practitioners) payees.set(`practitioner:${x.ext}`, { id: x.id, ext: x.ext, name: x.name, bank: `TRANSFER TO ${x.name.toUpperCase()}` });
  const payee = (key: string) => {
    const found = payees.get(key);
    if (!found) throw new Error(`No sample payee ${key}`);
    return found;
  };

  // ------------------------------------------------------------ payments
  interface Line {
    kind: string; amountMinor: number; practitioner?: Practitioner; categoryId?: string; taxable?: boolean;
    rateId?: string; giftCardExt?: string; pkg?: { name: string; kind: "package" | "membership"; sessions: number; expiresOn?: string };
  }
  interface Tender { tender: string; amountMinor: number; giftCardExt?: string }
  interface PaymentRec { ext: string; id: string; at: DateTime; gross: number; lineIds: string[]; lines: Line[]; cardMinor: number; payoutExt?: string; taxMinor: number }
  const payments: PaymentRec[] = [];
  const giftCardIds = new Map<string, string>();
  const transferIns: PaymentRec[] = [];
  let paymentSeq = 0;

  function lineCategory(l: Line): string | null {
    return l.categoryId ?? def(`payment_line:${l.kind}`);
  }

  /** Adds sales tax for the taxable lines, then writes the payment, its lines, tenders and any package. */
  function payment(at: DateTime, client: { ext: string; id: string } | null, lines: Line[], pay: (gross: number) => Tender[], review?: string): PaymentRec {
    if (salesTax && rate) {
      const base = lines.filter((l) => l.taxable).reduce((s, l) => s + l.amountMinor, 0);
      const tax = Math.round((base * rate.rateMilliPct) / 100000);
      if (tax > 0) lines.push({ kind: "sales_tax", amountMinor: tax, rateId: rate.id });
    }
    const gross = lines.reduce((s, l) => s + l.amountMinor, 0);
    const tenders = pay(gross);
    const ext = `pay-${String(++paymentSeq).padStart(5, "0")}`;
    const id = idFor(businessId, `payment:${ext}`);
    const brand = r.pick(CARD_BRANDS);
    const lastFour = String(r.int(1000, 9999));
    const draft: CanonicalRecord = {
      type: "payment", externalId: ext, occurredAt: at.toUTC().toISO()!, partyRef: client?.ext, status: "completed", grossMinor: gross,
      lines: lines.map((l, i) => ({
        key: String(i + 1), kind: l.kind as never, amountMinor: l.amountMinor, quantity: 1, practitionerRef: l.practitioner?.ext,
        categoryId: l.categoryId, taxable: l.taxable, salesTaxRateId: l.rateId, giftCardRef: l.giftCardExt,
        package: l.pkg ? { name: l.pkg.name, kind: l.pkg.kind, sessions: l.pkg.sessions, expiresOn: l.pkg.expiresOn } : undefined,
      })),
      tenders: tenders.map((t, i) => ({
        key: String(i + 1), tender: t.tender as never, amountMinor: t.amountMinor, giftCardRef: t.giftCardExt,
        ...(t.tender === "card" ? { cardBrand: brand, cardLastFour: lastFour } : {}),
      })),
      review,
    };
    const rawId = sourced("payments", id, draft, at, {}, tenders.some((t) => t.tender === "card") ? cardConn : null);
    rows.payments.push({
      id, business_id: businessId, occurred_at: at.toUTC().toISO(), party_id: client?.id ?? null, status: "completed", currency,
      gross_minor: gross, source: DEMO_SOURCE, external_id: ext, raw_event_id: rawId, ...stamp(at),
    });
    const lineIds: string[] = [];
    lines.forEach((l, i) => {
      const lineId = idFor(businessId, `line:${ext}:${i + 1}`);
      lineIds.push(lineId);
      rows.payment_lines.push({
        id: lineId, business_id: businessId, payment_id: id, line_key: String(i + 1), kind: l.kind, amount_minor: l.amountMinor,
        quantity: 1, practitioner_party_id: l.practitioner?.id ?? null, category_id: lineCategory(l),
        taxable: l.taxable ?? null, sales_tax_rate_id: l.rateId ?? null,
        gift_card_id: l.giftCardExt ? giftCardIds.get(l.giftCardExt) ?? null : null,
      });
      if (l.pkg) {
        rows.client_packages.push({
          id: idFor(businessId, `package:${ext}:${i + 1}`), business_id: businessId, kind: l.pkg.kind, name: l.pkg.name,
          party_id: client?.id ?? null, payment_line_id: lineId, sessions_total: l.pkg.sessions, price_minor: l.amountMinor,
          currency, sold_at: at.toUTC().toISO(), expires_on: l.pkg.expiresOn ?? null, ...stamp(at),
        });
      }
    });
    tenders.forEach((t, i) => {
      rows.payment_tenders.push({
        id: idFor(businessId, `tender:${ext}:${i + 1}`), business_id: businessId, payment_id: id, tender_key: String(i + 1),
        tender: t.tender, amount_minor: t.amountMinor, card_brand: t.tender === "card" ? brand : null,
        card_last_four: t.tender === "card" ? lastFour : null, gift_card_id: t.giftCardExt ? giftCardIds.get(t.giftCardExt) ?? null : null,
      });
    });
    const cardMinor = tenders.filter((t) => t.tender === "card").reduce((s, t) => s + t.amountMinor, 0);
    const rec: PaymentRec = { ext, id, at, gross, lineIds, lines, cardMinor, taxMinor: lines.filter((l) => l.kind === "sales_tax").reduce((s, l) => s + l.amountMinor, 0) };
    payments.push(rec);
    return rec;
  }

  // How a client pays, among the ways the business said it takes money.
  const methods = [
    { tender: "card", weight: cards ? 80 : 0 },
    { tender: "cash", weight: channels.has("cash") ? 10 : 0 },
    { tender: "check", weight: channels.has("check") ? 3 : 0 },
    { tender: "transfer", weight: channels.has("transfer") ? 6 : 0 },
  ].filter((m) => m.weight > 0);
  if (methods.length === 0) methods.push({ tender: "card", weight: 1 });
  const nonCard = methods.filter((m) => m.tender !== "card");
  const single = (tender: string) => (gross: number): Tender[] => [{ tender, amountMinor: gross }];

  // Gift cards: what's left on each, so redemptions never overspend.
  const cardBalances = new Map<string, { left: number; soldAt: DateTime }>();
  let giftSeq = 0;
  function sellGiftCard(at: DateTime) {
    const amount = r.pick([5000, 7500, 10000, 10000, 15000]);
    const buyer = r.pick(clients);
    let ref: string | undefined;
    const n = 1001 + giftSeq++;
    const ext = `gc-${n}`;
    if (perCard) {
      const id = idFor(businessId, `giftcard:${ext}`);
      const reference = `GC-${n}`;
      giftCardIds.set(ext, id);
      rows.gift_cards.push({
        id, business_id: businessId, reference, party_id: buyer.id, source: DEMO_SOURCE, external_id: ext,
        raw_event_id: sourced("gift_cards", id, { type: "gift_card", externalId: ext, reference, partyRef: buyer.ext }, at), ...stamp(at),
      });
      ref = ext;
    }
    cardBalances.set(ext, { left: amount, soldAt: at });
    payment(at, buyer, [{ kind: "gift_card_sale", amountMinor: amount, giftCardExt: ref }], cards ? single("card") : single(nonCard[0]!.tender));
  }

  // Packages and memberships: sessions left, used on later visits.
  interface Pkg { id: string; client: { ext: string; id: string }; total: number; used: number; price: number; earned: number; expires?: DateTime }
  const openPackages: Pkg[] = [];
  function sellPackage(at: DateTime, client: { ext: string; id: string }, spec: { name: string; sessions: number; priceMinor: number }, kind: "package" | "membership", expires?: DateTime) {
    payment(at, client, [{ kind: "package_sale", amountMinor: spec.priceMinor, pkg: { name: spec.name, kind, sessions: spec.sessions, expiresOn: expires ? isoDate(expires) : undefined } }],
      cards ? single("card") : single(r.pick(nonCard).tender));
    const pkgRow = rows.client_packages[rows.client_packages.length - 1]!;
    openPackages.push({ id: pkgRow.id as string, client, total: spec.sessions, used: 0, price: spec.priceMinor, earned: 0, expires });
  }
  function useSession(pkg: Pkg, at: DateTime, practitioner?: Practitioner) {
    const left = pkg.total - pkg.used;
    const value = left === 1 ? pkg.price - pkg.earned : Math.min(pkg.price - pkg.earned, Math.round(pkg.price / pkg.total));
    pkg.used++;
    pkg.earned += value;
    rows.package_redemptions.push({
      id: idFor(businessId, `redeem:${pkg.id}:${pkg.used}`), business_id: businessId, client_package_id: pkg.id,
      occurred_at: at.toUTC().toISO(), sessions: 1, value_minor: value, practitioner_party_id: practitioner?.id ?? null,
      category_id: null, ...stamp(at),
    });
  }

  const pickPractitioner = () => (treating.length ? r.weighted(treating) : undefined);

  /** One client visit: a service, maybe a tip, a product or a discount, paid one of the business's ways. */
  function visit(at: DateTime) {
    const client = r.chance(0.7) ? r.pick(regulars) : r.pick(clients);
    const practitioner = pickPractitioner();
    // A client with sessions left uses one instead of paying.
    const pkg = openPackages.find((x) => x.client.id === client.id && x.used < x.total && (!x.expires || x.expires >= at));
    if (pkg && r.chance(0.8)) {
      useSession(pkg, at, practitioner);
      if (practitioner && cards && r.chance(0.45)) payment(at, client, [{ kind: "tip", amountMinor: r.pick([1000, 1500, 2000]), practitioner }], single("card"));
      return;
    }
    const svc = r.weighted(SERVICES);
    const lines: Line[] = [{ kind: "service", amountMinor: svc.priceMinor, practitioner, categoryId: cat(svc.template), ...(servicesTaxed && rate ? { taxable: true, rateId: rate.id } : {}) }];
    if (r.chance(0.06)) {
      lines.push({ kind: "discount", amountMinor: -pct(svc.priceMinor, 1500), ...(servicesTaxed && rate ? { taxable: true, rateId: rate.id } : {}) });
    }
    if (retail && r.chance(0.18)) {
      const prod = r.pick(PRODUCTS);
      lines.push({ kind: "product", amountMinor: prod.priceMinor, ...(productsTaxed && rate ? { taxable: true, rateId: rate.id } : {}) });
    }
    const method = r.weighted(methods).tender;
    // Tips go to the practitioner; clients add them on cards.
    if (practitioner && method === "card" && r.chance(0.72)) {
      lines.push({ kind: "tip", amountMinor: Math.round((svc.priceMinor * r.pick([15, 18, 20, 20, 22, 25])) / 100 / 100) * 100, practitioner });
    }
    // Sometimes a gift card pays, with cash or a check for the rest.
    // Cards are spent a while after they're bought, and some are still unspent.
    const usable = [...cardBalances.entries()].filter(([, b]) => b.left > 0 && at.diff(b.soldAt, "days").days > 10);
    if (giftCards && usable.length && r.chance(0.012)) {
      const [gcExt, card] = r.pick(usable);
      const bal = card.left;
      payment(at, client, lines, (gross) => {
        const fromCard = Math.min(bal, gross);
        card.left = bal - fromCard;
        const rest = gross - fromCard;
        const t: Tender[] = [{ tender: "gift_card", amountMinor: fromCard, giftCardExt: perCard ? gcExt : undefined }];
        if (rest > 0) t.push({ tender: nonCard.length ? r.pick(nonCard).tender : "cash", amountMinor: rest });
        return t;
      });
      return;
    }
    const rec = payment(at, client, lines, single(method));
    if (method === "transfer") transferIns.push(rec);
  }

  // Walk every day from January to now.
  const seasonal = [0.85, 1.05, 0.95, 1, 1, 0.95, 0.9, 0.95, 1, 1.05, 1.1, 1.25];
  const dayBase = [0, 4, 5, 5, 6, 7, 8, 0]; // by ISO weekday, Sunday closed
  const members = packages ? regulars.slice(0, 6) : [];
  for (let d = start; d <= today; d = d.plus({ days: 1 })) {
    if (d.day === 1) {
      // Room rent from practitioners who rent a room.
      for (const renter of renters) {
        const at = d.set({ hour: 10, minute: r.int(0, 50) });
        if (at > now) continue;
        const tender = channels.has("check") ? "check" : channels.has("transfer") ? "transfer" : cards ? "card" : "cash";
        const rec = payment(at, null, [{ kind: "room_rent", amountMinor: ROOM_RENT_MINOR, practitioner: renter }], single(tender));
        if (tender === "transfer") transferIns.push(rec);
      }
      // Members are billed on the first; the membership covers one session that month.
      for (const m of members) {
        const at = d.set({ hour: 8, minute: r.int(0, 30) });
        if (at > now) continue;
        sellPackage(at, m, MEMBERSHIP, "membership", d.endOf("month").startOf("day"));
      }
    }
    if (closed(d)) continue;
    const blackFriday = d.month === 11 && d.weekday === 5 && d.day >= 23 && d.day <= 29;
    const holidayGifts = (d.month === 12 && d.day <= 24) || (d.month === 2 && d.day >= 7 && d.day <= 14) || (d.month === 5 && d.day <= 10) || blackFriday;
    const count = Math.max(1, Math.round(dayBase[d.weekday]! * seasonal[d.month - 1]! + r.int(-2, 2)));
    const times = Array.from({ length: count }, () => d.set({ hour: r.int(9, 18), minute: r.pick([0, 0, 15, 30, 30, 45]) })).sort((a, b) => a.toMillis() - b.toMillis());
    for (const at of times) {
      if (at > now) break;
      visit(at);
    }
    if (giftCards) {
      const n = blackFriday ? r.int(4, 7) : holidayGifts ? (r.chance(0.6) ? r.int(1, 3) : 0) : r.chance(0.06) ? 1 : 0;
      for (let i = 0; i < n; i++) {
        const at = d.set({ hour: r.int(10, 17), minute: r.int(0, 59) });
        if (at <= now) sellGiftCard(at);
      }
    }
    if (packages && r.chance(0.14)) {
      const at = d.set({ hour: r.int(10, 17), minute: r.int(0, 59) });
      if (at <= now) sellPackage(at, r.pick(regulars.slice(6)), r.chance(0.7) ? PACKAGES[0]! : PACKAGES[1]!, "package");
    }
    // Members who haven't used this month's session yet.
    for (const m of members) {
      const mine = openPackages.find((x) => x.client.id === m.id && x.expires && x.expires.hasSame(d, "month") && x.used === 0);
      if (mine && r.chance(0.07)) {
        const at = d.set({ hour: r.int(9, 18), minute: 0 });
        if (at <= now) useSession(mine, at, pickPractitioner());
      }
    }
  }

  // ------------------------------------------------------------ refunds
  interface RefundRec { id: string; ext: string; at: DateTime; amount: number; payoutExt?: string }
  const refunds: RefundRec[] = [];
  const cardServicePayments = payments.filter((x) => x.cardMinor === x.gross && x.lines[0]?.kind === "service" && x.at < today.minus({ days: 10 }));
  const refundTargets = [0.12, 0.3, 0.48, 0.66, 0.85].map((f) => cardServicePayments[Math.floor(f * cardServicePayments.length)]).filter(Boolean) as PaymentRec[];
  refundTargets.forEach((pay, n) => {
    const partial = n === 2;
    // Reverse the service (half of it for the partial one) and its share of tax.
    const svc = pay.lines[0]!;
    const svcBack = partial ? Math.round(svc.amountMinor / 2) : svc.amountMinor;
    const parts: { key: string; amountMinor: number }[] = [{ key: "1", amountMinor: svcBack }];
    const taxIdx = pay.lines.findIndex((l) => l.kind === "sales_tax");
    if (taxIdx >= 0 && svc.taxable && rate) {
      const back = Math.min(pay.lines[taxIdx]!.amountMinor, Math.round((svcBack * rate.rateMilliPct) / 100000));
      if (back > 0) parts.push({ key: String(taxIdx + 1), amountMinor: back });
    }
    const amount = parts.reduce((s, x) => s + x.amountMinor, 0);
    let at = pay.at.plus({ days: r.int(1, 3) }).set({ hour: 11, minute: 5 });
    while (closed(at)) at = at.plus({ days: 1 });
    const ext = `refund-${n + 1}`;
    const id = idFor(businessId, `refund:${ext}`);
    const draft: CanonicalRecord = {
      type: "refund", externalId: ext, paymentRef: pay.ext, occurredAt: at.toUTC().toISO()!, amountMinor: amount, tender: "card",
      lines: parts.map((x, i) => ({ key: String(i + 1), paymentLineKey: x.key, amountMinor: x.amountMinor })),
      review: partial ? "Partial refund: check which lines it reverses" : undefined,
    };
    rows.refunds.push({
      id, business_id: businessId, payment_id: pay.id, occurred_at: at.toUTC().toISO(), currency, amount_minor: amount, tender: "card",
      source: DEMO_SOURCE, external_id: ext, raw_event_id: sourced("refunds", id, draft, at, {}, cardConn), ...stamp(at),
    });
    parts.forEach((x, i) => rows.refund_lines.push({
      id: idFor(businessId, `refundline:${ext}:${i + 1}`), business_id: businessId, refund_id: id, line_key: String(i + 1),
      payment_line_id: pay.lineIds[Number(x.key) - 1], amount_minor: x.amountMinor,
    }));
    refunds.push({ id, ext, at, amount });
  });

  // ------------------------------------------------------------ fees and deposits
  interface PayoutRec { ext: string; id: string; arrival: DateTime; net: number }
  const payouts: PayoutRec[] = [];
  if (cards) {
    const byDay = new Map<string, { pays: PaymentRec[]; refs: RefundRec[] }>();
    const bucket = (d: DateTime) => {
      const k = isoDate(d);
      if (!byDay.has(k)) byDay.set(k, { pays: [], refs: [] });
      return byDay.get(k)!;
    };
    // Only payments paid entirely by card go through the processor.
    for (const pay of payments) if (pay.cardMinor > 0 && pay.cardMinor === pay.gross) bucket(pay.at).pays.push(pay);
    for (const ref of refunds) bucket(ref.at).refs.push(ref);
    const days = [...byDay.keys()].sort();
    // One deposit is short by a processor hold, so the deposit check has something to show.
    const offDay = days[Math.max(0, days.length - 30)];
    // A card refund on a day with no card sales rides the next deposit (or the
    // last one), so every card refund comes out of some deposit.
    let carried: RefundRec[] = [];
    let lastPayDay: string | null = null;
    for (const day of days) {
      const b = byDay.get(day)!;
      if (b.pays.length === 0) { carried.push(...b.refs); b.refs = []; continue; }
      b.refs = [...carried, ...b.refs];
      carried = [];
      lastPayDay = day;
    }
    if (lastPayDay) byDay.get(lastPayDay)!.refs.push(...carried);
    for (const day of days) {
      const { pays, refs } = byDay.get(day)!;
      if (pays.length === 0) continue;
      const d = DateTime.fromISO(day, { zone: tz });
      const arrival = nextWeekday(d);
      const ext = `po-${day}`;
      const payoutId = idFor(businessId, `payout:${ext}`);
      const feeExts: string[] = [];
      let fees = 0;
      for (const pay of pays) {
        const fee = Math.round(pay.gross * 0.026) + 15;
        fees += fee;
        const fext = `${pay.ext}-fee`;
        feeExts.push(fext);
        const feeId = idFor(businessId, `fee:${fext}`);
        rows.fees.push({
          id: feeId, business_id: businessId, occurred_at: pay.at.toUTC().toISO(), payment_id: pay.id, payout_id: payoutId, currency,
          amount_minor: fee, category_id: def("fee:processor"), source: DEMO_SOURCE, external_id: fext,
          raw_event_id: sourced("fees", feeId, { type: "fee", externalId: fext, occurredAt: pay.at.toUTC().toISO()!, paymentRef: pay.ext, payoutRef: ext, amountMinor: fee }, pay.at, { payoutRef: ext }, cardConn),
          ...stamp(pay.at),
        });
        rows.payout_items.push({ id: idFor(businessId, `item:fee:${fext}`), business_id: businessId, payout_id: payoutId, payment_id: null, refund_id: null, fee_id: feeId });
        rows.payout_items.push({ id: idFor(businessId, `item:pay:${pay.ext}`), business_id: businessId, payout_id: payoutId, payment_id: pay.id, refund_id: null, fee_id: null });
        pay.payoutExt = ext;
      }
      for (const ref of refs) {
        rows.payout_items.push({ id: idFor(businessId, `item:ref:${ref.ext}`), business_id: businessId, payout_id: payoutId, payment_id: null, refund_id: ref.id, fee_id: null });
        ref.payoutExt = ext;
      }
      const gross = pays.reduce((s, x) => s + x.gross, 0);
      const refundsMinor = refs.reduce((s, x) => s + x.amount, 0);
      const hold = day === offDay ? 1500 : 0;
      const reportedFees = fees + hold;
      const net = gross - reportedFees - refundsMinor;
      const status = arrival <= today ? "paid" : "in_transit";
      const draft: CanonicalRecord = {
        type: "payout", externalId: ext, arrivalOn: isoDate(arrival), status, grossMinor: gross, feesMinor: reportedFees,
        refundsMinor, netMinor: net, destinationAccountId: checking,
        itemRefs: { payments: pays.map((x) => x.ext), refunds: refs.map((x) => x.ext), fees: feeExts },
      };
      const at = d.endOf("day");
      rows.payouts.push({
        id: payoutId, business_id: businessId, arrival_on: isoDate(arrival), initiated_at: at.toUTC().toISO(), status,
        destination_account_id: checking, currency, gross_minor: gross, fees_minor: reportedFees, refunds_minor: refundsMinor,
        net_minor: net, source: DEMO_SOURCE, external_id: ext,
        raw_event_id: sourced("payouts", payoutId, draft, at, { itemRefs: draft.itemRefs }, cardConn), ...stamp(at),
      });
      payouts.push({ ext, id: payoutId, arrival, net });
    }
  }
  // The payment drafts name the deposit that settled them, as a processor's would.
  for (const pay of payments) {
    if (!pay.payoutExt) continue;
    (rawByKey.get(`payments:${pay.ext}`)!.payload as { payoutRef?: string }).payoutRef = pay.payoutExt;
    refByKey.get(`payments:${pay.ext}`)!.details = { payoutRef: pay.payoutExt };
  }

  // ------------------------------------------------------------ expenses
  interface ExpenseRec { id: string; date: DateTime; amount: number; account: string | null; bankText: string; matched: boolean }
  const expenses: ExpenseRec[] = [];
  let expenseSeq = 0;
  function expense(date: DateTime, vendorKey: string, lines: { category: string | null; amountMinor: number; useBps?: number; label?: string }[],
    account: string | null, opts: { memo?: string; receipt?: boolean; bankText?: string } = {}) {
    if (date > today) return null;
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
      raw_event_id: sourced("expenses", id, draft, at), ...stamp(at),
    });
    lines.forEach((l, i) => rows.expense_lines.push({
      id: idFor(businessId, `expline:${ext}:${i + 1}`), business_id: businessId, expense_id: id, line_key: String(i + 1),
      category_id: l.category, amount_minor: l.amountMinor, business_use_bps: l.useBps ?? 10000,
    }));
    // Bills and purchases over the receipt threshold have a receipt, except a
    // few, so the missing receipts report has something to show.
    const threshold = input.tax.receiptThresholdMinor ?? 0;
    const kept = opts.receipt ?? lines.some((l) => l.category !== null && receiptCategories.has(l.category));
    if (kept && amount >= threshold && r.chance(0.95)) {
      receipts.push({
        expenseId: id, vendor: v.name, date: isoDate(date), totalMinor: amount,
        items: lines.map((l) => ({ label: l.label ?? opts.memo ?? "Purchase", amountMinor: l.amountMinor })),
        uploadedAt: date.plus({ days: r.int(0, 3) }).set({ hour: 17 }).toUTC().toISO()!,
      });
    }
    const rec = { id, date, amount, account, bankText: opts.bankText ?? v.bank, matched: true };
    expenses.push(rec);
    return rec;
  }

  // Expenses on the P&L, and equipment, keep a receipt or bill.
  const receiptCategories = new Set(Object.entries(input.categories)
    .filter(([k]) => k.startsWith("exp_") || k.startsWith("cogs_") || k === "asset_equipment").map(([, v]) => v));
  const monthStarts: DateTime[] = [];
  for (let m = start; m <= today; m = m.plus({ months: 1 })) monthStarts.push(m);
  const onDay = (m: DateTime, day: number) => m.set({ day: Math.min(day, m.daysInMonth!) });
  const cents = (lo: number, hi: number) => r.int(lo, hi) * 100 + r.pick([0, 0, 25, 49, 50, 75, 99]);

  for (const m of monthStarts) {
    // Rent follows where the work happens: a space of its own, a rented chair or booth, or the owner's home.
    if (ownSpace) expense(onDay(m, 1), "landlord", [{ category: cat("exp_rent"), amountMinor: 285000 }], checking, { memo: memos.rent });
    else if (rentedSpace) expense(onDay(m, 1), "landlord", [{ category: cat("exp_booth_rent"), amountMinor: flavor.roomRentMinor }], checking, { memo: "Booth rent" });
    if (atHome) {
      expense(onDay(m, 1), "landlord", [{ category: cat("home_rent"), amountMinor: 195000 }], checking, { memo: "Home rent (whole home)" });
      expense(onDay(m, 14), "power", [{ category: cat("home_utilities"), amountMinor: cents(140, 230) }], checking, { memo: "Home electric and gas (whole home)" });
    }
    expense(onDay(m, 3), "software", [{ category: cat("exp_software"), amountMinor: 5900 }], creditCard, { memo: "Scheduling software" });
    expense(onDay(m, 5), "insurance", [{ category: cat("exp_insurance"), amountMinor: 11800 }], checking, { memo: "Liability insurance" });
    expense(onDay(m, 8), "ads", [{ category: cat("exp_advertising"), amountMinor: 15000, label: "Monthly listing" }], creditCard, { memo: "Neighborhood listing" });
    expense(onDay(m, 12), "power", [{ category: cat("exp_utilities"), amountMinor: cents(165, 260) }], checking, { memo: "Electric" });
    // Phone is part personal, so only the business share counts.
    expense(onDay(m, 18), "phone", [{ category: cat("exp_phone"), amountMinor: 9450, useBps: 7500 }], creditCard, { memo: "Phone and internet" });
    expense(m.endOf("month").startOf("day"), "bank", [{ category: cat("exp_bank_fees"), amountMinor: 1500 }], checking, { memo: "Monthly service fee" });
    expense(onDay(m, 25), "bank", [{ category: cat("eq_draws"), amountMinor: 200000 }], checking, { memo: "Owner draw", bankText: "TRANSFER TO OWNER SAVINGS" });
    if (retail) {
      let first = m;
      while (first.weekday !== 2) first = first.plus({ days: 1 });
      expense(first, "wholesale", [{ category: cat("cogs_retail"), amountMinor: cents(380, 620), label: "Retail restock" }], creditCard, { memo: "Retail restock" });
    }
  }
  // Every other week: linens, cleaning and treatment supplies.
  for (let d = start; d <= today; d = d.plus({ days: 1 })) {
    const week = Math.floor(d.diff(start, "days").days / 7);
    if (week % 2 === 0 && d.weekday === 3) expense(d, "linens", [{ category: cat("exp_linens"), amountMinor: cents(95, 150), label: memos.linensLabel }], creditCard, { memo: memos.linens });
    if (week % 2 === 1 && d.weekday === 1) expense(d, "cleaning", [{ category: cat("exp_cleaning"), amountMinor: 14000 }], checking, { memo: memos.cleaning });
    if (week % 2 === 1 && d.weekday === 4) expense(d, "supplies", [{ category: cat("exp_supplies"), amountMinor: cents(110, 280), label: memos.suppliesLabel }], creditCard, { memo: memos.supplies });
  }
  const y = start.year;
  const on = (month: number, day: number) => DateTime.fromObject({ year: y, month, day }, { zone: tz });
  expense(on(1, 28), "cpa", [{ category: cat("exp_professional"), amountMinor: 45000, label: "Year-end bookkeeping review" }], checking, { memo: "Bookkeeping review" });
  expense(on(2, 2), "city", [{ category: cat("exp_licenses"), amountMinor: 15000, label: "Business license renewal" }], checking, { memo: "Business license" });
  expense(on(3, 3), "tables", [{ category: cat("asset_equipment"), amountMinor: flavor.equipmentMinor, label: memos.equipmentLabel }], creditCard, { memo: memos.equipment });
  expense(on(5, 12), "education", [{ category: cat("exp_education"), amountMinor: flavor.educationMinor, label: memos.education }], creditCard, { memo: "Continuing education" });
  for (const x of flavor.extras) {
    expense(on(x.month, x.day), x.vendor, [{ category: cat(x.template), amountMinor: x.amountMinor, label: x.label }], creditCard, { memo: x.memo });
  }
  for (const [month, day] of [[2, 20], [6, 9], [9, 17], [11, 4]] as const) {
    expense(on(month, day), "cafe", [{ category: cat("exp_meals"), amountMinor: cents(35, 80), label: "Lunch with a referral partner" }], creditCard, { memo: "Referral lunch" });
  }

  // Pay periods: the 1st and 16th. Each pays tips collected, contractor shares and payroll for the period before.
  const periods: [DateTime, DateTime][] = [];
  for (const m of monthStarts) periods.push([onDay(m, 1), onDay(m, 16)], [onDay(m, 16), m.plus({ months: 1 })]);
  const employees = practitioners.filter((x) => x.arrangement === "employee");
  for (const [from, to] of periods) {
    if (to > today || from < start) continue;
    const inPeriod = payments.filter((x) => x.at >= from && x.at < to);
    for (const pr of treating) {
      const tips = inPeriod.flatMap((x) => x.lines).filter((l) => l.kind === "tip" && l.practitioner?.id === pr.id).reduce((s, l) => s + l.amountMinor, 0);
      if (tips > 0) expense(to, `practitioner:${pr.ext}`, [{ category: cat("liab_tips"), amountMinor: tips }], checking, { memo: "Tips paid out", bankText: `TRANSFER TO ${pr.name.toUpperCase()}` });
      if (pr.arrangement === "contractor") {
        const services = inPeriod.flatMap((x) => x.lines).filter((l) => l.kind === "service" && l.practitioner?.id === pr.id).reduce((s, l) => s + l.amountMinor, 0);
        const share = Math.round((services * 0.45) / 100) * 100;
        if (share > 0) expense(to, `practitioner:${pr.ext}`, [{ category: cat("exp_contractors"), amountMinor: share }], checking, { memo: "Contractor invoice, 45% share", bankText: `TRANSFER TO ${pr.name.toUpperCase()}` });
      }
    }
    if (employees.length) {
      const wages = 165000 * employees.length;
      expense(to, "payroll", [
        { category: cat("exp_wages"), amountMinor: wages },
        { category: cat("exp_payroll_tax"), amountMinor: pct(wages, 765) },
      ], checking, { memo: "Payroll" });
    }
  }

  // Sales tax returns, filed as often as the owner said (quarterly if not set).
  if (salesTax) {
    const freq = input.tax.salesTaxFiling ?? "quarterly";
    const months = freq === "monthly" ? 1 : freq === "quarterly" ? 3 : 12;
    for (let from = start; from <= today; from = from.plus({ months })) {
      const to = from.plus({ months });
      const due = to.set({ day: 20 });
      if (due > today) break;
      const collected = payments.filter((x) => x.at >= from && x.at < to).reduce((s, x) => s + x.taxMinor, 0);
      if (collected > 0) expense(due, "state", [{ category: def("payment_line:sales_tax"), amountMinor: collected }], checking,
        { memo: `Sales tax for ${from.toFormat("LLL")}${months > 1 ? `–${to.minus({ days: 1 }).toFormat("LLL")}` : ""}` });
    }
  }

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
      // Roughly what the P&L shows for the period: sales (packages and gift
      // cards when sold) less expenses and card fees.
      const inRange = payments.filter((x) => x.at >= from && x.at < to);
      const income = inRange.flatMap((x) => x.lines)
        .filter((l) => ["service", "product", "room_rent", "discount", "package_sale", "gift_card_sale"].includes(l.kind))
        .reduce((s, l) => s + l.amountMinor, 0);
      const fees = inRange.filter((x) => x.payoutExt).reduce((s, x) => s + Math.round(x.gross * 0.026) + 15, 0);
      const pnlCats = new Set(Object.entries(input.categories).filter(([k]) => k.startsWith("exp_") || k.startsWith("cogs_")).map(([, v]) => v));
      const inPeriod = new Set(expenses.filter((e) => e.date >= from && e.date < to).map((e) => e.id));
      const spent = fees + rows.expense_lines.filter((l) => pnlCats.has(l.category_id as string) && inPeriod.has(l.expense_id as string))
        .reduce((s, l) => s + pct(l.amount_minor as number, l.business_use_bps as number), 0);
      const amount = Math.floor(pct(Math.max(0, income - spent), input.tax.setAsideBps) / 5000) * 5000;
      if (amount > 0) expense(due, "treasury", [{ category: cat("eq_estimated_tax"), amountMinor: amount }], checking, { memo: "Estimated tax payment" });
    }
  }

  // Two recent cash purchases nobody has categorized yet.
  const recent = (days: number) => { let d = today.minus({ days }); while (closed(d)) d = d.minus({ days: 1 }); return d; };
  expense(recent(2), "hardware", [{ category: null, amountMinor: 4620, label: "Shelf brackets and hooks" }], null, { memo: "Shelf brackets", receipt: true });
  expense(recent(4), "market", [{ category: null, amountMinor: 2380 }], null, { memo: memos.lobby });

  // Home workspace facts and a mileage log, for a business at home or on the road.
  if (atHome) {
    expense(on(3, 2), "insurance", [{ category: cat("home_insurance"), amountMinor: 132000 }], checking, { memo: "Renter's insurance, one year (whole home)" });
    for (let yr = start.year; yr <= today.year; yr++) {
      rows.home_office_facts.push({
        business_id: businessId, tax_year: yr, workspace_sq_ft: 180, home_sq_ft: 1450, months_used: yr === today.year ? today.month : 12,
        used_only_for_business: true, note: "Converted front room with its own entrance (sample)", updated_by: userId,
      });
    }
  }
  if (travels) {
    const errands = ["Supply run", "Bank deposit", "Post office, client orders"];
    const visits = ["Client home visit", "On-location booking", "Event booking, venue"];
    let trip = 0;
    for (let d = start; d <= today; d = d.plus({ days: 1 })) {
      if (closed(d) || !r.chance(where.has("clients") ? 0.35 : 0.12)) continue;
      const purpose = where.has("clients") && r.chance(0.75) ? r.pick(visits) : r.pick(errands);
      rows.mileage_trips.push({
        id: idFor(businessId, `trip:${++trip}`), business_id: businessId, trip_date: isoDate(d), miles: r.int(30, 260) / 10,
        purpose: `${purpose} (sample)`, created_by: userId, created_at: d.set({ hour: 19 }).toUTC().toISO(),
      });
    }
  }

  // ------------------------------------------------------------ bank lines
  let bankSeq = 0;
  function bankLine(account: string, date: DateTime, amount: number, description: string, match: { payout?: string; expense?: string; payment?: string } = {}, review?: string) {
    if (date > today) return null;
    const ext = `bank-${String(++bankSeq).padStart(5, "0")}`;
    const id = idFor(businessId, `bank:${ext}`);
    const at = date.set({ hour: 6 });
    rows.bank_transactions.push({
      id, business_id: businessId, account_id: account, posted_on: isoDate(date), currency, amount_minor: amount, description,
      matched_payout_id: match.payout ?? null, matched_expense_id: match.expense ?? null, matched_payment_id: match.payment ?? null,
      source: DEMO_SOURCE, external_id: ext,
      raw_event_id: sourced("bank_transactions", id, { type: "bank_transaction", externalId: ext, accountId: account, postedOn: isoDate(date), amountMinor: amount, description, review }, at, {}, bankConn),
      ...stamp(at),
    });
    return id;
  }
  function dismiss(recordId: string, reason: string, at: DateTime) {
    rows.review_dismissals.push({
      id: idFor(businessId, `dismiss:${recordId}`), business_id: businessId, kind: "bank_line", record_table: "bank_transactions",
      record_id: recordId, reason, dismissed_by: userId, dismissed_at: at.toUTC().toISO(),
    });
  }

  if (cards) connection(cardConn, "Card payments (sample)");
  if (bank) {
    connection(bankConn, "Bank feed (sample)");
    // Deposits land on the arrival date. The two newest aren't matched yet, so the inbox suggests them.
    const landed = payouts.filter((x) => x.arrival <= today);
    landed.forEach((po, i) => bankLine(checking, po.arrival, po.net, "CARD PROCESSOR DEPOSIT", i >= landed.length - 2 ? {} : { payout: po.id }));
    // Expenses paid from an account show on it a day or two later (cards the same day).
    const paid = expenses.filter((e) => e.account);
    const lastCard = paid.filter((e) => e.account === creditCard).slice(-1)[0];
    for (const e of paid) {
      const posted = e.account === creditCard ? e.date : e.date.plus({ days: r.int(0, 2) });
      const leaveOpen = e === lastCard;
      if (leaveOpen) e.matched = false;
      bankLine(e.account!, posted > today ? today : posted, -e.amount, e.bankText, leaveOpen ? {} : { expense: e.id });
    }
    // Clients and renters who paid by bank transfer.
    for (const pay of transferIns) bankLine(checking, pay.at.startOf("day"), pay.gross, `TRANSFER FROM ${clientInitial(pay)}`, { payment: pay.id });
    // The credit card is paid from checking each month: a transfer between the business's own accounts.
    for (const m of monthStarts.slice(1)) {
      const prev = m.minus({ months: 1 });
      const owed = expenses.filter((e) => e.account === creditCard && e.date.hasSame(prev, "month")).reduce((s, e) => s + e.amount, 0);
      const date = onDay(m, 6);
      if (owed === 0 || date > today) continue;
      const out = bankLine(checking, date, -owed, "PAYMENT TO BUSINESS CARD");
      const inn = bankLine(creditCard, date, owed, "PAYMENT RECEIVED THANK YOU");
      if (out) dismiss(out, "transfer", date.plus({ days: 1 }));
      if (inn) dismiss(inn, "transfer", date.plus({ days: 1 }));
    }
    // A few recent lines nobody has looked at, for the inbox.
    bankLine(creditCard, recent(1), -11200, "FRESH LINEN CO SAMPLE");
    bankLine(creditCard, recent(3), -3847, "SAMPLE HARDWARE STORE");
    bankLine(creditCard, recent(5), -1425, "CORNER CAFE SAMPLE");
    bankLine(checking, recent(2), 9500, "TRANSFER FROM Q PRETEND");
  }
  function clientInitial(pay: PaymentRec): string {
    const pr = rows.payments.find((x) => x.id === pay.id)!;
    const party = rows.parties.find((x) => x.id === pr.party_id);
    const roomRenter = pay.lines.find((l) => l.kind === "room_rent")?.practitioner;
    const name = (party?.display_name as string | undefined) ?? roomRenter?.name ?? "CLIENT";
    const [f, l] = name.split(" ");
    return `${f![0]} ${l ?? ""}`.trim().toUpperCase();
  }

  // Rules the owner set up: two suggest a category, one applies itself.
  const rule = (name: string, contains: string, category: string, vendorKey: string, autoApply: boolean) => rows.categorization_rules.push({
    id: idFor(businessId, `rule:${name}`), business_id: businessId, name, priority: 100,
    conditions: { applies_to: "bank_transaction", description_contains: contains, direction: "out" },
    category_id: category, active: true, auto_apply: autoApply, vendor_party_id: payee(vendorKey).id, ...stamp(start),
  });
  rule(memos.linens, payee("linens").bank.split(" ").slice(0, 2).join(" "), cat("exp_linens"), "linens", false);
  rule(memos.supplyRule, payee("supplies").bank.split(" ").slice(0, 2).join(" "), cat("exp_supplies"), "supplies", false);
  rule("Electric bill", "BRIGHTLINE POWER", cat("exp_utilities"), "power", true);

  return {
    rows,
    receipts,
    summary: {
      from: isoDate(start), to: isoDate(today), payments: rows.payments.length, expenses: rows.expenses.length,
      bankLines: rows.bank_transactions.length, deposits: rows.payouts.length,
    },
  };
}
