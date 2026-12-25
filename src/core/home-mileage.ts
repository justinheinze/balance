// Home workspace facts and the mileage log, for businesses that work from home
// or travel to clients. two pans records facts only: floor area in sq ft, months
// used, whole-home costs at their full amount, and miles driven. Which
// method applies, whether the space qualifies and how much counts are all
// questions for the preparer. Nothing here works out a deduction.

import type pg from "pg";
import { z } from "zod";

export const WORK_LOCATIONS = ["own_space", "rented_space", "home", "clients"] as const;
export type WorkLocation = (typeof WORK_LOCATIONS)[number];

export const WORK_LOCATION_LABELS: Record<WorkLocation, { label: string; hint: string }> = {
  own_space: { label: "A space the business owns or leases", hint: "A salon, studio, office or storefront." },
  rented_space: { label: "A chair, booth, suite or room I rent from someone else", hint: "Rent you pay goes in its own category." },
  home: { label: "At my home", hint: "two pans keeps whole-home costs and your workspace size for your preparer." },
  clients: { label: "At clients' homes or on location", hint: "two pans keeps a simple mileage log." },
};

/** The same answers worded for an app or software business, which has no clients' homes to drive to. */
export const APP_WORK_LOCATIONS: { value: WorkLocation; label: string }[] = [
  { value: "home", label: "At home" },
  { value: "own_space", label: "An office of my own" },
  { value: "rented_space", label: "Coworking or a shared office" },
];

/** Where a marketplace seller works: storage and shipping happen there too. */
export const MARKETPLACE_WORK_LOCATIONS: { value: WorkLocation; label: string }[] = [
  { value: "home", label: "At home" },
  { value: "own_space", label: "A space or storage unit of my own" },
  { value: "rented_space", label: "A shared or rented space" },
];

/** Parses the onboarding checkboxes. An empty answer is "not sure yet" (NULL). */
export function parseWorkLocations(values: unknown[]): WorkLocation[] | null {
  const picked = WORK_LOCATIONS.filter((w) => values.includes(w));
  return picked.length ? picked : null;
}

export const worksFromHome = (w: readonly string[] | null | undefined) => !!w?.includes("home");
/** Driving to clients, or a home business running errands, is worth logging. */
export const logsMileage = (w: readonly string[] | null | undefined) => !!w && (w.includes("clients") || w.includes("home"));

export const HomeFactsInput = z.object({
  taxYear: z.coerce.number().int().min(2000).max(2100),
  workspaceSqFt: z.string().trim().regex(/^\d{0,6}$/, "enter whole sq ft").transform((v) => (v ? Number(v) : null)),
  homeSqFt: z.string().trim().regex(/^\d{0,6}$/, "enter whole sq ft").transform((v) => (v ? Number(v) : null)),
  monthsUsed: z.string().trim().regex(/^(|[1-9]|1[0-2])$/, "enter 1 to 12 months").transform((v) => (v ? Number(v) : null)),
  usedOnlyForBusiness: z.enum(["yes", "no", "unsure"]).transform((v) => (v === "unsure" ? null : v === "yes")),
  note: z.string().trim().max(1000).transform((v) => v || null),
}).refine((x) => x.workspaceSqFt === null || x.homeSqFt === null || x.workspaceSqFt <= x.homeSqFt, {
  message: "the workspace can't be bigger than the whole home", path: ["workspaceSqFt"],
});
export type HomeFactsInput = z.infer<typeof HomeFactsInput>;

export const TripInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "pick a date"),
  miles: z.string().trim().regex(/^\d{1,5}(\.\d)?$/, "enter miles like 12 or 12.5").transform(Number)
    .refine((m) => m > 0 && m <= 10000, "enter miles like 12 or 12.5"),
  purpose: z.string().trim().min(1, "say where you went and why").max(200),
});
export type TripInput = z.infer<typeof TripInput>;

export interface HomeFacts {
  workspaceSqFt: number | null;
  homeSqFt: number | null;
  monthsUsed: number | null;
  usedOnlyForBusiness: boolean | null;
  note: string | null;
}

export interface Trip { id: string; date: string; miles: number; purpose: string }

export interface HomeAndMileage {
  year: number;
  facts: HomeFacts | null;
  /** Whole-home costs recorded this year, by category, at their full amount (minor units). */
  homeCosts: { categoryId: string; name: string; amountMinor: number }[];
  trips: Trip[];
  totalMiles: number;
  currency: string;
}

/** Everything for one tax year. Must run inside a transaction with the user's RLS context set. */
export async function loadHomeAndMileage(db: pg.ClientBase, businessId: string, year: number): Promise<HomeAndMileage> {
  const from = `${year}-01-01`;
  const to = `${year + 1}-01-01`;
  const currency = (await db.query("SELECT currency FROM businesses WHERE id = $1", [businessId])).rows[0]?.currency as string;
  const f = (await db.query(
    "SELECT workspace_sq_ft, home_sq_ft, months_used, used_only_for_business, note FROM home_office_facts WHERE business_id = $1 AND tax_year = $2",
    [businessId, year],
  )).rows[0];
  const costs = (await db.query(
    `SELECT c.id, c.name, coalesce(sum(l.amount_minor) FILTER (WHERE e.id IS NOT NULL), 0)::bigint AS total
       FROM categories c
       LEFT JOIN expense_lines l ON l.business_id = c.business_id AND l.category_id = c.id
       LEFT JOIN expenses e ON e.business_id = l.business_id AND e.id = l.expense_id
                           AND e.voided_at IS NULL AND l.voided_at IS NULL AND e.incurred_on >= $2 AND e.incurred_on < $3
      WHERE c.business_id = $1 AND c.template_key LIKE 'home\\_%' AND c.archived_at IS NULL
      GROUP BY c.id, c.name, c.sort_order ORDER BY c.sort_order`,
    [businessId, from, to],
  )).rows;
  const trips = (await db.query(
    `SELECT id, to_char(trip_date, 'YYYY-MM-DD') AS date, miles::float8 AS miles, purpose FROM mileage_trips
      WHERE business_id = $1 AND voided_at IS NULL AND trip_date >= $2 AND trip_date < $3 ORDER BY trip_date DESC, created_at DESC`,
    [businessId, from, to],
  )).rows as Trip[];
  return {
    year, currency,
    facts: f ? {
      workspaceSqFt: f.workspace_sq_ft, homeSqFt: f.home_sq_ft, monthsUsed: f.months_used,
      usedOnlyForBusiness: f.used_only_for_business, note: f.note,
    } : null,
    homeCosts: costs.map((c) => ({ categoryId: c.id, name: c.name, amountMinor: Number(c.total) })),
    trips,
    totalMiles: Math.round(trips.reduce((s, t) => s + t.miles, 0) * 10) / 10,
  };
}

export async function saveHomeFacts(db: pg.ClientBase, businessId: string, userId: string, x: HomeFactsInput): Promise<void> {
  await db.query(
    `INSERT INTO home_office_facts (business_id, tax_year, workspace_sq_ft, home_sq_ft, months_used, used_only_for_business, note, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (business_id, tax_year) DO UPDATE SET workspace_sq_ft = $3, home_sq_ft = $4, months_used = $5,
       used_only_for_business = $6, note = $7, updated_by = $8`,
    [businessId, x.taxYear, x.workspaceSqFt, x.homeSqFt, x.monthsUsed, x.usedOnlyForBusiness, x.note, userId],
  );
}

export async function addTrip(db: pg.ClientBase, businessId: string, userId: string, t: TripInput): Promise<string> {
  const { rows } = await db.query(
    "INSERT INTO mileage_trips (business_id, trip_date, miles, purpose, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [businessId, t.date, t.miles, t.purpose, userId],
  );
  return rows[0].id;
}

export async function voidTrip(db: pg.ClientBase, businessId: string, tripId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE mileage_trips SET voided_at = now() WHERE business_id = $1 AND id = $2 AND voided_at IS NULL", [businessId, tripId],
  );
  return (rowCount ?? 0) > 0;
}

/** The facts in plain words, for the preparer list and the year-end package. */
export function describeHomeFacts(f: HomeFacts | null): string {
  if (!f) return "Not filled in yet";
  const parts = [
    f.workspaceSqFt !== null ? `workspace ${f.workspaceSqFt.toLocaleString("en-US")} sq ft` : "workspace size not given",
    f.homeSqFt !== null ? `home ${f.homeSqFt.toLocaleString("en-US")} sq ft` : "home size not given",
    f.monthsUsed !== null ? `used ${f.monthsUsed} month${f.monthsUsed === 1 ? "" : "s"}` : "months not given",
    f.usedOnlyForBusiness === null ? "only-for-business not sure" : f.usedOnlyForBusiness ? "used only for the business" : "also used personally",
  ];
  return parts.join(", ");
}
