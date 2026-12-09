// What kind of business this is, asked first in onboarding. The ledger is the
// same for every type; the type picks the starting category list (seeded by
// app.category_template in migration 0020), the sample data, and the words
// the screens use for the people who do the work and the space they rent.

export const BUSINESS_TYPES = ["wellness", "hair", "beauty", "fitness", "creative", "other", "software", "marketplace"] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export interface BusinessTerms {
  /** The people who do the work: "practitioner", "stylist". */
  person: string;
  people: string;
  /** What clients come in for: "treatments", "services", "classes". */
  work: string;
  /** What a renter rents: "room", "chair". */
  space: string;
  /** The onboarding question about who does the work, and its label on the review step. */
  teamQuestion: string;
  teamLabel: string;
  /** Rent a renter pays for their space: "Room rent", "Chair rent". */
  rentLabel: string;
  /** Examples for the retail question. */
  retailExamples: string;
}

export interface BusinessTypeInfo {
  label: string;
  hint: string;
  terms: BusinessTerms;
}

export const BUSINESS_TYPE_INFO: Record<BusinessType, BusinessTypeInfo> = {
  wellness: {
    label: "Massage, spa or wellness",
    hint: "Massage, bodywork, facials, acupuncture and similar.",
    terms: { person: "practitioner", people: "practitioners", work: "treatments", space: "room", teamQuestion: "Who does the treatments?", teamLabel: "Treatments by", rentLabel: "Room rent", retailExamples: "oils, lotions, gift items" },
  },
  hair: {
    label: "Hair salon or barber",
    hint: "Cuts, color and styling, in a salon, a suite or at home.",
    terms: { person: "stylist", people: "stylists", work: "services", space: "chair", teamQuestion: "Who does your clients' hair?", teamLabel: "Hair done by", rentLabel: "Chair rent", retailExamples: "shampoo, styling products, tools" },
  },
  beauty: {
    label: "Nails, skin, lashes or brows",
    hint: "Nail salons, estheticians, lash and brow studios.",
    terms: { person: "technician", people: "technicians", work: "services", space: "booth", teamQuestion: "Who does the services?", teamLabel: "Services by", rentLabel: "Booth rent", retailExamples: "polish, skin care, aftercare kits" },
  },
  fitness: {
    label: "Fitness, yoga or pilates",
    hint: "Classes, private sessions and memberships.",
    terms: { person: "instructor", people: "instructors", work: "classes and sessions", space: "studio time", teamQuestion: "Who teaches the classes and sessions?", teamLabel: "Taught by", rentLabel: "Studio rent", retailExamples: "apparel, mats, water bottles" },
  },
  creative: {
    label: "Photography, design or creative work",
    hint: "Photo and video sessions, design and other creative work for clients.",
    terms: { person: "assistant", people: "assistants", work: "sessions and projects", space: "studio", teamQuestion: "Who works on sessions and projects with you?", teamLabel: "Work done by", rentLabel: "Studio rent", retailExamples: "prints, albums, frames" },
  },
  other: {
    label: "Another personal service",
    hint: "Any appointment business. Rename the categories to fit after setup.",
    terms: { person: "provider", people: "providers", work: "services", space: "space", teamQuestion: "Who does the work for clients?", teamLabel: "Work done by", rentLabel: "Space rent", retailExamples: "products you resell" },
  },
  software: {
    label: "Apps, software or digital products",
    hint: "Apps in an app store, software or downloads sold on your own site, and client work.",
    terms: { person: "contractor", people: "contractors", work: "work", space: "space", teamQuestion: "Who builds it with you?", teamLabel: "Built by", rentLabel: "Space rent", retailExamples: "merch, stickers, physical copies" },
  },
  marketplace: {
    label: "Selling on online marketplaces",
    hint: "Reselling or making things to sell on marketplaces, and books, designs or audio paid as royalties.",
    terms: { person: "helper", people: "helpers", work: "sales", space: "space", teamQuestion: "Who helps you source, list or ship?", teamLabel: "Help from", rentLabel: "Space rent", retailExamples: "clothes, books, collectibles, handmade goods" },
  },
};

/**
 * Types with no front desk: they sell through stores, marketplaces and their
 * own sites, not appointments, so gift cards, packages, tips, HSA cards and
 * room rent never come up.
 */
export const SELLING_TYPES: readonly BusinessType[] = ["software", "marketplace"];
export const isSellingType = (t: unknown): boolean => (SELLING_TYPES as readonly unknown[]).includes(t);

/** What a marketplace seller sells there, asked in onboarding. Items bought or made have costs to track; royalties don't. */
export const MARKETPLACE_SELLS = [
  { value: "resale", label: "Things I buy to resell", hint: "Thrifted, sourced or wholesale goods." },
  { value: "made", label: "Things I make", hint: "Handmade goods, prints, crafts." },
  { value: "royalties", label: "Work a marketplace sells for me and pays royalties on", hint: "Books, print-on-demand designs, audiobooks." },
] as const;
export type MarketplaceSells = (typeof MARKETPLACE_SELLS)[number]["value"];
export const isMarketplaceSells = (v: unknown): v is MarketplaceSells => MARKETPLACE_SELLS.some((c) => c.value === v);
/** The answers kept, in order, with anything unknown dropped; null when none. */
export function parseMarketplaceSells(values: readonly unknown[]): MarketplaceSells[] | null {
  const picked = MARKETPLACE_SELLS.map((c) => c.value).filter((v) => values.includes(v));
  return picked.length ? picked : null;
}

/** Types onboarding offers: all of them. */
export const OFFERED_BUSINESS_TYPES: readonly BusinessType[] = BUSINESS_TYPES;

export function isBusinessType(v: unknown): v is BusinessType {
  return typeof v === "string" && (BUSINESS_TYPES as readonly string[]).includes(v);
}

/** The type's info, falling back to wellness for a missing or unknown value (businesses made before types existed). */
export function businessTypeInfo(v: unknown): BusinessTypeInfo {
  return BUSINESS_TYPE_INFO[isBusinessType(v) ? v : "wellness"];
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Capitalized forms for headings and labels. */
export function headingTerms(t: BusinessTerms) {
  return { Person: capitalize(t.person), People: capitalize(t.people) };
}

/** The business's words, read from its profile. Needs the request's RLS context. */
export async function loadTerms(db: { query: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }, businessId: string): Promise<BusinessTerms> {
  const { rows } = await db.query("SELECT business_type::text AS t FROM business_profiles WHERE business_id = $1", [businessId]);
  return businessTypeInfo(rows[0]?.t).terms;
}
