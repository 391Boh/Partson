import { readFile } from "node:fs/promises";

import {
  fetchPriceEuroMapByLookupKeys,
  fetchCatalogProductsByQuery,
  type CatalogProduct,
} from "app/lib/catalog-server";
import { isPublicCatalogProduct } from "app/lib/public-catalog-product";
import { isIndexableProduct } from "app/lib/product-indexing";
import { buildProductPath } from "app/lib/product-url";

const parsePositiveInt = (value: string | undefined, fallbackValue: number) => {
  const numeric = Number(value);

  if (!Number.isFinite(numeric) || numeric <= 0) {
    return fallbackValue;
  }

  return Math.floor(numeric);
};

const parseOptionalPositiveInt = (value: string | undefined) => {
  if (!value) {
    return null;
  }

  const numeric = Number(value);

  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }

  return Math.floor(numeric);
};

const PRODUCT_SITEMAP_MAX_ITEMS = parsePositiveInt(
  process.env.PRODUCT_SITEMAP_MAX_ITEMS,
  1000
);

const PRODUCT_SITEMAP_MAX_BATCHES = parseOptionalPositiveInt(
  process.env.PRODUCT_SITEMAP_MAX_BATCHES
);

const PRODUCT_SITEMAP_QUERY_PAGE_SIZE = Math.min(
  500,
  parsePositiveInt(process.env.PRODUCT_SITEMAP_PAGE_SIZE, 180)
);

const PRODUCT_SITEMAP_SOURCE_TIMEOUT_MS = parsePositiveInt(
  process.env.PRODUCT_SITEMAP_SOURCE_TIMEOUT_MS,
  6000
);

// A single slow/dropped 1C response used to abort the whole sitemap/feed
// build with zero retries — one transient timeout on page 1 meant an empty
// Google Merchant feed run. Retry a couple of times before giving up, and
// size the outer fallback window to fit every attempt plus backoff.
const PRODUCT_SITEMAP_SOURCE_RETRIES = parsePositiveInt(
  process.env.PRODUCT_SITEMAP_SOURCE_RETRIES,
  2
);
const PRODUCT_SITEMAP_SOURCE_RETRY_DELAY_MS = parsePositiveInt(
  process.env.PRODUCT_SITEMAP_SOURCE_RETRY_DELAY_MS,
  500
);
const PRODUCT_SITEMAP_SOURCE_FALLBACK_TIMEOUT_MS =
  PRODUCT_SITEMAP_SOURCE_TIMEOUT_MS * (PRODUCT_SITEMAP_SOURCE_RETRIES + 1) +
  PRODUCT_SITEMAP_SOURCE_RETRY_DELAY_MS * PRODUCT_SITEMAP_SOURCE_RETRIES +
  2000;

const PRODUCT_SITEMAP_PRICE_LOOKUP_CHUNK_SIZE = parsePositiveInt(
  process.env.PRODUCT_SITEMAP_PRICE_LOOKUP_CHUNK_SIZE,
  40
);

const PRODUCT_SITEMAP_PRICE_LOOKUP_CONCURRENCY = parsePositiveInt(
  process.env.PRODUCT_SITEMAP_PRICE_LOOKUP_CONCURRENCY,
  2
);

const PRODUCT_SITEMAP_PRICE_LOOKUP_TIMEOUT_MS = parsePositiveInt(
  process.env.PRODUCT_SITEMAP_PRICE_LOOKUP_TIMEOUT_MS,
  5000
);

const PRODUCT_SITEMAP_PRICE_LOOKUP_LIMIT =
  parseOptionalPositiveInt(process.env.PRODUCT_SITEMAP_PRICE_LOOKUP_LIMIT) ?? 0;

const PRODUCT_SITEMAP_BUILD_TIMEOUT_MS = parseOptionalPositiveInt(
  process.env.PRODUCT_SITEMAP_BUILD_TIMEOUT_MS
);

const PRODUCT_SITEMAP_MAX_SOURCE_PAGES = parseOptionalPositiveInt(
  process.env.PRODUCT_SITEMAP_MAX_SOURCE_PAGES
);

const PRODUCT_SITEMAP_SNAPSHOT_PATH = ".cache/product-sitemap-entries.json";
const PRODUCT_SITEMAP_PRICED_SNAPSHOT_PATH =
  ".cache/product-sitemap-priced-entries.json";

const shouldBypassProductSitemapCache = () =>
  process.env.PRODUCT_SITEMAP_DISABLE_CACHE === "1";

const shouldUseProductSitemapSnapshot = () =>
  !shouldBypassProductSitemapCache() &&
  process.env.PRODUCT_SITEMAP_USE_SNAPSHOT !== "0";

let productSitemapEntryBatchesMemory: ProductSitemapEntry[][] | null = null;
let productSitemapEntryBatchesPromise: Promise<ProductSitemapEntry[][]> | null = null;
let pricedProductSitemapEntryBatchesMemory: PricedProductSitemapGeneration | null = null;
let pricedProductSitemapEntryBatchesPromise: Promise<PricedProductSitemapGeneration> | null = null;
let snapshotCacheCheckedAt = 0;
const expireSnapshotCaches = () => {
  if (!shouldUseProductSitemapSnapshot() || Date.now() - snapshotCacheCheckedAt < 300_000) return;
  snapshotCacheCheckedAt = Date.now();
  productSitemapEntryBatchesMemory = null;
  pricedProductSitemapEntryBatchesMemory = null;
};

const formatLoggedError = (error: unknown) => {
  if (error instanceof Error) {
    return error.message.trim();
  }

  if (typeof error === "string") {
    return error.trim();
  }

  return "";
};

const logProductSitemapFailure = (message: string, error: unknown) => {
  const formattedError = formatLoggedError(error);
  console.warn(formattedError ? `${message}: ${formattedError}` : message);
};

export type ProductSitemapEntry = {
  gtin?: string;
  code: string;
  article?: string;
  name?: string;
  producer?: string;
  group?: string;
  subGroup?: string;
  category?: string;
  hasPhoto?: boolean;
  quantity: number;
  priceEuro?: number | null;
  // The fitment line (first line of the 1C description), saved at build so
  // product and brand pages have it without a warm in-memory catalog.
  fitment?: string;
  hasSeoDetails?: boolean;
};

const FITMENT_LINE_MAX_LENGTH = 400;
const firstDescriptionLine = (value?: string) => {
  const line = (value || "").split(/\r?\n/)[0]?.replace(/\s+/g, " ").trim() || "";
  return line ? line.slice(0, FITMENT_LINE_MAX_LENGTH) : undefined;
};

const toProductSitemapEntry = (product: CatalogProduct): ProductSitemapEntry | null => {
  if (!isIndexableProduct(product)) {
    return null;
  }

  const code = (product.code || "").trim();

  if (!code) {
    return null;
  }
  const priceEuro =
    typeof product.priceEuro === "number" &&
    Number.isFinite(product.priceEuro) &&
    product.priceEuro > 0
      ? product.priceEuro
      : null;

  return {
    code,
    gtin: product.gtin,
    article: (product.article || "").trim() || undefined,
    name: product.name,
    producer: product.producer,
    group: product.group,
    subGroup: product.subGroup,
    category: product.category,
    hasPhoto: product.hasPhoto,
    quantity: Number.isFinite(product.quantity) ? Math.max(0, product.quantity) : 0,
    priceEuro,
    fitment: firstDescriptionLine(product.description),
    hasSeoDetails: product.hasPhoto === true ? undefined : true,
  };
};

const toSnapshotProductSitemapEntry = (value: unknown): ProductSitemapEntry | null => {
  if (!value || typeof value !== "object") return null;

  const record = value as Partial<ProductSitemapEntry>;
  const code = (record.code || "").trim();
  if (!code) return null;

  const article = (record.article || "").trim();
  const name = (record.name || "").trim();
  const producer = (record.producer || "").trim();
  const group = (record.group || "").trim();
  const subGroup = (record.subGroup || "").trim();
  const category = (record.category || "").trim();
  const quantity =
    typeof record.quantity === "number" && Number.isFinite(record.quantity)
      ? Math.max(0, record.quantity)
      : 0;
  const priceEuro =
    typeof record.priceEuro === "number" &&
    Number.isFinite(record.priceEuro) &&
    record.priceEuro > 0
      ? record.priceEuro
      : null;

  return {
    code,
    gtin: typeof record.gtin === "string" ? record.gtin : undefined,
    article: article || undefined,
    name: name || undefined,
    producer: producer || undefined,
    group: group || undefined,
    subGroup: subGroup || undefined,
    category: category || undefined,
    hasPhoto: record.hasPhoto,
    quantity,
    priceEuro,
    fitment: firstDescriptionLine(record.fitment),
    hasSeoDetails: record.hasSeoDetails === true || undefined,
  };
};

const readProductSitemapEntriesSnapshot = async () => {
  const text = await readFile(PRODUCT_SITEMAP_SNAPSHOT_PATH, "utf8").catch(() => "");
  if (!text) return [];

  try {
    const parsed = JSON.parse(text) as unknown;
    const rawEntries = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)
        ? (parsed as { entries: unknown[] }).entries
        : [];

    return rawEntries
      .map(toSnapshotProductSitemapEntry)
      .filter(
        (entry): entry is ProductSitemapEntry =>
          Boolean(entry && isPublicCatalogProduct(entry))
      );
  } catch (error) {
    logProductSitemapFailure("Failed to read product sitemap snapshot", error);
    return [];
  }
};

const readPricedProductSitemapEntriesSnapshot = async () => {
  const text = await readFile(PRODUCT_SITEMAP_PRICED_SNAPSHOT_PATH, "utf8").catch(
    () => ""
  );
  if (!text) return [];

  try {
    const parsed = JSON.parse(text) as unknown;
    const rawEntries = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { entries?: unknown }).entries)
        ? (parsed as { entries: unknown[] }).entries
        : [];

    return rawEntries
      .map(toSnapshotProductSitemapEntry)
      .filter((entry): entry is ProductSitemapEntry =>
        Boolean(entry && isIndexableProduct(entry))
      );
  } catch (error) {
    logProductSitemapFailure("Failed to read priced product sitemap snapshot", error);
    return [];
  }
};

async function withTimeoutFallback<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T
): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(fallback);
    }, ms);

    promise
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

const buildProductSitemapEntryBatches = async (): Promise<ProductSitemapEntry[][]> => {
  const seenCodes = new Set<string>();
  const seenRequestStates = new Set<string>();
  const batches: ProductSitemapEntry[][] = [];
  let currentBatch: ProductSitemapEntry[] = [];
  const startedAt = Date.now();
  let cursor = "";
  let page = 1;
  let sourcePageCount = 0;

  while (true) {
    if (
      PRODUCT_SITEMAP_MAX_SOURCE_PAGES != null &&
      sourcePageCount >= PRODUCT_SITEMAP_MAX_SOURCE_PAGES
    ) {
      break;
    }

    if (
      PRODUCT_SITEMAP_BUILD_TIMEOUT_MS != null &&
      Date.now() - startedAt >= PRODUCT_SITEMAP_BUILD_TIMEOUT_MS
    ) {
      break;
    }

    const requestState = cursor ? `cursor:${cursor}` : `page:${page}`;
    if (seenRequestStates.has(requestState)) {
      break;
    }
    seenRequestStates.add(requestState);
    sourcePageCount += 1;

    const fallbackPageResult: Awaited<ReturnType<typeof fetchCatalogProductsByQuery>> = {
      items: [],
      hasMore: false,
      nextCursor: "",
      cursorField: null,
    };

    const pageResult = await withTimeoutFallback(
      fetchCatalogProductsByQuery({
        page,
        limit: PRODUCT_SITEMAP_QUERY_PAGE_SIZE,
        cursor,
        includePriceEnrichment: false,
        includeDescription: true,
        preferLegacySource: false,
        forceAllgoodsSource: true,
        pricedItemsOnly: true,
        timeoutMs: PRODUCT_SITEMAP_SOURCE_TIMEOUT_MS,
        retries: PRODUCT_SITEMAP_SOURCE_RETRIES,
        retryDelayMs: PRODUCT_SITEMAP_SOURCE_RETRY_DELAY_MS,
        cacheTtlMs: 1000 * 60 * 5,
      }),
      PRODUCT_SITEMAP_SOURCE_FALLBACK_TIMEOUT_MS,
      fallbackPageResult
    );

    if (pageResult.items.length === 0 && fallbackPageResult !== pageResult) {
      // Normal empty page, continue to the shared termination logic below.
    } else if (pageResult.items.length === 0) {
      const message = `Failed to fetch product sitemap source page for state "${requestState}"`;
      const timeoutMessage = `Operation timed out after ${PRODUCT_SITEMAP_SOURCE_FALLBACK_TIMEOUT_MS}ms (${PRODUCT_SITEMAP_SOURCE_RETRIES + 1} attempts of ${PRODUCT_SITEMAP_SOURCE_TIMEOUT_MS}ms each)`;
      logProductSitemapFailure(message, timeoutMessage);

      if (batches.length === 0 && currentBatch.length === 0) {
        throw new Error(`${message}: ${timeoutMessage}`);
      }

      break;
    }

    for (const product of pageResult.items) {
      const entry = toProductSitemapEntry(product);
      if (!entry) {
        continue;
      }

      const dedupeKey = entry.code.trim().toLowerCase();
      if (!dedupeKey || seenCodes.has(dedupeKey)) {
        continue;
      }

      seenCodes.add(dedupeKey);
      currentBatch.push(entry);

      if (currentBatch.length >= PRODUCT_SITEMAP_MAX_ITEMS) {
        batches.push(currentBatch);
        if (
          PRODUCT_SITEMAP_MAX_BATCHES != null &&
          batches.length >= PRODUCT_SITEMAP_MAX_BATCHES
        ) {
          return batches;
        }
        currentBatch = [];
      }
    }

    if (!pageResult.hasMore) {
      break;
    }

    const nextCursor = (pageResult.nextCursor || "").trim();
    if (nextCursor) {
      cursor = nextCursor;
      continue;
    }

    cursor = "";
    page += 1;
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  return batches;
};

const getProductSitemapEntryBatchesSafe = async () => {
  expireSnapshotCaches();
  if (shouldBypassProductSitemapCache()) {
    return buildProductSitemapEntryBatches();
  }

  if (shouldUseProductSitemapSnapshot()) {
    if (productSitemapEntryBatchesMemory) {
      return productSitemapEntryBatchesMemory;
    }

    if (productSitemapEntryBatchesPromise) {
      return productSitemapEntryBatchesPromise;
    }

    productSitemapEntryBatchesPromise = readProductSitemapEntriesSnapshot()
      .then((entries) => chunkProductSitemapEntries(entries))
      .then((batches) => {
        productSitemapEntryBatchesMemory = batches;
        return batches;
      })
      .finally(() => {
        productSitemapEntryBatchesPromise = null;
      });

    try {
      return await productSitemapEntryBatchesPromise;
    } catch (error) {
      logProductSitemapFailure("Failed to resolve product sitemap entry batches", error);
      return [] as ProductSitemapEntry[][];
    }
  }

  if (productSitemapEntryBatchesMemory) {
    return productSitemapEntryBatchesMemory;
  }

  if (productSitemapEntryBatchesPromise) {
    return productSitemapEntryBatchesPromise;
  }

  productSitemapEntryBatchesPromise = buildProductSitemapEntryBatches()
    .then((batches) => {
      productSitemapEntryBatchesMemory = batches;
      return batches;
    })
    .finally(() => {
      productSitemapEntryBatchesPromise = null;
    });

  try {
    return await productSitemapEntryBatchesPromise;
  } catch (error) {
    logProductSitemapFailure("Failed to resolve product sitemap entry batches", error);
    return [] as ProductSitemapEntry[][];
  }
};

const getProductSitemapEntryLookupKeys = (entry: ProductSitemapEntry) =>
  Array.from(
    new Set(
      [entry.article, entry.code]
        .map((value) => (value || "").trim())
        .filter(Boolean)
    )
  );

const hasResolvedPrice = (
  prices: Record<string, number>,
  entry: ProductSitemapEntry
) => {
  const articleKey = (entry.article || "").trim().toLowerCase();
  const codeKey = (entry.code || "").trim().toLowerCase();
  const price = (articleKey ? prices[articleKey] : undefined) ?? prices[codeKey];

  return typeof price === "number" && Number.isFinite(price) && price > 0;
};

const lookupProductSitemapPrices = async (
  entries: ProductSitemapEntry[],
  options?: { includeDirectLookup?: boolean }
) => {
  const prices: Record<string, number> = {};
  const chunkSize = Math.max(1, PRODUCT_SITEMAP_PRICE_LOOKUP_CHUNK_SIZE);
  const chunks: ProductSitemapEntry[][] = [];

  for (let start = 0; start < entries.length; start += chunkSize) {
    chunks.push(entries.slice(start, start + chunkSize));
  }

  let nextChunkIndex = 0;
  const workerCount = Math.min(
    Math.max(1, PRODUCT_SITEMAP_PRICE_LOOKUP_CONCURRENCY),
    chunks.length
  );

  const runWorker = async () => {
    while (nextChunkIndex < chunks.length) {
      const chunkIndex = nextChunkIndex;
      nextChunkIndex += 1;
      const chunk = chunks[chunkIndex] ?? [];
      const lookupKeys = Array.from(
        new Set(chunk.flatMap(getProductSitemapEntryLookupKeys))
      );
      if (lookupKeys.length === 0) continue;

      const chunkPrices = await fetchPriceEuroMapByLookupKeys(lookupKeys, {
        sourceTimeoutMs: PRODUCT_SITEMAP_PRICE_LOOKUP_TIMEOUT_MS,
        sourceCacheTtlMs: 1000 * 60 * 5,
        timeoutMs: PRODUCT_SITEMAP_PRICE_LOOKUP_TIMEOUT_MS,
        retries: 1,
        retryDelayMs: 180,
        cacheTtlMs: 1000 * 60 * 10,
        includeDirectLookup: options?.includeDirectLookup === true,
        includePricesPost: true,
        directConcurrency: 2,
        maxKeys: lookupKeys.length,
      }).catch(() => ({} as Record<string, number>));

      for (const [key, value] of Object.entries(chunkPrices)) {
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
        prices[key] = value;
      }
    }
  };

  await Promise.allSettled(Array.from({ length: workerCount }, runWorker));
  return prices;
};

const enrichProductSitemapEntriesWithPrices = async (
  entries: ProductSitemapEntry[]
) => {
  const missingPriceEntries = entries
    .filter((entry) => !isIndexableProduct(entry))
    .slice(0, PRODUCT_SITEMAP_PRICE_LOOKUP_LIMIT);

  if (missingPriceEntries.length === 0) {
    return entries;
  }

  const sourcePrices = await lookupProductSitemapPrices(missingPriceEntries, {
    includeDirectLookup: false,
  });
  const directLookupEntries = missingPriceEntries.filter(
    (entry) => !hasResolvedPrice(sourcePrices, entry)
  );
  const directPrices =
    directLookupEntries.length > 0
      ? await lookupProductSitemapPrices(directLookupEntries, {
          includeDirectLookup: true,
        })
      : {};
  const prices = {
    ...sourcePrices,
    ...directPrices,
  };

  if (Object.keys(prices).length === 0) {
    return entries;
  }

  return entries.map((entry) => {
    if (isIndexableProduct(entry)) {
      return entry;
    }

    const articleKey = (entry.article || "").trim().toLowerCase();
    const codeKey = (entry.code || "").trim().toLowerCase();
    const priceEuro = (articleKey ? prices[articleKey] : undefined) ?? prices[codeKey];

    if (
      typeof priceEuro !== "number" ||
      !Number.isFinite(priceEuro) ||
      priceEuro <= 0
    ) {
      return entry;
    }

    return {
      ...entry,
      priceEuro,
    };
  });
};

const chunkProductSitemapEntries = (entries: ProductSitemapEntry[]) => {
  const batches: ProductSitemapEntry[][] = [];

  for (let index = 0; index < entries.length; index += PRODUCT_SITEMAP_MAX_ITEMS) {
    batches.push(entries.slice(index, index + PRODUCT_SITEMAP_MAX_ITEMS));
  }

  return batches;
};

// The priced product sitemap is split by a stable hash of each canonical URL,
// not by array position. Every child XML is ISR-cached on its own (and can be
// rendered by another PM2 process, or an hour apart), so with positional
// chunks one insert/delete before a boundary shifted it: 28.12.2026 the same
// URL closed /product/sitemap/5.xml and opened 6.xml while another product
// fell between the two. A URL's partition now depends only on the URL and the
// partition count, so files cut from different snapshot generations can
// never list a URL twice or drop one both generations contain; a new or
// removed product only touches its own file.
const PRODUCT_SITEMAP_PARTITIONS = Math.min(
  1000,
  parsePositiveInt(process.env.PRODUCT_SITEMAP_PARTITIONS, 16)
);
// The sitemaps.org per-file limit. 16 partitions hold ~800k URLs.
const SITEMAP_URL_LIMIT = 50_000;

type PricedProductSitemapGeneration = {
  /** Canonical-deduplicated entries in source order (first record owns a URL). */
  entries: ProductSitemapEntry[];
  /** PRODUCT_SITEMAP_PARTITIONS lists, each sorted by URL. */
  partitions: ProductSitemapEntry[][];
};

// FNV-1a over UTF-16 code units: identical in every process and release.
export const getProductSitemapPartitionIndex = (
  productPath: string,
  partitionCount = PRODUCT_SITEMAP_PARTITIONS
) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < productPath.length; index += 1) {
    hash ^= productPath.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % Math.max(1, partitionCount);
};

const buildPricedProductSitemapGeneration = (
  sourceEntries: ProductSitemapEntry[]
): PricedProductSitemapGeneration => {
  const seen = new Set<string>();
  const entries: ProductSitemapEntry[] = [];
  const keyed: Array<{ path: string; entry: ProductSitemapEntry }>[] = Array.from(
    { length: PRODUCT_SITEMAP_PARTITIONS },
    () => []
  );
  // Different 1C records can share one canonical page (same name/article).
  // Deduplicate before partitioning, keeping the first record like the route
  // resolver and Merchant feed do. The full source snapshot stays intact for
  // exact-code lookups and exports.
  for (const entry of sourceEntries) {
    const path = buildProductPath(entry);
    if (seen.has(path)) continue;
    seen.add(path);
    entries.push(entry);
    keyed[getProductSitemapPartitionIndex(path)].push({ path, entry });
  }
  const partitions = keyed.map((items, index) => {
    if (items.length > SITEMAP_URL_LIMIT) {
      console.error(
        `Product sitemap partition ${index} has ${items.length} URLs (limit ${SITEMAP_URL_LIMIT}); raise PRODUCT_SITEMAP_PARTITIONS`
      );
    }
    // Deterministic order inside a file, independent of the source order.
    return items
      .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
      .map((item) => item.entry);
  });
  return { entries, partitions };
};

const EMPTY_PRICED_GENERATION: PricedProductSitemapGeneration = { entries: [], partitions: [] };

const getPricedProductSitemapEntryBatchesSafe = async () => {
  expireSnapshotCaches();
  if (shouldBypassProductSitemapCache()) {
    const allEntries = (await buildProductSitemapEntryBatches()).flat();
    const enrichedEntries = await enrichProductSitemapEntriesWithPrices(allEntries);
    return buildPricedProductSitemapGeneration(
      enrichedEntries.filter(isIndexableProduct)
    );
  }

  if (shouldUseProductSitemapSnapshot()) {
    if (pricedProductSitemapEntryBatchesMemory) {
      return pricedProductSitemapEntryBatchesMemory;
    }

    if (pricedProductSitemapEntryBatchesPromise) {
      return pricedProductSitemapEntryBatchesPromise;
    }

    pricedProductSitemapEntryBatchesPromise =
      readPricedProductSitemapEntriesSnapshot()
        .then(async (entries) => {
          if (entries.length > 0) {
            return entries;
          }

          const allSnapshotEntries = await readProductSitemapEntriesSnapshot();
          return allSnapshotEntries.filter(isIndexableProduct);
        })
        .then((entries) => buildPricedProductSitemapGeneration(entries))
        .then((generation) => {
          pricedProductSitemapEntryBatchesMemory = generation;
          return generation;
        })
        .finally(() => {
          pricedProductSitemapEntryBatchesPromise = null;
        });

    try {
      return await pricedProductSitemapEntryBatchesPromise;
    } catch (error) {
      logProductSitemapFailure("Failed to resolve priced product sitemap batches", error);
      return EMPTY_PRICED_GENERATION;
    }
  }

  if (pricedProductSitemapEntryBatchesMemory) {
    return pricedProductSitemapEntryBatchesMemory;
  }

  if (pricedProductSitemapEntryBatchesPromise) {
    return pricedProductSitemapEntryBatchesPromise;
  }

  pricedProductSitemapEntryBatchesPromise = getProductSitemapEntryBatchesSafe()
    .then((batches) =>
      enrichProductSitemapEntriesWithPrices(batches.flat())
    )
    .then((entries) =>
      buildPricedProductSitemapGeneration(entries.filter(isIndexableProduct))
    )
    .then((generation) => {
      pricedProductSitemapEntryBatchesMemory = generation;
      return generation;
    })
    .finally(() => {
      pricedProductSitemapEntryBatchesPromise = null;
    });

  try {
    return await pricedProductSitemapEntryBatchesPromise;
  } catch (error) {
    logProductSitemapFailure("Failed to resolve priced product sitemap batches", error);
    return EMPTY_PRICED_GENERATION;
  }
};

// Keep the complete, non-deduplicated search source for exact-code lookups.
// The directory, cards and the ordinary snapshot still require real photos.
export const getProductSearchSnapshotEntries = async () => {
  const entries = await readPricedProductSitemapEntriesSnapshot();
  return entries.length ? entries : readProductSitemapEntriesSnapshot();
};

export const getAllProductSitemapEntries = async (options?: { includeSearchOnly?: boolean }) => {
  if (options?.includeSearchOnly && shouldUseProductSitemapSnapshot()) {
    return getProductSearchSnapshotEntries();
  }
  const batches = await getProductSitemapEntryBatchesSafe();
  const entries = batches.flat();
  if (shouldUseProductSitemapSnapshot()) return entries;
  const publicEntries = entries.filter(isPublicCatalogProduct);
  // If two records share a canonical URL, the photographed item which
  // already owns that URL in Merchant must remain first in the search source.
  return options?.includeSearchOnly
    ? publicEntries.concat(entries.filter(entry => !entry.hasPhoto))
    : publicEntries;
};

export const getAllPricedProductSitemapEntries = async () =>
  (await getPricedProductSitemapEntryBatchesSafe()).entries;

export const getAllProductSitemapSnapshotEntries = async () =>
  readProductSitemapEntriesSnapshot();

// The build-time fitment line of one product, or "" (see ProductSitemapEntry).
let snapshotFitmentByCode: Promise<Map<string, string>> | null = null;
export const getProductSnapshotFitment = async (code: string) => {
  snapshotFitmentByCode ??= getProductSearchSnapshotEntries().then((entries) =>
    new Map(entries.filter((entry) => entry.fitment).map((entry) => [entry.code.toLowerCase(), entry.fitment!]))
  );
  return (await snapshotFitmentByCode).get((code || "").trim().toLowerCase()) || "";
};

// A fixed id list (one per partition) whenever the catalog snapshot has
// products, so the index never disagrees with its children about which files
// exist; [] only while no snapshot is available (the index answers 503).
export const getPricedProductSitemapIds = async () => {
  const { entries, partitions } = await getPricedProductSitemapEntryBatchesSafe();
  if (!entries.length) return [];
  return partitions.map((_, index) => ({ id: String(index) }));
};

export const getPricedProductEntriesBySitemapId = async (id: string) => {
  if (!/^\d+$/.test(id)) return [];
  const numericId = Number(id);
  const { entries, partitions } = await getPricedProductSitemapEntryBatchesSafe();
  if (numericId >= PRODUCT_SITEMAP_PARTITIONS) return [];
  // An empty partition is valid, an empty catalog is an outage: fail so ISR
  // keeps serving the last good file instead of caching an empty one.
  if (!entries.length) throw new Error("Product sitemap snapshot unavailable");
  return partitions[numericId] ?? [];
};
