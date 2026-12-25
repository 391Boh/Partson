// One availability rule for the Merchant/Meta feed and the product page's
// Offer structured data: Google flags items whose feed and page disagree.

// Sections of genuine vehicle parts. The store orders these from parts
// distributors when they are not on the shelf, so an empty shelf means
// "backorder", not "out of stock".
export const VEHICLE_PART_SECTIONS: ReadonlySet<string> = new Set([
  "Амортизація", "Гальмівна система", "Деталі двигуна", "Деталі для ТО",
  "Деталі підвіски", "Кузовні елементи", "Паливна система",
  "Привід та коробка передач", "Рульова система", "Система охолодження",
  "Склоочисники та омивачі",
]);

// Matches BACKORDER_LEAD_TIME ("1–3 дні") shown on the product page.
export const BACKORDER_MAX_DAYS = 3;

export type OfferAvailability = "in stock" | "backorder" | "out of stock";

export const resolveOfferAvailability = (input: {
  quantity: number;
  supplierOrder?: boolean;
  category?: string | null;
}): OfferAvailability => {
  if (input.quantity > 0 || input.supplierOrder) return "in stock";
  // VITOL goods (tools, accessories, lighting...) come from a single
  // supplier: when it has none, there is no date to promise.
  return VEHICLE_PART_SECTIONS.has((input.category || "").trim()) ? "backorder" : "out of stock";
};

// Merchant requires availability_date on backorder items.
export const backorderAvailabilityDate = (now = Date.now()) =>
  new Date(now + BACKORDER_MAX_DAYS * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

export const SCHEMA_AVAILABILITY: Record<OfferAvailability, string> = {
  "in stock": "https://schema.org/InStock",
  backorder: "https://schema.org/BackOrder",
  "out of stock": "https://schema.org/OutOfStock",
};
