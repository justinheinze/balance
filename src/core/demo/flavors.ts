// What the sample books sell and spend on, per business type. The generator
// (generate.ts) is the same for every type; this file only holds the made-up
// price lists, vendor names and memos, so a sample hair salon shows cuts and
// color rather than massages. Template keys must exist in that type's
// category list (app.category_template in migration 0020).

import type { BusinessType } from "../business-types";

export interface DemoService { name: string; priceMinor: number; template: string; weight: number }
export interface DemoPackage { name: string; sessions: number; priceMinor: number }
/** A vendor's name on the expense and in the bank line, by the generator's vendor key. */
export interface VendorName { name: string; bank: string }
/** A one-off expense on a day of the sample year. */
export interface DemoOneOff { month: number; day: number; vendor: string; template: string; amountMinor: number; label: string; memo: string }

export interface DemoFlavor {
  services: DemoService[];
  products: { name: string; priceMinor: number }[];
  packages: [DemoPackage, DemoPackage];
  membership: DemoPackage;
  /** Monthly rent from each renter. */
  roomRentMinor: number;
  /** Vendors that differ from the wellness names. */
  vendors: Partial<Record<string, VendorName>>;
  /** Extra vendors only this type pays. */
  extraVendors: (VendorName & { key: string })[];
  memos: {
    rent: string; linens: string; linensLabel: string; cleaning: string; supplies: string; suppliesLabel: string;
    supplyRule: string; equipment: string; equipmentLabel: string; education: string; lobby: string;
  };
  equipmentMinor: number;
  educationMinor: number;
  extras: DemoOneOff[];
}

const WELLNESS: DemoFlavor = {
  services: [
    { name: "60 min massage", priceMinor: 9500, template: "inc_massage", weight: 34 },
    { name: "90 min massage", priceMinor: 13500, template: "inc_massage", weight: 18 },
    { name: "Deep tissue, 60 min", priceMinor: 11000, template: "inc_massage", weight: 16 },
    { name: "Hot stone, 75 min", priceMinor: 12500, template: "inc_massage", weight: 8 },
    { name: "Prenatal massage", priceMinor: 10000, template: "inc_massage", weight: 6 },
    { name: "Signature facial", priceMinor: 9000, template: "inc_wellness", weight: 10 },
    { name: "Reflexology, 45 min", priceMinor: 7000, template: "inc_wellness", weight: 8 },
  ],
  products: [
    { name: "Lavender body oil", priceMinor: 2400 },
    { name: "Magnesium soak", priceMinor: 1800 },
    { name: "Muscle balm", priceMinor: 1600 },
    { name: "Aromatherapy gift set", priceMinor: 4200 },
  ],
  packages: [
    { name: "5-massage package", sessions: 5, priceMinor: 42500 },
    { name: "10-massage package", sessions: 10, priceMinor: 80000 },
  ],
  membership: { name: "Monthly massage membership", sessions: 1, priceMinor: 8500 },
  roomRentMinor: 65000,
  vendors: {},
  extraVendors: [],
  memos: {
    rent: "Studio rent", linens: "Linen service", linensLabel: "Linen service", cleaning: "Studio cleaning",
    supplies: "Treatment supplies", suppliesLabel: "Oils, lotions and table covers", supplyRule: "Treatment supplies",
    equipment: "New massage table", equipmentLabel: "Electric massage table", education: "Myofascial release workshop",
    lobby: "Tea and water for the lobby",
  },
  equipmentMinor: 148000,
  educationMinor: 39500,
  extras: [],
};

const HAIR: DemoFlavor = {
  services: [
    { name: "Women's cut and style", priceMinor: 6500, template: "inc_hair", weight: 28 },
    { name: "Men's cut", priceMinor: 3500, template: "inc_hair", weight: 20 },
    { name: "Blowout", priceMinor: 4500, template: "inc_hair", weight: 10 },
    { name: "Kids' cut", priceMinor: 2500, template: "inc_hair", weight: 6 },
    { name: "Single-process color", priceMinor: 9500, template: "inc_hair_color", weight: 14 },
    { name: "Partial highlights", priceMinor: 14500, template: "inc_hair_color", weight: 9 },
    { name: "Balayage", priceMinor: 21000, template: "inc_hair_color", weight: 6 },
    { name: "Gloss and toner", priceMinor: 5000, template: "inc_hair_color", weight: 5 },
    { name: "Keratin smoothing", priceMinor: 25000, template: "inc_hair_color", weight: 2 },
  ],
  products: [
    { name: "Sulfate-free shampoo", priceMinor: 2800 },
    { name: "Repair conditioner", priceMinor: 2800 },
    { name: "Styling cream", priceMinor: 2200 },
    { name: "Heat protectant spray", priceMinor: 2400 },
  ],
  packages: [
    { name: "5-blowout package", sessions: 5, priceMinor: 20000 },
    { name: "10-blowout package", sessions: 10, priceMinor: 37500 },
  ],
  membership: { name: "Monthly blowout membership", sessions: 1, priceMinor: 4000 },
  roomRentMinor: 90000,
  vendors: {
    landlord: { name: "Sample Property Management", bank: "SAMPLE PROPERTY MGMT RENT" },
    linens: { name: "Fresh Towel Co (sample)", bank: "FRESH TOWEL CO SAMPLE" },
    supplies: { name: "Sample Salon Supply", bank: "SAMPLE SALON SUPPLY" },
    wholesale: { name: "Sample Beauty Wholesale", bank: "SAMPLE BEAUTY WHOLESALE" },
    education: { name: "Example Color Academy", bank: "EXAMPLE COLOR ACADEMY" },
    tables: { name: "Example Salon Furniture", bank: "EXAMPLE SALON FURNITURE" },
  },
  extraVendors: [{ key: "tools", name: "Example Shear Sharpening", bank: "EXAMPLE SHEAR SHARPENING" }],
  memos: {
    rent: "Salon rent", linens: "Towel and cape service", linensLabel: "Towels and capes", cleaning: "Salon cleaning",
    supplies: "Back-bar supplies", suppliesLabel: "Color, developer and foils", supplyRule: "Salon supplies",
    equipment: "New styling chair", equipmentLabel: "Hydraulic styling chair", education: "Balayage and color correction class",
    lobby: "Coffee and water for clients",
  },
  equipmentMinor: 89000,
  educationMinor: 45000,
  extras: [
    { month: 4, day: 8, vendor: "supplies", template: "exp_tools", amountMinor: 28900, label: "Professional blow dryer", memo: "New blow dryer" },
    { month: 8, day: 19, vendor: "tools", template: "exp_tools", amountMinor: 9500, label: "Shear sharpening, three pairs", memo: "Shear sharpening" },
  ],
};

const BEAUTY: DemoFlavor = {
  services: [
    { name: "Gel manicure", priceMinor: 4500, template: "inc_beauty", weight: 26 },
    { name: "Spa pedicure", priceMinor: 5500, template: "inc_beauty", weight: 20 },
    { name: "Full set, acrylic", priceMinor: 6500, template: "inc_beauty", weight: 10 },
    { name: "Lash extensions, full set", priceMinor: 15000, template: "inc_beauty", weight: 7 },
    { name: "Lash fill", priceMinor: 6500, template: "inc_beauty", weight: 10 },
    { name: "Brow shaping and tint", priceMinor: 4000, template: "inc_beauty", weight: 9 },
    { name: "Express facial", priceMinor: 6000, template: "inc_beauty", weight: 6 },
    { name: "Nail art, per set", priceMinor: 1500, template: "inc_beauty_addons", weight: 8 },
    { name: "Paraffin dip", priceMinor: 1200, template: "inc_beauty_addons", weight: 4 },
  ],
  products: [
    { name: "Cuticle oil", priceMinor: 1400 },
    { name: "Lash cleanser", priceMinor: 1800 },
    { name: "Hand cream", priceMinor: 1600 },
    { name: "Aftercare kit", priceMinor: 3200 },
  ],
  packages: [
    { name: "5-manicure package", sessions: 5, priceMinor: 20000 },
    { name: "4-lash-fill package", sessions: 4, priceMinor: 24000 },
  ],
  membership: { name: "Monthly manicure membership", sessions: 1, priceMinor: 3800 },
  roomRentMinor: 70000,
  vendors: {
    linens: { name: "Fresh Towel Co (sample)", bank: "FRESH TOWEL CO SAMPLE" },
    supplies: { name: "Sample Nail and Lash Supply", bank: "SAMPLE NAIL LASH SUPPLY" },
    wholesale: { name: "Sample Beauty Wholesale", bank: "SAMPLE BEAUTY WHOLESALE" },
    education: { name: "Example Beauty Academy", bank: "EXAMPLE BEAUTY ACADEMY" },
    tables: { name: "Example Salon Furniture", bank: "EXAMPLE SALON FURNITURE" },
  },
  extraVendors: [],
  memos: {
    rent: "Studio rent", linens: "Towel service", linensLabel: "Towels", cleaning: "Studio cleaning",
    supplies: "Service supplies", suppliesLabel: "Gel polish, lash trays and wax", supplyRule: "Nail and lash supplies",
    equipment: "New manicure table", equipmentLabel: "Manicure table with dust collector", education: "Advanced lash styling course",
    lobby: "Water and snacks for clients",
  },
  equipmentMinor: 64000,
  educationMinor: 52500,
  extras: [
    { month: 4, day: 15, vendor: "supplies", template: "exp_tools", amountMinor: 15900, label: "LED nail lamp", memo: "New nail lamp" },
  ],
};

const FITNESS: DemoFlavor = {
  services: [
    { name: "Drop-in class", priceMinor: 2500, template: "inc_classes", weight: 44 },
    { name: "Intro class", priceMinor: 1500, template: "inc_classes", weight: 8 },
    { name: "Workshop", priceMinor: 4500, template: "inc_classes", weight: 5 },
    { name: "Private session, 60 min", priceMinor: 9000, template: "inc_training", weight: 15 },
    { name: "Duet session, 60 min", priceMinor: 12000, template: "inc_training", weight: 5 },
  ],
  products: [
    { name: "Grip socks", priceMinor: 1600 },
    { name: "Water bottle", priceMinor: 2200 },
    { name: "Studio tee", priceMinor: 2800 },
    { name: "Yoga mat", priceMinor: 6800 },
  ],
  packages: [
    { name: "10-class pack", sessions: 10, priceMinor: 20000 },
    { name: "20-class pack", sessions: 20, priceMinor: 36000 },
  ],
  membership: { name: "Monthly membership", sessions: 1, priceMinor: 12900 },
  roomRentMinor: 60000,
  vendors: {
    linens: { name: "Fresh Towel Co (sample)", bank: "FRESH TOWEL CO SAMPLE" },
    supplies: { name: "Sample Fitness Supply", bank: "SAMPLE FITNESS SUPPLY" },
    wholesale: { name: "Sample Activewear Wholesale", bank: "SAMPLE ACTIVEWEAR WHOLESALE" },
    education: { name: "Example Teacher Training", bank: "EXAMPLE TEACHER TRAINING" },
    tables: { name: "Example Fitness Equipment", bank: "EXAMPLE FITNESS EQUIPMENT" },
  },
  extraVendors: [{ key: "music", name: "Sample Music Licensing", bank: "SAMPLE MUSIC LICENSING" }],
  memos: {
    rent: "Studio rent", linens: "Towel service", linensLabel: "Towels", cleaning: "Studio cleaning",
    supplies: "Class supplies", suppliesLabel: "Mats, blocks and cleaning wipes", supplyRule: "Class supplies",
    equipment: "New reformer", equipmentLabel: "Studio reformer", education: "Advanced teacher training",
    lobby: "Water for the lobby",
  },
  equipmentMinor: 389000,
  educationMinor: 89000,
  extras: [
    { month: 1, day: 10, vendor: "music", template: "exp_music", amountMinor: 42000, label: "Class music license, one year", memo: "Music license" },
  ],
};

const CREATIVE: DemoFlavor = {
  services: [
    { name: "Portrait session", priceMinor: 35000, template: "inc_shoots", weight: 26 },
    { name: "Mini session", priceMinor: 15000, template: "inc_shoots", weight: 22 },
    { name: "Family session", priceMinor: 45000, template: "inc_shoots", weight: 14 },
    { name: "Headshots", priceMinor: 22500, template: "inc_shoots", weight: 12 },
    { name: "Extra edited images", priceMinor: 7500, template: "inc_projects", weight: 8 },
  ],
  products: [
    { name: "8x10 print", priceMinor: 4500 },
    { name: "Canvas wrap", priceMinor: 18500 },
    { name: "Keepsake album", priceMinor: 39500 },
    { name: "Digital image set", priceMinor: 12500 },
  ],
  packages: [
    { name: "3-session family plan", sessions: 3, priceMinor: 105000 },
    { name: "Headshot day for 5", sessions: 5, priceMinor: 95000 },
  ],
  membership: { name: "Monthly content plan", sessions: 1, priceMinor: 30000 },
  roomRentMinor: 40000,
  vendors: {
    linens: { name: "Sample Backdrop Co", bank: "SAMPLE BACKDROP CO" },
    supplies: { name: "Sample Photo Supply", bank: "SAMPLE PHOTO SUPPLY" },
    wholesale: { name: "Example Print Lab", bank: "EXAMPLE PRINT LAB" },
    education: { name: "Example Photo Workshops", bank: "EXAMPLE PHOTO WORKSHOPS" },
    tables: { name: "Example Camera Store", bank: "EXAMPLE CAMERA STORE" },
  },
  extraVendors: [],
  memos: {
    rent: "Studio rent", linens: "Backdrop cleaning", linensLabel: "Backdrops", cleaning: "Studio cleaning",
    supplies: "Shoot supplies", suppliesLabel: "Props, batteries and memory cards", supplyRule: "Shoot supplies",
    equipment: "New lens", equipmentLabel: "Portrait lens", education: "Lighting workshop",
    lobby: "Water and snacks for clients",
  },
  equipmentMinor: 189000,
  educationMinor: 45000,
  extras: [
    { month: 6, day: 9, vendor: "supplies", template: "exp_tools", amountMinor: 24900, label: "Speedlight flash", memo: "New flash" },
  ],
};

const OTHER: DemoFlavor = {
  services: [
    { name: "Standard appointment", priceMinor: 8000, template: "inc_services", weight: 40 },
    { name: "Extended appointment", priceMinor: 12000, template: "inc_services", weight: 20 },
    { name: "Consultation", priceMinor: 5000, template: "inc_services", weight: 12 },
    { name: "Add-on service", priceMinor: 3000, template: "inc_services_other", weight: 10 },
  ],
  products: [
    { name: "Care kit", priceMinor: 3000 },
    { name: "Refill pack", priceMinor: 1800 },
    { name: "Gift item", priceMinor: 2500 },
    { name: "Starter bundle", priceMinor: 4500 },
  ],
  packages: [
    { name: "5-visit package", sessions: 5, priceMinor: 37500 },
    { name: "10-visit package", sessions: 10, priceMinor: 70000 },
  ],
  membership: { name: "Monthly membership", sessions: 1, priceMinor: 7500 },
  roomRentMinor: 50000,
  vendors: {
    linens: { name: "Fresh Towel Co (sample)", bank: "FRESH TOWEL CO SAMPLE" },
    supplies: { name: "Sample Supply Co", bank: "SAMPLE SUPPLY CO" },
    wholesale: { name: "Sample Wholesale", bank: "SAMPLE WHOLESALE" },
    education: { name: "Example Training Institute", bank: "EXAMPLE TRAINING INST" },
    tables: { name: "Example Equipment Co", bank: "EXAMPLE EQUIPMENT CO" },
  },
  extraVendors: [],
  memos: {
    rent: "Studio rent", linens: "Laundry service", linensLabel: "Laundry", cleaning: "Studio cleaning",
    supplies: "Supplies", suppliesLabel: "Supplies used in services", supplyRule: "Service supplies",
    equipment: "New work station", equipmentLabel: "Work station", education: "Professional workshop",
    lobby: "Water for the lobby",
  },
  equipmentMinor: 120000,
  educationMinor: 35000,
  extras: [],
};

/**
 * Appointment businesses share one generator. An app business sells through
 * stores and its own site, so its sample books need their own shape; until
 * then it falls back to the general list.
 */
export type AppointmentType = Exclude<BusinessType, "software" | "marketplace">;
export const DEMO_FLAVORS: Record<AppointmentType, DemoFlavor> = { wellness: WELLNESS, hair: HAIR, beauty: BEAUTY, fitness: FITNESS, creative: CREATIVE, other: OTHER };

