import type { GtmEcommercePayload } from "app/lib/gtm";

export type CartAnalyticsItem = {
  code: string;
  article?: string;
  name: string;
  producer?: string;
  price: number;
  category?: string;
  group?: string;
  subGroup?: string;
};

/**
 * GA4 add_to_cart / remove_from_cart for a change of `delta` units of a cart
 * line. Null when nothing measurable changed (zero units, no real price), so
 * a rejected add never reaches GA4, Google Ads or the Meta pixel.
 */
export function buildCartQuantityEvent(
  item: CartAnalyticsItem,
  delta: number
): { name: "add_to_cart" | "remove_from_cart"; ecommerce: GtmEcommercePayload } | null {
  const quantity = Math.abs(Math.trunc(delta));
  const price = Number(item.price);
  if (!item.code || quantity === 0 || !Number.isFinite(price) || price < 0) return null;

  return {
    name: delta > 0 ? "add_to_cart" : "remove_from_cart",
    ecommerce: {
      currency: "UAH",
      value: Math.round(price * quantity * 100) / 100,
      items: [
        {
          item_id: item.code,
          item_name: item.name || "Товар",
          ...(item.producer ? { item_brand: item.producer } : {}),
          ...(item.category ? { item_category: item.category } : {}),
          ...(item.group ? { item_category2: item.group } : {}),
          ...(item.subGroup ? { item_category3: item.subGroup } : {}),
          ...(item.article ? { item_variant: item.article } : {}),
          price,
          quantity,
        },
      ],
    },
  };
}
