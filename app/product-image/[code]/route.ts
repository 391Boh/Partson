import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { NextResponse } from "next/server";
import sharp from "sharp";
import { awaitInFlightCatalogImage } from "app/lib/catalog-image-batch-server";
import { CATALOG_IMAGE_VARIANT, optimizeCatalogImage } from "app/lib/catalog-image-optimize";

import { PRODUCT_IMAGE_FALLBACK_PATH } from "app/lib/product-image-constants";
import {
  fetchProductImageBase64,
  fetchProductImageBase64BatchDetailed,
  wasImageAuthoritativelyMissing,
} from "app/lib/product-image";
import { findCatalogProductByCode } from "app/lib/catalog-server";
import {
  getProductRouteImageCacheRevision,
  isRouteImageCacheInvalidating,
  pruneRouteImageHitCache,
  pruneRouteMissCache,
  readPersistentRouteImage,
  removePersistentRouteImage,
  routeImageHitCache,
  routeImageInFlight,
  routeMissCache,
  writePersistentRouteImage,
} from "app/lib/product-image-route-cache";

export const runtime = "nodejs";

interface ProductImageRouteContext {
  params: Promise<{ code: string }>;
}

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

// nginx caches this route ignoring Cache-Control (partson.conf on the server), but it
// honours X-Accel-Expires: a miss that only means "1C did not answer in time"
// must not be kept there, or the photo stays hidden for every visitor.
const NGINX_NO_CACHE = { "x-accel-expires": "0" };
const isNoStore = (cacheControl?: string) => Boolean(cacheControl?.includes("no-store"));

const fallbackRedirect = (request: Request, cacheControl?: string) => {
  const response = NextResponse.redirect(new URL(PRODUCT_IMAGE_FALLBACK_PATH, request.url), 307);
  response.headers.set(
    "cache-control",
    cacheControl || "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400"
  );
  if (isNoStore(cacheControl)) response.headers.set("x-accel-expires", "0");
  return response;
};
const fallbackNotFound = (cacheControl?: string) =>
  new NextResponse(null, {
    status: 404,
    headers: {
      "cache-control":
        cacheControl ||
        "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400",
      ...(isNoStore(cacheControl) ? NGINX_NO_CACHE : {}),
    },
  });
const FULL_IMAGE_LOOKUP_OPTIONS = {
  timeoutMs: 1700,
  retries: 1,
  retryDelayMs: 120,
  cacheTtlMs: 1000 * 60 * 60,
  missCacheTtlMs: 1000 * 30,
  allowUrlDownload: true,
  skipMissCache: true,
};
// Catalog thumbnails chain up to 3 attempts client-side (ProductCardImage.tsx:
// primarySrc -> recoverySrc[retry=1] -> finalRetrySrc[retry=2], one fully
// sequential — each waits for the previous to finish/fail first). At the old
// 2800/2800/3000ms budgets, a product with genuinely no photo (common —
// plenty of SKUs in this catalog have no image on file) paid up to ~8.6s
// total before the card gave up and showed a placeholder; production logs
// showed individual 404s taking 2.8-3.7s. A thumbnail is not worth that wait
// the way the full product-page photo (FULL_IMAGE_LOOKUP_OPTIONS, untouched)
// is — halved here so a real-but-slow 1C answer still gets a fair shot
// across the retry chain, while a genuine miss resolves far faster.
const CATALOG_IMAGE_LOOKUP_OPTIONS = {
  timeoutMs: 1400,
  retries: 0,
  retryDelayMs: 60,
  cacheTtlMs: 1000 * 60 * 60 * 2,
  missCacheTtlMs: 1000 * 30,
  allowUrlDownload: false,
};
const CATALOG_IMAGE_RETRY_LOOKUP_OPTIONS = {
  timeoutMs: 1400,
  retries: 0,
  retryDelayMs: 70,
  cacheTtlMs: 1000 * 60 * 20,
  missCacheTtlMs: 1000 * 45,
  allowUrlDownload: true,
  skipMissCache: true,
};
// The last attempt (and the card's delayed late-recovery requests, which
// clamp to retry=2) only happens after two failures for an item the catalog
// says has a photo — by then a 1C timeout is far likelier "1C is busy" than
// "no photo" (a genuine miss is answered quickly and authoritatively), so
// give a slow answer real room instead of failing the card a third time.
const CATALOG_IMAGE_FINAL_LOOKUP_OPTIONS = {
  timeoutMs: 4000,
  retries: 0,
  retryDelayMs: 80,
  cacheTtlMs: 1000 * 60 * 20,
  missCacheTtlMs: 1000 * 18,
  allowUrlDownload: true,
  skipMissCache: true,
};
const STRICT_IMAGE_LOOKUP_OPTIONS = {
  timeoutMs: 600,
  retries: 0,
  retryDelayMs: 60,
  cacheTtlMs: 1000 * 60 * 20,
  missCacheTtlMs: 1000 * 60 * 5,
  allowUrlDownload: true,
};
// exactOnly: when 1C's search ignores the key it answers with the first
// catalog page, and a non-exact lookup took that page's first product — the
// Adriauto AD030213 handbrake cable — so its photo was cached for unrelated
// products (a brake drum showed the cable for a day).
const IMAGE_ARTICLE_FALLBACK_LOOKUP_OPTIONS = {
  exactOnly: true,
  lookupLimit: 16,
  fallbackPages: 1,
  pageSize: 24,
  timeoutMs: 900,
  retries: 0,
  retryDelayMs: 80,
  cacheTtlMs: 1000 * 60 * 10,
};
const OPTIMIZED_IMAGE_CACHE_TTL_MS = 1000 * 60 * 60 * 4;
const ROUTE_IMAGE_HIT_CACHE_TTL_MS = 1000 * 60 * 60 * 4;
const ROUTE_IMAGE_HIT_CACHE_TTL_MS_FULL = 1000 * 60 * 60 * 2;
// A slow 1C response is not an authoritative "no image" result. Full product
// images are SEO assets, so don't poison later browser/Googlebot requests with
// a cached miss and give the recovery lookup enough time to complete.
const FULL_ROUTE_MISS_CACHE_TTL_MS = 0;
// Only 1C's own "this product has no photo" answer is cached for the full
// image; a photo upload clears it (clearRouteImageCacheForProduct).
const FULL_ROUTE_AUTHORITATIVE_MISS_CACHE_TTL_MS = 1000 * 60 * 3;
const FULL_ROUTE_LOOKUP_BUDGET_MS = 3800;
const DISK_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const DISK_CACHE_DIR = path.join(/* turbopackIgnore: true */ process.cwd(), ".cache", "product-images");
let diskCacheDirReady: Promise<void> | null = null;
const ensureDiskCacheDir = () => {
  if (!diskCacheDirReady) {
    diskCacheDirReady = mkdir(/* turbopackIgnore: true */ DISK_CACHE_DIR, { recursive: true })
      .then(() => undefined)
      .catch(error => { diskCacheDirReady = null; throw error; });
  }
  return diskCacheDirReady;
};
// Keep thumbnails small and full images at their natural resolution, capped
// at 1400px. Version transformed caches whenever the resize policy changes.
const IMAGE_OPTIMIZATION_VERSION = "v5-natural-resolution";
const FULL_IMAGE_MAX_WIDTH = 1400;
const FULL_IMAGE_MAX_HEIGHT = 1400;
const FULL_IMAGE_QUALITY = 82;
const CATALOG_ROUTE_MISS_CACHE_TTL_MS = 1000 * 120;
const CATALOG_ROUTE_RETRY_MISS_CACHE_TTL_MS = 1000 * 180;
let fallbackImageHashPromise: Promise<string | null> | null = null;
const optimizedImageCache = new Map<
  string,
  { expiresAt: number; value: { buffer: Buffer; contentType: string } }
>();
const optimizedImageInFlight = new Map<
  string,
  Promise<{ buffer: Buffer; contentType: string }>
>();
const buildBufferHash = (buffer: Buffer) =>
  createHash("sha1").update(buffer).digest("hex");

const getFallbackImageHash = async () => {
  if (fallbackImageHashPromise) return fallbackImageHashPromise;

  fallbackImageHashPromise = readFile(
    path.join(process.cwd(), "public", PRODUCT_IMAGE_FALLBACK_PATH.replace(/^\//, ""))
  )
    .then((buffer) => buildBufferHash(buffer))
    .catch(() => null);

  return fallbackImageHashPromise;
};

// These buffers also back the route cache. A four-hour TTL alone can keep
// the entire catalog in memory on a busy server. Evict least-recently used
// images on insertion, with no full-map sweep on thumbnail hits.
const MAX_OPTIMIZED_BYTES = 32 * 1024 * 1024;
const MAX_OPTIMIZED_ENTRIES = 512;
let optimizedBytes = 0;

const forgetOptimizedImage = (key: string) => {
  const entry = optimizedImageCache.get(key);
  if (!entry) return;
  optimizedBytes -= entry.value.buffer.byteLength;
  optimizedImageCache.delete(key);
};

const rememberOptimizedImage = (key: string, value: OptimizedImage) => {
  const size = value.buffer.byteLength;
  if (size > MAX_OPTIMIZED_BYTES) return value;
  forgetOptimizedImage(key);
  while (optimizedBytes + size > MAX_OPTIMIZED_BYTES || optimizedImageCache.size >= MAX_OPTIMIZED_ENTRIES) {
    const oldest = optimizedImageCache.keys().next().value;
    if (oldest === undefined) break;
    forgetOptimizedImage(oldest);
  }
  optimizedImageCache.set(key, { expiresAt: Date.now() + OPTIMIZED_IMAGE_CACHE_TTL_MS, value });
  optimizedBytes += size;
  return value;
};

const getDiskCachePath = (key: string, ext: string) => {
  const hash = createHash("sha1").update(key).digest("hex");
  return path.join(/* turbopackIgnore: true */ DISK_CACHE_DIR, `${hash}.${ext}`);
};

const readDiskCache = async (
  cacheKey: string,
  format: "webp" | "avif"
): Promise<{ buffer: Buffer; contentType: string } | null> => {
  try {
    const filePath = getDiskCachePath(cacheKey, format);
    const metaRaw = await readFile(/* turbopackIgnore: true */ `${filePath}.meta`, "utf8");
    const meta = JSON.parse(metaRaw) as { expiresAt: number; contentType: string };
    if (!Number.isFinite(meta.expiresAt) || meta.expiresAt <= Date.now() ||
        typeof meta.contentType !== "string" || !meta.contentType.startsWith("image/")) return null;
    const buffer = await readFile(/* turbopackIgnore: true */ filePath);
    return buffer.length ? { buffer, contentType: meta.contentType } : null;
  } catch {
    return null;
  }
};

const writeDiskCache = async (
  cacheKey: string,
  format: "webp" | "avif",
  value: { buffer: Buffer; contentType: string }
): Promise<void> => {
  try {
    await ensureDiskCacheDir();
    const filePath = getDiskCachePath(cacheKey, format);
    const metaPath = `${filePath}.meta`;
    await Promise.all([
      writeFile(filePath, value.buffer),
      writeFile(
        metaPath,
        JSON.stringify({ expiresAt: Date.now() + DISK_CACHE_TTL_MS, contentType: value.contentType })
      ),
    ]);
  } catch {
    // Disk write failure is non-fatal
  }
};

const detectContentType = (buffer: Buffer) => {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return "image/png";
  }

  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "image/webp";
  }

  if (buffer.length >= 4 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return "image/gif";
  }

  return "application/octet-stream";
};

const optimizeImageBuffer = async (
  imageBuffer: Buffer,
  options: {
    hash: string;
    variant: "catalog" | "full";
    originalContentType: string;
    acceptsAvif?: boolean;
  }
) => {
  const targetFormat = options.acceptsAvif ? "avif" : "webp";
  const cacheKey = `${IMAGE_OPTIMIZATION_VERSION}:${options.variant}:${targetFormat}:${options.hash}`;
  const cached = optimizedImageCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    optimizedImageCache.delete(cacheKey);
    optimizedImageCache.set(cacheKey, cached);
    return cached.value;
  }
  if (cached) forgetOptimizedImage(cacheKey);

  const inFlight = optimizedImageInFlight.get(cacheKey);
  if (inFlight) return inFlight;

  const promise = (async () => {
    // Share disk reads as well as resizing when requests arrive together.
    const diskCached = await readDiskCache(cacheKey, targetFormat);
    if (diskCached) return diskCached;
    const original = {
      buffer: imageBuffer,
      contentType: options.originalContentType,
    };

    if (
      options.originalContentType === "image/gif" ||
      options.originalContentType === "image/svg+xml"
    ) {
      return original;
    }

    if (options.variant === "catalog") {
      const optimized = await optimizeCatalogImage(imageBuffer, options.originalContentType);
      void writeDiskCache(cacheKey, "webp", optimized);
      return optimized;
    }

    try {
      const resizeOptions = {
        width: FULL_IMAGE_MAX_WIDTH, height: FULL_IMAGE_MAX_HEIGHT, quality: FULL_IMAGE_QUALITY,
      };

      const sharpInstance = sharp(imageBuffer, {
        failOn: "none",
        animated: false,
      })
        .rotate()
        .resize({
          width: resizeOptions.width,
          height: resizeOptions.height,
          fit: "inside",
          // Preserve genuine detail. Enlarging a small supplier image does
          // not create a high-resolution original or guarantee a Google preview.
          withoutEnlargement: true,
        });

      const transformed = await (options.acceptsAvif
        ? sharpInstance.avif({ quality: resizeOptions.quality, effort: 3 })
        : sharpInstance.webp({ quality: resizeOptions.quality, effort: 3 })
      ).toBuffer();

      const optimized =
        transformed.length > 0 && transformed.length < imageBuffer.length
          ? {
              buffer: transformed,
              contentType: options.acceptsAvif ? "image/avif" : "image/webp",
            }
          : original;

      void writeDiskCache(cacheKey, targetFormat, optimized);
      return optimized;
    } catch {
      return original;
    }
  })().then(value => rememberOptimizedImage(cacheKey, value)).finally(() => {
    optimizedImageInFlight.delete(cacheKey);
  });

  optimizedImageInFlight.set(cacheKey, promise);
  return promise;
};

const getFirstResolvedImageBase64 = async (
  lookupKeys: string[],
  lookupOptions: Parameters<typeof fetchProductImageBase64>[1]
) => {
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((value) => value.trim()).filter(Boolean))
  );
  if (normalizedKeys.length === 0) return null;

  for (const key of normalizedKeys) {
    const value = await fetchProductImageBase64(key, lookupOptions).catch(
      () => null
    );
    if (typeof value === "string" && value) {
      return value;
    }
  }

  return null;
};

const getFirstResolvedImageBase64Batch = async (
  lookupKeys: string[],
  lookupOptions: Parameters<typeof fetchProductImageBase64BatchDetailed>[1]
) => {
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((value) => value.trim()).filter(Boolean))
  );
  if (normalizedKeys.length === 0) {
    return { imageBase64: null, handled: false };
  }

  const outcome = await fetchProductImageBase64BatchDetailed(normalizedKeys, {
    ...lookupOptions,
    batchOnly: true,
    maxKeys: normalizedKeys.length,
  }).catch(() => ({
    resolved: {} as Record<string, string>,
    handledKeys: new Set<string>(),
    endpointAvailable: false,
  }));

  for (const key of normalizedKeys) {
    const value = outcome.resolved[key.toLowerCase()];
    if (typeof value === "string" && value) {
      return { imageBase64: value, handled: true };
    }
  }

  return {
    imageBase64: null,
    handled: normalizedKeys.every((key) =>
      outcome.handledKeys.has(key.toLowerCase())
    ),
  };
};

const getFirstResolvedCatalogProduct = async (
  lookupKeys: string[],
  lookupOptions: Parameters<typeof findCatalogProductByCode>[1]
) => {
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((value) => value.trim()).filter(Boolean))
  );
  if (normalizedKeys.length === 0) return null;

  for (const key of normalizedKeys) {
    const value = await findCatalogProductByCode(key, lookupOptions).catch(
      () => null
    );
    if (value) {
      return value;
    }
  }

  return null;
};

const getCatalogLookupOptions = (retryAttempt: number) => {
  if (retryAttempt > 1) {
    return CATALOG_IMAGE_FINAL_LOOKUP_OPTIONS;
  }

  if (retryAttempt > 0) {
    return CATALOG_IMAGE_RETRY_LOOKUP_OPTIONS;
  }

  return CATALOG_IMAGE_LOOKUP_OPTIONS;
};

const withTimeoutFallback = async <T,>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T
) => {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fallback;
  }

  return await Promise.race([
    promise,
    new Promise<T>((resolve) => {
      const timer = setTimeout(() => {
        clearTimeout(timer);
        resolve(fallback);
      }, timeoutMs);
    }),
  ]);
};

// Some catalog photos only resolve through the product page's path (by article,
// or as a 1C download link) and take 2-4s — more than any thumbnail budget. A
// timed-out lookup is abandoned, so each of the card's retries started from
// scratch, failed the same way, and the card settled on a placeholder although
// the product has a photo. After an inconclusive catalog lookup, fetch the
// photo once in the background with a generous budget and cache the thumbnail;
// the card's retries (and every later visitor) pick it up from the cache.
const CATALOG_BACKGROUND_FETCH_BUDGET_MS = 9000;
const CATALOG_BACKGROUND_FETCH_CONCURRENCY = 3;
const CATALOG_BACKGROUND_FETCH_MAX_PENDING = 48;
const CATALOG_BACKGROUND_WAIT_MS = 6500;
const CATALOG_BACKGROUND_MISS_TTL_MS = 1000 * 60 * 30;
type OptimizedImage = { buffer: Buffer; contentType: string };
const catalogBackgroundFetches = new Map<string, Promise<OptimizedImage | null>>();
const catalogBackgroundMisses = new Map<string, { until: number; revision: string }>();
const catalogBackgroundQueue: Array<() => void> = [];
let catalogBackgroundActive = 0;

const buildCatalogProductKey = (code: string, article: string) =>
  `${code.toLowerCase()}::${article.toLowerCase()}`;
// Catalog thumbnails are always WebP and share one cache entry across retries.
const buildCatalogBaseHitKey = (code: string, article: string) =>
  ["normal", CATALOG_IMAGE_VARIANT, "redirect", 0, code.toLowerCase(), article.toLowerCase(), "webp"].join("::");

const acquireCatalogBackgroundSlot = () =>
  new Promise<void>((resolve) => {
    if (catalogBackgroundActive < CATALOG_BACKGROUND_FETCH_CONCURRENCY) {
      catalogBackgroundActive += 1;
      resolve();
      return;
    }
    catalogBackgroundQueue.push(() => {
      catalogBackgroundActive += 1;
      resolve();
    });
  });
const releaseCatalogBackgroundSlot = () => {
  catalogBackgroundActive -= 1;
  catalogBackgroundQueue.shift()?.();
};

const resolveImageBase64LikeProductPage = async (code: string, article: string) => {
  const lookupKeys = Array.from(new Set([code, article].map((value) => value.trim()).filter(Boolean)));
  const direct = await getFirstResolvedImageBase64(lookupKeys, FULL_IMAGE_LOOKUP_OPTIONS).catch(() => null);
  if (direct) return direct;
  const product = await getFirstResolvedCatalogProduct(lookupKeys, IMAGE_ARTICLE_FALLBACK_LOOKUP_OPTIONS).catch(() => null);
  const recoveryKeys = [(product?.article || "").trim(), (product?.code || "").trim()].filter(
    (value) => value && !lookupKeys.some((key) => key.toLowerCase() === value.toLowerCase())
  );
  if (recoveryKeys.length === 0) return null;
  return getFirstResolvedImageBase64(recoveryKeys, FULL_IMAGE_LOOKUP_OPTIONS).catch(() => null);
};

const getCatalogBackgroundFetch = (code: string, article: string) =>
  catalogBackgroundFetches.get(buildCatalogProductKey(code, article)) ?? null;

const startCatalogBackgroundFetch = (code: string, article: string) => {
  const productKey = buildCatalogProductKey(code, article);
  const existing = catalogBackgroundFetches.get(productKey);
  if (existing) return existing;
  const revision = getProductRouteImageCacheRevision(code, article);
  const knownMiss = catalogBackgroundMisses.get(productKey);
  if (knownMiss && knownMiss.until > Date.now() && knownMiss.revision === revision) return null;
  if (catalogBackgroundFetches.size >= CATALOG_BACKGROUND_FETCH_MAX_PENDING) return null;

  const promise = (async (): Promise<OptimizedImage | null> => {
    await acquireCatalogBackgroundSlot();
    try {
      const imageBase64 = await withTimeoutFallback(
        resolveImageBase64LikeProductPage(code, article),
        CATALOG_BACKGROUND_FETCH_BUDGET_MS,
        null
      );
      const imageBuffer = imageBase64 ? Buffer.from(imageBase64, "base64") : null;
      const imageHash = imageBuffer?.length ? buildBufferHash(imageBuffer) : null;
      const fallbackHash = await getFallbackImageHash();
      if (!imageBuffer || !imageHash || imageHash === fallbackHash) {
        catalogBackgroundMisses.set(productKey, { until: Date.now() + CATALOG_BACKGROUND_MISS_TTL_MS, revision });
        return null;
      }
      const optimized = await optimizeImageBuffer(imageBuffer, {
        hash: imageHash,
        variant: "catalog",
        originalContentType: detectContentType(imageBuffer),
        acceptsAvif: false,
      });
      // An admin upload during the fetch makes this photo stale: serve it to the
      // waiting card, but don't cache it.
      if (
        revision === getProductRouteImageCacheRevision(code, article) &&
        !isRouteImageCacheInvalidating(code, article)
      ) {
        const baseHitKey = buildCatalogBaseHitKey(code, article);
        routeImageHitCache.set(baseHitKey, { expiresAt: Date.now() + ROUTE_IMAGE_HIT_CACHE_TTL_MS, value: optimized });
        void writePersistentRouteImage(baseHitKey, optimized);
      }
      return optimized;
    } catch {
      return null;
    } finally {
      releaseCatalogBackgroundSlot();
    }
  })();
  catalogBackgroundFetches.set(productKey, promise);
  void promise.finally(() => {
    if (catalogBackgroundFetches.get(productKey) === promise) catalogBackgroundFetches.delete(productKey);
  });
  return promise;
};

// Lookups check expiration themselves. Amortize cleanup across a page of photos.
let nextMissSweep = 0;
const pruneCatalogBackgroundMisses = () => {
  const now = Date.now();
  if (now < nextMissSweep) return;
  nextMissSweep = now + 30_000;
  for (const [key, entry] of catalogBackgroundMisses) {
    if (entry.until <= now) catalogBackgroundMisses.delete(key);
  }
};

// Browsers keep a photo briefly and revalidate by ETag (a 304 from nginx's
// cache, not a new download); nginx holds it for days because a photo upload
// purges its entries (purgeNginxProductImageCache).
const PRODUCT_IMAGE_CACHE_CONTROL =
  "public, max-age=600, s-maxage=2592000, stale-while-revalidate=604800";

const respondWithImage = (
  value: { buffer: Buffer; contentType: string },
  options: { cacheBust: boolean },
  request: Request
) => {
  const etag = `"${createHash("sha1").update(value.buffer).digest("base64url")}"`;
  const headers = {
    "content-type": value.contentType,
    "cache-control": options.cacheBust ? "no-store" : PRODUCT_IMAGE_CACHE_CONTROL,
    etag,
    "x-robots-tag": "all",
    "vary": "Accept",
  };
  const ifNoneMatch = request.headers.get("if-none-match") || "";
  if (!options.cacheBust && ifNoneMatch.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) {
    return new NextResponse(null, { status: 304, headers });
  }
  return new NextResponse(new Uint8Array(value.buffer), { status: 200, headers });
};

export async function GET(request: Request, context: ProductImageRouteContext) {
  const requestUrl = new URL(request.url);
  const strictMode = requestUrl.searchParams.get("strict") === "1";
  const catalogMode = requestUrl.searchParams.get("catalog") === "1";
  const noRedirectFallback = requestUrl.searchParams.get("fallback") === "404";
  // `v` versions the URL after an admin photo upload so browsers can't reuse
  // the previous photo. Server caches are already invalidated by the upload
  // itself (clearRouteImageCacheForProduct), so a versioned request still uses
  // them — bypassing them sent every later view of an edited product back to
  // 1C and marked the response no-store. Only cached *misses* are skipped.
  const hasCacheBust = Boolean((requestUrl.searchParams.get("v") || "").trim());
  const retryAttempt = Math.min(
    2,
    Math.max(0, Number(requestUrl.searchParams.get("retry") || "0") || 0)
  );
  const catalogMissCacheControl =
    "public, max-age=300, s-maxage=300, stale-while-revalidate=7200";
  const articleHint = safeDecode(requestUrl.searchParams.get("article") || "").trim();
  // Google-facing URLs (`fallback=404`: JSON-LD, og:image, image sitemap,
  // Merchant feed) always answer WebP: Merchant Center rejects AVIF, and one
  // public image URL should not change format depending on who fetches it.
  const acceptsAvif =
    !catalogMode &&
    !noRedirectFallback &&
    (request.headers.get("accept") || "").includes("image/avif");
  const lookupOptions = strictMode
    ? STRICT_IMAGE_LOOKUP_OPTIONS
    : catalogMode
      ? getCatalogLookupOptions(retryAttempt)
      : FULL_IMAGE_LOOKUP_OPTIONS;

  const resolvedParams = await context.params;
  const rawCode = resolvedParams?.code || "";
  const normalizedCode = safeDecode(rawCode).trim();
  pruneRouteMissCache();
  pruneRouteImageHitCache();
  pruneCatalogBackgroundMisses();

  if (!normalizedCode) {
    if (strictMode || catalogMode || noRedirectFallback) {
      return fallbackNotFound(catalogMissCacheControl);
    }
    return fallbackRedirect(request);
  }

  const lookupKeys: string[] = [];
  const addLookupKey = (value: string) => {
    const trimmed = (value || "").trim();
    if (!trimmed) return;
    if (lookupKeys.some((item) => item.toLowerCase() === trimmed.toLowerCase())) return;
    lookupKeys.push(trimmed);
  };

  addLookupKey(normalizedCode);
  if (!catalogMode) {
    addLookupKey(articleHint);
  }

  // Miss status is format-independent: if the image doesn't exist, it's gone regardless of format.
  const routeMissCacheKey = [
    strictMode ? "strict" : "normal",
    catalogMode ? CATALOG_IMAGE_VARIANT : "full",
    noRedirectFallback ? "404" : "redirect",
    retryAttempt,
    normalizedCode.toLowerCase(),
    articleHint.toLowerCase(),
  ].join("::");
  // Hit cache must be keyed by format since AVIF and WebP are different cached responses.
  const routeHitCacheKey = [
    strictMode ? "strict" : "normal",
    catalogMode ? CATALOG_IMAGE_VARIANT : "full",
    noRedirectFallback ? "404" : "redirect",
    retryAttempt,
    normalizedCode.toLowerCase(),
    articleHint.toLowerCase(),
    acceptsAvif ? "avif" : "webp",
  ].join("::");
  // Persist optimized bytes to disk for both catalog thumbnails and full
  // product-page images — a full image is looked up from 1C just as often
  // (every popular product page) and costs more per miss (bigger lookup
  // budget, sharp resize at higher quality), so it benefits at least as much
  // from surviving process restarts and the 2h in-memory cache expiring.
  const canUsePersistentImageCache = !strictMode && retryAttempt === 0;
  const routeCacheRevisionAtStart = getProductRouteImageCacheRevision(
    normalizedCode,
    articleHint
  );
  const canWriteRouteCache = () =>
    routeCacheRevisionAtStart ===
      getProductRouteImageCacheRevision(normalizedCode, articleHint) &&
    !isRouteImageCacheInvalidating(normalizedCode, articleHint);
  const routeMissTtlMs = catalogMode
    ? retryAttempt > 0
      ? CATALOG_ROUTE_RETRY_MISS_CACHE_TTL_MS
      : CATALOG_ROUTE_MISS_CACHE_TTL_MS
    : strictMode
      ? 0
      : FULL_ROUTE_MISS_CACHE_TTL_MS;
  const respondWithCachedMiss = () =>
    strictMode || catalogMode || noRedirectFallback
      ? fallbackNotFound(catalogMissCacheControl)
      : fallbackRedirect(request);
  const routeLookupStartedAt = Date.now();
  // Set when 1C didn't answer within the budget, so a miss is "unknown", not
  // "no photo" — see the 503 response at the end.
  let lookupTimedOut = false;
  const LOOKUP_TIMED_OUT = Symbol("lookup-timed-out");
  const runLookupWithinBudget = async <T,>(promiseFactory: () => Promise<T>, fallback: T) => {
    if (catalogMode || strictMode) {
      return await promiseFactory();
    }

    const elapsedMs = Date.now() - routeLookupStartedAt;
    const remainingMs = FULL_ROUTE_LOOKUP_BUDGET_MS - elapsedMs;
    if (remainingMs <= 0) {
      lookupTimedOut = true;
      return fallback;
    }

    const result = await withTimeoutFallback<T | typeof LOOKUP_TIMED_OUT>(
      promiseFactory(),
      remainingMs,
      LOOKUP_TIMED_OUT
    );
    if (result === LOOKUP_TIMED_OUT) {
      lookupTimedOut = true;
      return fallback;
    }
    return result;
  };

  // A catalog page's server-side warm-up may already be fetching this photo
  // in its batch; wait for it (it fills routeImageHitCache) rather than
  // starting a parallel 1C lookup for the same thumbnail.
  if (catalogMode && !routeImageHitCache.get(routeHitCacheKey)) {
    await awaitInFlightCatalogImage(normalizedCode, articleHint || undefined, 3000);
  }

  const cachedHit = routeImageHitCache.get(routeHitCacheKey);
  if (cachedHit && cachedHit.expiresAt > Date.now()) {
    return respondWithImage(cachedHit.value, { cacheBust: false }, request);
  }

  if (catalogMode && !strictMode) {
    if (retryAttempt > 0) {
      const baseHit = routeImageHitCache.get(buildCatalogBaseHitKey(normalizedCode, articleHint));
      if (baseHit && baseHit.expiresAt > Date.now()) {
        return respondWithImage(baseHit.value, { cacheBust: false }, request);
      }
    }
    const backgroundFetch = getCatalogBackgroundFetch(normalizedCode, articleHint);
    if (backgroundFetch) {
      const backgroundImage = await withTimeoutFallback(backgroundFetch, CATALOG_BACKGROUND_WAIT_MS, null);
      if (backgroundImage) {
        return respondWithImage(backgroundImage, { cacheBust: false }, request);
      }
    }
  }

  const existingInFlight = routeImageInFlight.get(routeHitCacheKey);
  if (existingInFlight) {
    const optimizedImage = await existingInFlight.catch(() => null);
    if (optimizedImage) {
      return respondWithImage(optimizedImage, { cacheBust: false }, request);
    }

    if (!hasCacheBust && (routeMissCache.get(routeMissCacheKey) || 0) > Date.now()) {
      return respondWithCachedMiss();
    }
  }

  if (!hasCacheBust && (routeMissCache.get(routeMissCacheKey) || 0) > Date.now()) {
    return respondWithCachedMiss();
  }

  if (
    canUsePersistentImageCache &&
    !isRouteImageCacheInvalidating(normalizedCode, articleHint)
  ) {
    const revisionBeforeRead = getProductRouteImageCacheRevision(
      normalizedCode,
      articleHint
    );
    const persistentHit = await readPersistentRouteImage(routeHitCacheKey);
    if (
      persistentHit &&
      revisionBeforeRead ===
        getProductRouteImageCacheRevision(normalizedCode, articleHint) &&
      canWriteRouteCache()
    ) {
      routeMissCache.delete(routeMissCacheKey);
      routeImageHitCache.set(routeHitCacheKey, {
        expiresAt: Date.now() + ROUTE_IMAGE_HIT_CACHE_TTL_MS,
        value: persistentHit,
      });
      return respondWithImage(persistentHit, { cacheBust: false }, request);
    }
  }

  const writeRouteMissCache = (ttlMs = routeMissTtlMs) => {
    if (!hasCacheBust && ttlMs > 0 && canWriteRouteCache()) {
      routeMissCache.set(routeMissCacheKey, Date.now() + ttlMs);
    }
  };

  const resolveOptimizedImage = async () => {
    let imageBase64: string | null = null;
    let catalogLookupHandled = false;

    if (catalogMode) {
      const outcome = await runLookupWithinBudget(
        () =>
          getFirstResolvedImageBase64Batch(lookupKeys, lookupOptions).catch(
            () => ({ imageBase64: null, handled: false })
          ),
        { imageBase64: null, handled: false }
      );
      imageBase64 = outcome.imageBase64;
      catalogLookupHandled = outcome.handled;
    } else {
      imageBase64 = await runLookupWithinBudget(
        () =>
          getFirstResolvedImageBase64(lookupKeys, lookupOptions).catch(
            () => null
          ),
        null
      );
    }

    // Для strict-запиту не робимо глибоких fallback: віддаємо 404,
    // щоб клієнт швидко переключився на власну заглушку без логотипа.
    if (!imageBase64 && strictMode) {
      if (!catalogMode || catalogLookupHandled) writeRouteMissCache();
      return null;
    }

    // 1C confirmed the product has no photo: nothing for the fallback to find.
    if (
      !imageBase64 &&
      !catalogMode &&
      !strictMode &&
      !lookupTimedOut &&
      lookupKeys.some((key) => wasImageAuthoritativelyMissing(key))
    ) {
      writeRouteMissCache(FULL_ROUTE_AUTHORITATIVE_MISS_CACHE_TTL_MS);
      return null;
    }

    // Для повноформатної сторінки товару робимо надійний fallback по знайденому товару,
    // якщо первинний ключ не спрацював.
    if (!imageBase64 && !catalogMode && !strictMode) {
      try {
        const product = await runLookupWithinBudget(
          () =>
            getFirstResolvedCatalogProduct(
              lookupKeys,
              IMAGE_ARTICLE_FALLBACK_LOOKUP_OPTIONS
            ).catch(() => null),
          null
        );

        const recoveryKeys = Array.from(
          new Set(
            [(product?.article || "").trim(), (product?.code || "").trim()].filter(Boolean)
          )
        ).filter(
          (value) => !lookupKeys.some((item) => item.toLowerCase() === value.toLowerCase())
        );

        if (recoveryKeys.length > 0) {
          imageBase64 = await runLookupWithinBudget(
            () =>
              getFirstResolvedImageBase64(
                recoveryKeys,
                FULL_IMAGE_LOOKUP_OPTIONS
              ).catch(() => null),
            null
          );
        }
      } catch {
        imageBase64 = null;
      }
    }

    if (!imageBase64) {
      if (!catalogMode || catalogLookupHandled) writeRouteMissCache();
      return null;
    }

    try {
      const imageBuffer = Buffer.from(imageBase64, "base64");
      if (!imageBuffer.length) {
        writeRouteMissCache();
        return null;
      }

      const fallbackHash = await getFallbackImageHash();
      const imageHash = buildBufferHash(imageBuffer);
      if (fallbackHash && imageHash === fallbackHash) {
        writeRouteMissCache();
        return null;
      }

      routeMissCache.delete(routeMissCacheKey);

      const originalContentType = detectContentType(imageBuffer);
      const optimizedImage = await optimizeImageBuffer(imageBuffer, {
        hash: imageHash,
        variant: catalogMode ? "catalog" : "full",
        originalContentType,
        acceptsAvif,
      });

      if (canWriteRouteCache()) {
        routeImageHitCache.set(routeHitCacheKey, {
          expiresAt:
            Date.now() +
            (catalogMode || strictMode
              ? ROUTE_IMAGE_HIT_CACHE_TTL_MS
              : ROUTE_IMAGE_HIT_CACHE_TTL_MS_FULL),
          value: optimizedImage,
        });
        if (canUsePersistentImageCache) {
          void writePersistentRouteImage(routeHitCacheKey, optimizedImage).then(
            async () => {
              if (!canWriteRouteCache()) {
                await removePersistentRouteImage(routeHitCacheKey);
              }
            }
          );
        }
      }

      return optimizedImage;
    } catch {
      writeRouteMissCache();
      return null;
    }
  };

  const imagePromise = resolveOptimizedImage();
  routeImageInFlight.set(routeHitCacheKey, imagePromise);

  const optimizedImage = await imagePromise.finally(() => {
    if (routeImageInFlight.get(routeHitCacheKey) === imagePromise) {
      routeImageInFlight.delete(routeHitCacheKey);
    }
  });

  if (optimizedImage) {
    return respondWithImage(optimizedImage, { cacheBust: false }, request);
  }

  // Google-facing URLs: a 1C timeout is a temporary failure, not a missing
  // photo. 404 tells Google the image is gone (it drops it from the index and
  // from Product results); 503 + Retry-After tells it to come back later.
  const hasAuthoritativeMiss = (routeMissCache.get(routeMissCacheKey) || 0) > Date.now();
  if (noRedirectFallback && !hasAuthoritativeMiss && !strictMode && !catalogMode) {
    return new NextResponse(null, {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "120" },
    });
  }

  if (catalogMode && !strictMode) {
    // The card asks again shortly (retry=1/2 and late recovery); the
    // background fetch has the photo cached by then, or is awaited above.
    void startCatalogBackgroundFetch(normalizedCode, articleHint);
  }

  if (strictMode || catalogMode || noRedirectFallback) {
    return fallbackNotFound(
      hasAuthoritativeMiss ? catalogMissCacheControl : "no-store"
    );
  }

  // A full-size lookup that timed out falls back to the placeholder only for
  // this request; a confirmed miss keeps the usual one-hour redirect.
  return fallbackRedirect(request, hasAuthoritativeMiss ? undefined : "no-store");
}
