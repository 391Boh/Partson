import { fetchCatalogProductsByQuery, type CatalogProduct } from "app/lib/catalog-server";
import { VITOL_GROUP_SECTION } from "app/lib/vitol-groups";

// The top-level 1C sections the new-arrival groups live in ("Аксесуари",
// "Інструмент", "Освітлення", …). /nove-nadkhodzhennya lists the in-stock
// products of each one.
export const NEW_ARRIVAL_SECTIONS: string[] = Array.from(new Set(Object.values(VITOL_GROUP_SECTION)));

// One shared request per section, so the page and the build-input sync
// (scripts/prepare-build-inputs.ts) send the identical 1C body: a snapshot-only
// production build finds exactly what sync recorded. Only the time budget may
// differ between callers — it is not part of the request.
export const fetchNewArrivalSectionStock = (
  section: string,
  { timeoutMs = 5000, retries = 0 }: { timeoutMs?: number; retries?: number } = {}
): Promise<CatalogProduct[]> =>
  fetchCatalogProductsByQuery({
    page: 1,
    limit: 60,
    group: section,
    onlyInStock: true,
    pricedItemsOnly: true,
    forceAllgoodsSource: true,
    includePriceEnrichment: true,
    timeoutMs,
    retries,
  }).then((result) => result.items);
