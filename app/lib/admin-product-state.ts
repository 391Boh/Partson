import "server-only";

import type { AdminEditState } from "app/lib/admin-edit-conflicts";
import { fetchExactCatalogProductByLookup } from "app/lib/catalog-server";

/** The product's current editable values, read from 1C without any cache.
 *  Null when 1C cannot answer in time — callers then skip the check rather
 *  than block an admin on a slow 1C. Admin-only: includes the purchase price. */
export async function readAdminProductState(
  code: string,
  options: { includeCostPrice?: boolean; timeoutMs?: number } = {}
): Promise<(AdminEditState & { code: string; group?: string; subGroup?: string; category?: string }) | null> {
  const fresh = await fetchExactCatalogProductByLookup(code, {
    cacheTtlMs: 0,
    retries: 0,
    timeoutMs: options.timeoutMs ?? 5_000,
    includeCostPrice: options.includeCostPrice !== false,
  }).catch(() => null);
  if (!fresh || fresh.code.trim().toLowerCase() !== code.trim().toLowerCase()) return null;
  return {
    code: fresh.code,
    name: fresh.name,
    article: fresh.article,
    producer: fresh.producer,
    priceEuro: typeof fresh.priceEuro === "number" ? fresh.priceEuro : null,
    costPriceEuro: typeof fresh.costPriceEuro === "number" ? fresh.costPriceEuro : null,
    quantity: Number.isFinite(fresh.quantity) ? fresh.quantity : null,
    group: fresh.group,
    subGroup: fresh.subGroup,
    category: fresh.category,
  };
}
