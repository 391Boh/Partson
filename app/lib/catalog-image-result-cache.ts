export type CatalogImageBatchResult = {
  key: string;
  code: string;
  article?: string;
  status: "ready" | "missing";
  src?: string;
  transient?: boolean;
};

const catalogImageResultCache = new Map<
  string,
  { expiresAt: number; result: CatalogImageBatchResult }
>();

const buildReadyResultCacheKey = (key: string) => `ready:${key}`;
const buildMissingResultCacheKey = (key: string, deep: boolean) =>
  `${deep ? "deep" : "fast"}:missing:${key}`;

// Each batch can contain dozens of photos. Check the requested key's TTL
// on every read, but sweep unrelated entries only once per interval.
const MAX_RESULTS = 8192;
let nextSweep = 0;
const pruneCatalogImageResultCache = (now: number) => {
  if (now < nextSweep) return;
  nextSweep = now + 30_000;
  for (const [key, entry] of catalogImageResultCache.entries()) {
    if (!entry || entry.expiresAt <= now) {
      catalogImageResultCache.delete(key);
    }
  }
};

export const clearCatalogImageResultCacheForProduct = (code: string, article?: string) => {
  const normalized = (code || "").trim().toLowerCase();
  if (!normalized) return;

  for (const key of catalogImageResultCache.keys()) {
    if (key.includes(normalized)) catalogImageResultCache.delete(key);
  }

  if (article) {
    const normalizedArticle = article.trim().toLowerCase();
    for (const key of catalogImageResultCache.keys()) {
      if (key.includes(normalizedArticle)) catalogImageResultCache.delete(key);
    }
  }
};

export const getCachedCatalogImageResult = (key: string, deep: boolean) => {
  const now = Date.now();
  pruneCatalogImageResultCache(now);

  const readyEntry = catalogImageResultCache.get(buildReadyResultCacheKey(key));
  if (readyEntry && readyEntry.expiresAt > now) {
    return { ...readyEntry.result };
  }

  const missingEntry = catalogImageResultCache.get(
    buildMissingResultCacheKey(key, deep)
  );
  if (missingEntry && missingEntry.expiresAt > now) {
    return { ...missingEntry.result };
  }

  return null;
};

export const writeCatalogImageResultCache = (
  result: CatalogImageBatchResult,
  deep: boolean,
  ttlMs: { ready: number; missing: number }
) => {
  if (!result.key || result.transient === true) return;

  const isReady = result.status === "ready" && Boolean(result.src);
  const cacheKey = isReady
    ? buildReadyResultCacheKey(result.key)
    : buildMissingResultCacheKey(result.key, deep);

  if (isReady) {
    catalogImageResultCache.delete(buildMissingResultCacheKey(result.key, true));
    catalogImageResultCache.delete(buildMissingResultCacheKey(result.key, false));
  } else {
    catalogImageResultCache.delete(buildReadyResultCacheKey(result.key));
  }

  catalogImageResultCache.delete(cacheKey);
  if (catalogImageResultCache.size >= MAX_RESULTS) {
    const oldest = catalogImageResultCache.keys().next().value;
    if (oldest !== undefined) catalogImageResultCache.delete(oldest);
  }
  catalogImageResultCache.set(cacheKey, {
    expiresAt: Date.now() + (isReady ? ttlMs.ready : ttlMs.missing),
    result: { ...result },
  });
};
