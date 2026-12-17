import "server-only";

import type { CatalogProduct } from "app/lib/catalog-server";
import { BoundedMap } from "app/lib/bounded-map";

export type CatalogPageApiPayload = {
  items: CatalogProduct[];
  prices: Record<string, number | null>;
  images: Record<string, string>;
  hasMore: boolean;
  nextCursor: string;
  cursorField?: string;
  totalCount?: number | null;
  serviceUnavailable?: boolean;
  message?: string;
  stale?: boolean;
  // Set when the literal search query returned nothing and a keyboard-layout
  // correction (e.g. a UA-typed query read as EN) found results instead —
  // these items match this corrected query, not the one the client sent.
  correctedQuery?: string;
  // Quick-search suggestions only: where most of the matches belong.
  facets?: {
    categories: Array<{ label: string; count: number; href: string }>;
    producers: Array<{ label: string; count: number; href: string }>;
  };
  directOffset?: number;
};

export type RouteSuccessCacheEntry = {
  freshUntil: number;
  staleUntil: number;
  value: CatalogPageApiPayload;
};

// Shared with app/api/catalog-page/route.ts (its fresh/stale response cache,
// keyed by filter+search+page) so admin mutation routes can bust it too —
// a route.ts file can only export HTTP method handlers, not arbitrary
// functions, hence living here instead. Without this, an edited product's
// new image/article/producer/price kept showing on /katalog listings for up
// to the fresh window (10 min) — or the stale window (4h) if a live refetch
// failed — after clearAllOneCCache() had already cleared the 1C layer.
// Filter + search + cursor combinations can grow for up to four hours.
export const routeSuccessCache = new BoundedMap<string, RouteSuccessCacheEntry>(512);

// Other derived catalog caches (e.g. the parameter-filter base in
// catalog-params-server.ts) register here so the same admin-write clear
// reaches them without this module importing them.
export const catalogRouteCacheClearHooks = new Set<() => void>();

export const clearCatalogPageRouteCache = () => {
  const size = routeSuccessCache.size;
  routeSuccessCache.clear();
  for (const hook of catalogRouteCacheClearHooks) hook();
  return size;
};
