import { splitProductFitmentLine } from "./product-fitment-format";
import { hasPublicCatalogPrice } from "./public-catalog-product";

type SearchProduct = {
  priceEuro?: number | null;
  hasPhoto?: boolean;
  quantity: number;
  article?: string;
  producer?: string;
  description?: string;
  fitment?: string;
  hasSeoDetails?: boolean;
};

// Preserve evidence from the original description even when the compact
// sitemap snapshot only retains its first line.
export function hasProductSeoDetails(description = "") {
  const text = description.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").trim();
  if (text.replace(/\s+/g, " ").length >= 120) return true;
  if (/(?:^|[\s(])(?:O[EЕ]M?|ОЕ[МM]?|оригінальний номер)\s*(?:№|номер|код)?\s*[:#-]?\s*(?=[\da-z./-]*\d)[\da-z./-]{4,}/iu.test(text)) return true;
  return Boolean(splitProductFitmentLine(text.split(/\r?\n/, 1)[0])?.groups.some(group => group.models.length));
}

// Organic search only. Product cards and Merchant listings still require a photo.
export function isIndexableProduct(product: SearchProduct) {
  if (!hasPublicCatalogPrice(product)) return false;
  if (product.hasPhoto === true) return true;
  const maker = product.producer?.trim();
  return Boolean(
    product.quantity > 0 && Number.isFinite(product.quantity) &&
    product.article?.trim() && maker && !/^(?:no[ _-]*brand|partson|без бренду|-)$/iu.test(maker) &&
    (product.hasSeoDetails || hasProductSeoDetails(product.description || product.fitment))
  );
}
