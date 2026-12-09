// Which pages a business's menu offers, worked out from its onboarding
// answers (and the Settings page that changes them later). One place decides,
// so the side menu, the Reports list and the year-end package agree.
//
// A page left off the menu keeps its records and still opens by its address:
// hiding is about not offering work that doesn't fit the business, never about
// losing anything.

import { isBusinessType, isSellingType, type BusinessType, type MarketplaceSells } from "./business-types";
import { logsMileage, worksFromHome } from "./home-mileage";

/** The business_profiles columns the menu reads. Missing values mean "not answered". */
export interface MenuProfile {
  business_type?: string | null;
  /** Other kinds of work the same business also does. */
  also_does?: string[] | null;
  practitioner_arrangement?: string | null;
  sells_packages?: boolean | null;
  sells_gift_cards?: boolean | null;
  work_locations?: string[] | null;
  /** What a marketplace seller sells there (resale, made, royalties). */
  marketplace_sells?: string[] | null;
}

export interface BusinessShape {
  type: BusinessType;
  /** The main type and every other kind of work the business also does. */
  kinds: BusinessType[];
  /** Sells apps, software or digital products, as its main work or beside it. */
  apps: boolean;
  /** Sells on online marketplaces, as its main work or beside it. */
  marketplace: boolean;
  /** Sells things it bought or made, so items and their costs are tracked. Unanswered counts as yes. */
  items: boolean;
  /** Does appointment or client work: anything besides apps and marketplace selling. */
  services: boolean;
  /** Only the owner does the work: no staff, contractors or renters to track. */
  solo: boolean;
  /** The People page (Practitioners, Stylists, Contractors…) and the contractor 1099 report. */
  team: boolean;
  /** Tips owed to the people who do the work. Appointment businesses with a team only. */
  tips: boolean;
  packages: boolean;
  giftCards: boolean;
  /** Home costs and the mileage log. */
  homeOrRoad: boolean;
}

export function businessShape(p: MenuProfile | null | undefined): BusinessShape {
  const type: BusinessType = isBusinessType(p?.business_type) ? p.business_type : "wellness";
  const kinds = [type, ...(p?.also_does ?? []).filter((t): t is BusinessType => isBusinessType(t) && t !== type)];
  const apps = kinds.includes("software");
  const marketplace = kinds.includes("marketplace");
  const sells = (p?.marketplace_sells ?? null) as MarketplaceSells[] | null;
  const items = marketplace && (sells === null || sells.some((s) => s !== "royalties"));
  const services = kinds.some((t) => !isSellingType(t));
  const arrangement = p?.practitioner_arrangement && p.practitioner_arrangement !== "unsure" ? p.practitioner_arrangement : null;
  // An appointment business that hasn't said keeps its People page: most have
  // someone besides the owner, and it's where a first one gets added. A
  // business that only sells apps is usually one person, so it waits for a
  // real answer.
  const team = arrangement === null ? services : arrangement !== "owner_only";
  const packages = p?.sells_packages !== false;
  const giftCards = p?.sells_gift_cards !== false;
  return {
    type,
    kinds,
    apps,
    marketplace,
    items,
    services,
    solo: arrangement === "owner_only",
    team,
    tips: team && services,
    packages,
    giftCards,
    homeOrRoad: worksFromHome(p?.work_locations) || logsMileage(p?.work_locations),
  };
}

/** The columns businessShape reads, for a SELECT on business_profiles. */
export const MENU_PROFILE_COLUMNS = "business_type::text AS business_type, also_does::text[] AS also_does, practitioner_arrangement, sells_packages, sells_gift_cards, work_locations, marketplace_sells";
