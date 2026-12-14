import "server-only";

import { oneCRequest } from "app/api/_lib/oneC";
import {
  PRODUCT_IMAGE_BATCH_MAX_ITEMS,
  PRODUCT_IMAGE_FALLBACK_PATH,
} from "app/lib/product-image-constants";

export { PRODUCT_IMAGE_FALLBACK_PATH };

type ProductImageLookupOptions = {
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
  missCacheTtlMs?: number;
  allowUrlDownload?: boolean;
  skipMissCache?: boolean;
};

type ProductImageBatchResponseMatch = {
  resolved: Record<string, string>;
  handledKeys: Set<string>;
};

const IMAGE_BASE64_FIELDS = [
  "image_base64",
  "imageBase64",
  "ImageBase64",
  "base64",
  "Base64",
  "image",
  "Image",
  "data",
  "Data",
  "content",
  "Content",
];

const IMAGE_URL_FIELDS = [
  "image_url",
  "imageUrl",
  "ImageUrl",
  "url",
  "Url",
  "URL",
  "href",
  "link",
  "file",
  "fileUrl",
  "file_url",
  "path",
  "imagePath",
  "image_path",
];

const CONFIGURED_IMAGE_BATCH_ENDPOINT = (
  process.env.ONEC_IMAGE_BATCH_ENDPOINT || ""
).trim();
const PREFERRED_IMAGE_BATCH_ENDPOINT =
  CONFIGURED_IMAGE_BATCH_ENDPOINT || "getimages";

const IMAGE_BATCH_ENDPOINT_CANDIDATES = Array.from(
  new Set(
    [
      PREFERRED_IMAGE_BATCH_ENDPOINT,
      (process.env.ONEC_GETIMAGES_BATCH_ENDPOINT || "").trim(),
      "getimages",
      "ПолучитьФотоПакетом",
      "images",
      "getimagesbatch",
      "getimages_batch",
      "getimagebatch",
      "getphotosbatch",
      "getphotobatch",
      "getimagespack",
    ].filter(Boolean)
  )
);

const IMAGE_BATCH_RESULT_FIELDS = [
  "items",
  "results",
  "data",
  "images",
  "Images",
  "photos",
  "Photos",
];

const IMAGE_BATCH_KEY_FIELDS = ["key", "Key", "imageKey", "ImageKey"];
const IMAGE_BATCH_STATUS_FIELDS = ["status", "Status", "state", "State"];
const IMAGE_BATCH_SUCCESS_FIELDS = [
  "success",
  "Success",
  "found",
  "Found",
  "hasPhoto",
  "HasPhoto",
];
const IMAGE_BATCH_CODE_FIELDS = ["code", "Code", "\u041a\u043e\u0434"];
const IMAGE_BATCH_ARTICLE_FIELDS = [
  "article",
  "Article",
  "\u0410\u0440\u0442\u0438\u043a\u0443\u043b",
  "\u041d\u043e\u043c\u0435\u0440\u041f\u043e\u041a\u0430\u0442\u0430\u043b\u043e\u0433\u0443",
];

const DATA_URI_REGEX =
  /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/_=\r\n\s-]+)$/i;
const URL_LIKE_REGEX = /^(https?:)?\/\/|^\//i;
const FILE_NAME_LIKE_REGEX =
  /^[A-Za-z0-9._~!$&'()*+,;=:@%/-]+\.(?:png|jpe?g|webp|gif|bmp|svg)(?:\?.*)?$/i;
const imageMissCache = new Map<string, number>();
const imageBase64Cache = new Map<string, { expiresAt: number; value: string }>();
const IMAGE_BASE64_CACHE_MAX_ENTRIES = 96;
const imageInFlightCache = new Map<string, Promise<string | null>>();
// Keys 1C itself answered for: the product exists and has no ФайлКартинки.
// Lets the full image route cache that miss instead of retrying every view.
const authoritativeImageMisses = new Map<string, number>();
const AUTHORITATIVE_IMAGE_MISS_TTL_MS = 1000 * 60;
const IMAGE_URL_DOWNLOAD_TIMEOUT_MS = 1200;
const IMAGE_BATCH_ENDPOINT_RETRY_TTL_MS = 1000 * 60 * 5;
// Bounded fan-out for probing unresolved 1C batch-image endpoint candidates.
// Only used during discovery (cold process / previously-working endpoint just
// failed) — the steady-state fast path below always hits a single known
// endpoint sequentially, so this never adds extra load once resolved.
const IMAGE_BATCH_ENDPOINT_PROBE_CONCURRENCY = 3;
let resolvedImageBatchEndpoint: string | null | undefined =
  PREFERRED_IMAGE_BATCH_ENDPOINT;
// Candidates 1C answered 404 for: the HTTP service has no such URL. Without
// this, every getimages timeout walked all the others again (~12k 404s a day
// in the live 1C log, each one holding a 1C worker).
const missingImageEndpoints = new Set<string>();
const rememberMissingImageEndpoint = (endpoint: string, status: number) => {
  if (status === 404 && endpoint !== PREFERRED_IMAGE_BATCH_ENDPOINT) {
    missingImageEndpoints.add(endpoint);
  }
};
const isImageEndpointAvailable = (endpoint: string) => !missingImageEndpoints.has(endpoint);
let lastImageBatchEndpointProbeAt = 0;

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const safeTrim = (value: string) => value.replace(/[\u0000-\u001f]+/g, "").trim();

const setImageBase64Cache = (
  key: string,
  entry: { expiresAt: number; value: string }
) => {
  imageBase64Cache.delete(key);
  imageBase64Cache.set(key, entry);
  while (imageBase64Cache.size > IMAGE_BASE64_CACHE_MAX_ENTRIES) {
    const oldestKey = imageBase64Cache.keys().next().value;
    if (!oldestKey) break;
    imageBase64Cache.delete(oldestKey);
  }
};

// Lookups check expiration themselves. Amortize cleanup across a page of photos.
let nextMissSweep = 0;
const pruneImageMissCache = () => {
  const now = Date.now();
  if (now < nextMissSweep) return;
  nextMissSweep = now + 30_000;
  for (const [key, expiresAt] of imageMissCache.entries()) {
    if (expiresAt <= now) imageMissCache.delete(key);
  }
  for (const [key, entry] of imageBase64Cache.entries()) {
    if (!entry || entry.expiresAt <= now) imageBase64Cache.delete(key);
  }
  for (const [key, expiresAt] of authoritativeImageMisses.entries()) {
    if (expiresAt <= now) authoritativeImageMisses.delete(key);
  }
};

export const wasImageAuthoritativelyMissing = (lookupKey: string) =>
  (authoritativeImageMisses.get((lookupKey || "").trim().toLowerCase()) || 0) > Date.now();

const normalizeBase64 = (value: string) => {
  const cleaned = value.replace(/[\r\n\s]+/g, "").trim();
  if (!cleaned) return "";

  // Some 1C integrations return URL-safe base64 (-, _) without padding.
  const standard = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = standard.length % 4;
  if (remainder === 0) return standard;
  return `${standard}${"=".repeat(4 - remainder)}`;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
};

const isLikelyBase64 = (value: string) => {
  const normalized = normalizeBase64(value);
  if (normalized.length < 24) return false;
  if (normalized.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/=]+$/.test(normalized)) return false;
  return true;
};

const hasBinaryContent = (value: string) => {
  try {
    const decoded = Buffer.from(normalizeBase64(value), "base64");
    return decoded.length > 0;
  } catch {
    return false;
  }
};

const extractDataUriBase64 = (value: string) => {
  const match = DATA_URI_REGEX.exec(safeTrim(value));
  if (!match) return null;

  const base64 = normalizeBase64(match[2] || "");
  if (!base64) return null;
  return base64;
};

const looksLikeImageUrl = (value: string) => {
  const trimmed = safeTrim(value);
  if (!trimmed) return false;
  if (trimmed.startsWith("data:image/")) return true;
  if (URL_LIKE_REGEX.test(trimmed)) return true;
  return FILE_NAME_LIKE_REGEX.test(trimmed);
};

const walkPayload = (
  value: unknown,
  visitor: (candidate: unknown) => void,
  depth = 0
): void => {
  if (depth > 4) return;
  visitor(value);

  if (Array.isArray(value)) {
    for (const item of value) walkPayload(item, visitor, depth + 1);
    return;
  }

  const record = asRecord(value);
  if (!record) return;

  for (const nested of Object.values(record)) {
    walkPayload(nested, visitor, depth + 1);
  }
};

const readImageBase64 = (payload: unknown) => {
  let resolved: string | null = null;

  const tryResolveString = (raw: string) => {
    if (resolved) return;

    const dataUriBase64 = extractDataUriBase64(raw);
    if (dataUriBase64 && hasBinaryContent(dataUriBase64)) {
      resolved = dataUriBase64;
      return;
    }

    const trimmed = safeTrim(raw);
    if (!trimmed) return;
    if (!isLikelyBase64(trimmed)) return;
    if (!hasBinaryContent(trimmed)) return;

    resolved = normalizeBase64(trimmed);
  };

  walkPayload(payload, (candidate) => {
    if (resolved) return;

    if (typeof candidate === "string") {
      tryResolveString(candidate);
      return;
    }

    const record = asRecord(candidate);
    if (!record) return;

    for (const key of IMAGE_BASE64_FIELDS) {
      const value = record[key];
      if (typeof value !== "string") continue;
      tryResolveString(value);
      if (resolved) return;
    }
  });

  return resolved;
};

const readImageUrl = (payload: unknown) => {
  let resolved: string | null = null;

  walkPayload(payload, (candidate) => {
    if (resolved) return;

    if (typeof candidate === "string") {
      const trimmed = safeTrim(candidate);
      if (!trimmed || !looksLikeImageUrl(trimmed)) return;
      resolved = trimmed;
      return;
    }

    const record = asRecord(candidate);
    if (!record) return;

    for (const key of IMAGE_URL_FIELDS) {
      const value = record[key];
      if (typeof value !== "string") continue;
      const trimmed = safeTrim(value);
      if (!trimmed || !looksLikeImageUrl(trimmed)) continue;
      resolved = trimmed;
      return;
    }
  });

  return resolved;
};

const resolveOneCImageUrl = (rawUrl: string) => {
  const trimmed = safeTrim(rawUrl);
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^\/\//.test(trimmed)) return `https:${trimmed}`;

  const baseUrlRaw = (process.env.ONEC_BASE_URL || "").trim();
  if (!baseUrlRaw) return null;

  try {
    const base = new URL(baseUrlRaw);
    const origin = `${base.protocol}//${base.host}`;
    return new URL(trimmed, origin).toString();
  } catch {
    return null;
  }
};

const fetchImageUrlAsBase64 = async (rawUrl: string) => {
  const resolvedUrl = resolveOneCImageUrl(rawUrl);
  if (!resolvedUrl) return null;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), IMAGE_URL_DOWNLOAD_TIMEOUT_MS);
    const headers: Record<string, string> = {};
    const authHeader = (process.env.ONEC_AUTH_HEADER || "").trim();
    if (authHeader) headers.Authorization = authHeader;
    // Dev proxy key (see getOneCAccessHeaders in app/api/_lib/oneC.js).
    const accessKey = (process.env.ONEC_ACCESS_KEY || "").trim();
    if (accessKey) headers["X-Partson-Onec-Key"] = accessKey;

    const response = await fetch(resolvedUrl, {
      headers,
      cache: "no-store",
      signal: controller.signal,
    }).finally(() => {
      clearTimeout(timeoutId);
    });

    if (!response.ok) return null;

    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) return null;

    return bytes.toString("base64");
  } catch {
    return null;
  }
};

const readFirstStringField = (
  record: Record<string, unknown>,
  fields: string[]
) => {
  for (const field of fields) {
    const value = record[field];
    if (typeof value !== "string") continue;

    const trimmed = safeTrim(value);
    if (trimmed) return trimmed;
  }

  return "";
};

const readFirstBooleanField = (
  record: Record<string, unknown>,
  fields: string[]
) => {
  for (const field of fields) {
    const value = record[field];
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value !== "string") continue;

    const normalized = safeTrim(value).toLowerCase();
    if (!normalized) continue;
    if (["true", "1", "yes", "y"].includes(normalized)) return true;
    if (["false", "0", "no", "n"].includes(normalized)) return false;
  }

  return null;
};

const normalizeBatchStatus = (value: string) =>
  safeTrim(value)
    .toLowerCase()
    .replace(/[-\s]+/g, "_");

const isReadyBatchStatus = (value: string) =>
  ["ready", "success", "found", "ok"].includes(normalizeBatchStatus(value));

const isMissingBatchStatus = (value: string) =>
  ["missing", "not_found", "miss", "empty"].includes(normalizeBatchStatus(value));

const hasImageBatchEnvelope = (payload: unknown) => {
  if (Array.isArray(payload)) return true;

  const record = asRecord(payload);
  if (!record) return false;

  for (const field of IMAGE_BATCH_RESULT_FIELDS) {
    if (Array.isArray(record[field])) return true;
  }

  return Boolean(
    readFirstStringField(record, IMAGE_BATCH_KEY_FIELDS) ||
      readFirstStringField(record, IMAGE_BATCH_CODE_FIELDS) ||
      readFirstStringField(record, IMAGE_BATCH_ARTICLE_FIELDS) ||
      readImageBase64(record)
  );
};

const isSuccessfulImageBatchEnvelope = (payload: unknown) => {
  if (!hasImageBatchEnvelope(payload)) return false;
  if (Array.isArray(payload)) return true;

  const record = asRecord(payload);
  if (!record) return false;
  const success = readFirstBooleanField(record, IMAGE_BATCH_SUCCESS_FIELDS);
  if (success === false) return false;

  const errorMessage = readFirstStringField(record, [
    "error",
    "Error",
    "error_message",
    "errorMessage",
    "details",
  ]);
  return !errorMessage || success === true;
};

// True for a list of several products, or one that names a different code.
const describesOtherProducts = (payload: unknown, lookupKey: string) => {
  const records = getImageBatchResultRecords(payload);
  if (records.length > 1) return true;
  const wanted = lookupKey.trim().toLowerCase();
  return records.some((record) => {
    const named = [
      readFirstStringField(record, IMAGE_BATCH_KEY_FIELDS),
      readFirstStringField(record, IMAGE_BATCH_CODE_FIELDS),
      readFirstStringField(record, IMAGE_BATCH_ARTICLE_FIELDS),
    ].map((value) => value.trim().toLowerCase()).filter(Boolean);
    return named.length > 0 && !named.includes(wanted);
  });
};

const getImageBatchResultRecords = (payload: unknown) => {
  if (Array.isArray(payload)) {
    return payload
      .map((entry) => asRecord(entry))
      .filter((entry): entry is Record<string, unknown> => Boolean(entry));
  }

  const record = asRecord(payload);
  if (!record) return [];

  for (const field of IMAGE_BATCH_RESULT_FIELDS) {
    const nested = record[field];
    if (!Array.isArray(nested)) continue;

    return nested
      .map((entry) => asRecord(entry))
      .filter((entry): entry is Record<string, unknown> => Boolean(entry));
  }

  if (
    readFirstStringField(record, IMAGE_BATCH_KEY_FIELDS) ||
    readFirstStringField(record, IMAGE_BATCH_CODE_FIELDS) ||
    readFirstStringField(record, IMAGE_BATCH_ARTICLE_FIELDS) ||
    readImageBase64(record)
  ) {
    return [record];
  }

  return [];
};

const parseImageBatchResponse = (
  payload: unknown,
  requestedKeys: Set<string>
): ProductImageBatchResponseMatch | null => {
  if (!hasImageBatchEnvelope(payload)) return null;

  const records = getImageBatchResultRecords(payload);
  const resolved: Record<string, string> = {};
  const handledKeys = new Set<string>();

  for (const record of records) {
    const explicitKey = readFirstStringField(record, IMAGE_BATCH_KEY_FIELDS).toLowerCase();
    const code = readFirstStringField(record, IMAGE_BATCH_CODE_FIELDS).toLowerCase();
    const article = readFirstStringField(record, IMAGE_BATCH_ARTICLE_FIELDS).toLowerCase();
    const matchedKey = [explicitKey, code, article].find(
      (candidate) => candidate && requestedKeys.has(candidate)
    );

    if (!matchedKey) continue;

    const imageBase64 = readImageBase64(record);
    const status = readFirstStringField(record, IMAGE_BATCH_STATUS_FIELDS);
    const success = readFirstBooleanField(record, IMAGE_BATCH_SUCCESS_FIELDS);

    if (imageBase64 && (isReadyBatchStatus(status) || success !== false || !status)) {
      resolved[matchedKey] = imageBase64;
      handledKeys.add(matchedKey);
      continue;
    }

    if (!imageBase64 && (isMissingBatchStatus(status) || success === false)) {
      handledKeys.add(matchedKey);
    }
  }

  return { resolved, handledKeys };
};

const buildImageMissCacheKey = (
  lookupKey: string,
  timeoutMs: number,
  allowUrlDownload: boolean
) => `${lookupKey.toLowerCase()}::${timeoutMs}::${allowUrlDownload ? "1" : "0"}`;

const fetchProductImageBase64BatchFromEndpoint = async (
  lookupKeys: string[],
  options?: ProductImageLookupOptions
): Promise<ProductImageBatchResponseMatch | null> => {
  if (lookupKeys.length === 0) {
    return {
      resolved: {},
      handledKeys: new Set<string>(),
    };
  }

  const timeoutMs =
    Number.isFinite(options?.timeoutMs) && (options?.timeoutMs || 0) > 0
      ? Math.floor(options?.timeoutMs as number)
      : 9000;
  const retries =
    Number.isFinite(options?.retries) && (options?.retries || 0) >= 0
      ? Math.floor(options?.retries as number)
      : 0;
  const retryDelayMs =
    Number.isFinite(options?.retryDelayMs) && (options?.retryDelayMs || 0) >= 0
      ? Math.floor(options?.retryDelayMs as number)
      : 250;
  const cacheTtlMs =
    Number.isFinite(options?.cacheTtlMs) && (options?.cacheTtlMs || 0) > 0
      ? Math.floor(options?.cacheTtlMs as number)
      : 1000 * 60 * 60;
  const missCacheTtlMs =
    Number.isFinite(options?.missCacheTtlMs) && (options?.missCacheTtlMs || 0) > 0
      ? Math.floor(options?.missCacheTtlMs as number)
      : 1000 * 60 * 20;
  const allowUrlDownload = options?.allowUrlDownload !== false;
  const skipMissCache = options?.skipMissCache === true;
  const requestedKeys = new Set(lookupKeys.map((lookupKey) => lookupKey.toLowerCase()));
  const requestItems = lookupKeys.map((lookupKey) => ({
    key: lookupKey.toLowerCase(),
    code: lookupKey,
    article: lookupKey,
  }));

  const bodiesForEndpoint = (endpoint: string): Array<Record<string, unknown>> => {
    // The production endpoint has one supported body shape. On a network
    // failure, trying three equivalent bodies would turn one timeout into
    // three sequential timeouts before the catalog can render a placeholder.
    if (endpoint.toLowerCase() === "getimages") {
      return [{ codes: lookupKeys }];
    }

    return endpoint === "ПолучитьФотоПакетом"
      ? [{ codes: lookupKeys }, { Коды: lookupKeys }]
      : [{ codes: lookupKeys }, { Коды: lookupKeys }, { items: requestItems }];
  };

  const tryEndpointBody = async (
    endpoint: string,
    body: Record<string, unknown>
  ): Promise<{ endpoint: string; parsed: ProductImageBatchResponseMatch } | null> => {
    const response = await oneCRequest(endpoint, {
      method: "POST",
      body,
      timeoutMs,
      retries,
      retryDelayMs,
      // Cache only semantically validated per-image results below. Caching the
      // raw 1C response here could retain an HTTP-200 application error (and a
      // large duplicated Base64 payload) for hours.
      cacheTtlMs: 0,
      cacheKey: JSON.stringify({ endpoint, timeoutMs, retries, retryDelayMs, body }),
    }).catch(() => null);

    if (response) rememberMissingImageEndpoint(endpoint, response.status);
    if (!response || response.status < 200 || response.status >= 300) return null;

    let payload: unknown;
    try {
      payload = JSON.parse(safeTrim(response.text || "")) as unknown;
    } catch {
      return null;
    }

    if (!isSuccessfulImageBatchEnvelope(payload)) return null;

    const parsed = parseImageBatchResponse(payload, requestedKeys);
    if (!parsed) return null;

    // This project's getimages endpoint accepts {codes:[...]} and an empty
    // successful list authoritatively means that none of those codes has a
    // photo. Treat it as handled so we do not probe dozens of endpoint/body
    // combinations for every legitimate miss.
    if (
      parsed.handledKeys.size === 0 &&
      endpoint === PREFERRED_IMAGE_BATCH_ENDPOINT &&
      Array.isArray(body.codes) &&
      hasImageBatchEnvelope(payload)
    ) {
      for (const requestedKey of requestedKeys) {
        parsed.handledKeys.add(requestedKey);
      }
    }

    // Only lock in this endpoint when it actively handled at least one requested
    // code. An empty items array ({"items":[]}) passes hasImageBatchEnvelope but
    // could come from a wrong endpoint that knows nothing about our codes — we
    // must not permanently cache it and skip the real ПолучитьФотоПакетом.
    if (parsed.handledKeys.size === 0) return null;

    return { endpoint, parsed };
  };

  const commit = (endpoint: string, parsed: ProductImageBatchResponseMatch) => {
    resolvedImageBatchEndpoint = endpoint;
    lastImageBatchEndpointProbeAt = 0;

    for (const [lookupKey, imageBase64] of Object.entries(parsed.resolved)) {
      setImageBase64Cache(lookupKey.toLowerCase(), {
        value: imageBase64,
        expiresAt: Date.now() + cacheTtlMs,
      });
    }

    if (!skipMissCache) {
      for (const handledKey of parsed.handledKeys) {
        if (parsed.resolved[handledKey]) continue;
        imageMissCache.set(
          buildImageMissCacheKey(handledKey, timeoutMs, allowUrlDownload),
          Date.now() + missCacheTtlMs
        );
      }
    }
  };

  // Fast path: an endpoint has already been confirmed working in this process.
  // Try it sequentially through its (small) set of body shapes — same cost as
  // steady-state always had, no extra fan-out to other candidates.
  const knownEndpoint =
    typeof resolvedImageBatchEndpoint === "string" && resolvedImageBatchEndpoint
      ? resolvedImageBatchEndpoint
      : null;

  if (knownEndpoint) {
    for (const body of bodiesForEndpoint(knownEndpoint)) {
      const result = await tryEndpointBody(knownEndpoint, body);
      if (result) {
        commit(result.endpoint, result.parsed);
        return result.parsed;
      }
    }
    if (knownEndpoint === PREFERRED_IMAGE_BATCH_ENDPOINT) {
      resolvedImageBatchEndpoint = knownEndpoint;
      lastImageBatchEndpointProbeAt = Date.now();
      return null;
    }
    // The previously-working endpoint stopped responding usefully — fall through
    // to full discovery below instead of giving up immediately.
  } else if (
    resolvedImageBatchEndpoint === null &&
    Date.now() - lastImageBatchEndpointProbeAt < IMAGE_BATCH_ENDPOINT_RETRY_TTL_MS
  ) {
    return null;
  }

  // Discovery path: endpoint is unknown (cold process, or the known one just
  // failed). Probing each candidate one request at a time here used to mean up
  // to ~9 endpoints x ~3 body shapes of sequential round-trips to 1C before
  // landing on the right one. Probe with bounded concurrency instead so the
  // first catalog page after a deploy isn't stuck behind a long serial chain.
  const remainingCandidates = IMAGE_BATCH_ENDPOINT_CANDIDATES.filter(
    (endpoint) => endpoint !== knownEndpoint && isImageEndpointAvailable(endpoint)
  );
  const attempts: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
  for (const endpoint of remainingCandidates) {
    for (const body of bodiesForEndpoint(endpoint)) {
      attempts.push({ endpoint, body });
    }
  }

  let winner: { endpoint: string; parsed: ProductImageBatchResponseMatch } | null = null;
  let cursor = 0;
  const workerCount = Math.min(IMAGE_BATCH_ENDPOINT_PROBE_CONCURRENCY, attempts.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (!winner && cursor < attempts.length) {
      const attempt = attempts[cursor];
      cursor += 1;
      if (!isImageEndpointAvailable(attempt.endpoint)) continue;
      const result = await tryEndpointBody(attempt.endpoint, attempt.body);
      if (result && !winner) {
        winner = result;
      }
    }
  });
  await Promise.allSettled(workers);

  if (winner) {
    const { endpoint, parsed } = winner as { endpoint: string; parsed: ProductImageBatchResponseMatch };
    commit(endpoint, parsed);
    return parsed;
  }

  if (typeof resolvedImageBatchEndpoint !== "string") {
    resolvedImageBatchEndpoint = null;
    lastImageBatchEndpointProbeAt = Date.now();
  }

  return null;
};

const IMAGE_LOOKUP_FINAL_MISS = Symbol("image-lookup-final-miss");

export const fetchProductImageBase64 = async (
  codeOrArticle: string,
  options?: ProductImageLookupOptions
) => {
  const normalized = safeDecode(codeOrArticle || "").trim();
  if (!normalized) return null;
  pruneImageMissCache();

  const timeoutMs =
    Number.isFinite(options?.timeoutMs) && (options?.timeoutMs || 0) > 0
      ? Math.floor(options?.timeoutMs as number)
      : 9000;
  const retries =
    Number.isFinite(options?.retries) && (options?.retries || 0) >= 0
      ? Math.floor(options?.retries as number)
      : 0;
  const retryDelayMs =
    Number.isFinite(options?.retryDelayMs) && (options?.retryDelayMs || 0) >= 0
      ? Math.floor(options?.retryDelayMs as number)
      : 250;
  const cacheTtlMs =
    Number.isFinite(options?.cacheTtlMs) && (options?.cacheTtlMs || 0) > 0
      ? Math.floor(options?.cacheTtlMs as number)
      : 1000 * 60 * 60;
  const missCacheTtlMs =
    Number.isFinite(options?.missCacheTtlMs) && (options?.missCacheTtlMs || 0) > 0
      ? Math.floor(options?.missCacheTtlMs as number)
      : 1000 * 60 * 20;
  const allowUrlDownload = options?.allowUrlDownload !== false;
  const skipMissCache = options?.skipMissCache === true;
  const positiveCacheKey = normalized.toLowerCase();
  const inFlightKey = [
    positiveCacheKey,
    timeoutMs,
    retries,
    retryDelayMs,
    allowUrlDownload ? 1 : 0,
    skipMissCache ? 1 : 0,
  ].join("::");
  const missCacheKey = buildImageMissCacheKey(
    normalized,
    timeoutMs,
    allowUrlDownload
  );

  const cachedPositive = imageBase64Cache.get(positiveCacheKey);
  if (cachedPositive && cachedPositive.expiresAt > Date.now() && cachedPositive.value) {
    return cachedPositive.value;
  }

  if (!skipMissCache && (imageMissCache.get(missCacheKey) || 0) > Date.now()) {
    return null;
  }

  const inFlight = imageInFlightCache.get(inFlightKey);
  if (inFlight) {
    return inFlight;
  }

  const queryBodies: Array<Record<string, unknown>> = [
    { codes: [normalized] },
    { "\u041a\u043e\u0434\u044b": [normalized] },
    { code: normalized },
    { "\u041a\u043e\u0434": normalized },
    { article: normalized },
    { "\u0410\u0440\u0442\u0438\u043a\u0443\u043b": normalized },
    { "\u041d\u043e\u043c\u0435\u0440\u041f\u043e\u041a\u0430\u0442\u0430\u043b\u043e\u0433\u0443": normalized },
  ];

  const loadFromBody = async (endpoint: string, body: Record<string, unknown>) => {
    const response = await oneCRequest(endpoint, {
      method: "POST",
      body,
      timeoutMs,
      retries,
      retryDelayMs,
      cacheTtlMs,
      cacheKey: JSON.stringify({
        endpoint,
        body,
        timeoutMs,
        retries,
        retryDelayMs,
      }),
    });
    rememberMissingImageEndpoint(endpoint, response.status);
    if (response.status < 200 || response.status >= 300) return null;

    const text = safeTrim(response.text || "");
    if (!text) return null;

    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      const dataUriBase64 = extractDataUriBase64(text);
      if (dataUriBase64 && hasBinaryContent(dataUriBase64)) return dataUriBase64;
      if (isLikelyBase64(text) && hasBinaryContent(text)) return normalizeBase64(text);
      return null;
    }

    // Batch response: {success, items:[{code, image_base64}]}
    const batchResult = parseImageBatchResponse(payload, new Set([normalized.toLowerCase()]));
    if (batchResult && Object.keys(batchResult.resolved).length > 0) {
      return Object.values(batchResult.resolved)[0];
    }
    // A batch answer to `codes` is final: 1C either named the product without
    // a photo or has no product with that code. The other body shapes only
    // made the current module fail ("Ошибка запроса фото") and cost ~3.8s
    // of sequential requests per photo-less product.
    if (batchResult && Array.isArray(body.codes)) {
      if (batchResult.handledKeys.has(normalized.toLowerCase())) {
        authoritativeImageMisses.set(
          normalized.toLowerCase(),
          Date.now() + AUTHORITATIVE_IMAGE_MISS_TTL_MS
        );
      }
      return IMAGE_LOOKUP_FINAL_MISS;
    }

    // Legacy fallback: single-image response with image_base64 at top level.
    // Only for an answer about this product: without `codes`, 1C's getimages
    // ignores the code and lists the first products that have a photo, and
    // reading the first image out of that list put the Adriauto AD030213
    // cable's photo on whatever product was being looked up (after the
    // `codes` request timed out under load, typically right after an edit
    // or a new product had cleared its cache).
    if (describesOtherProducts(payload, normalized)) return null;
    const record = asRecord(payload);
    if (record?.success === false) return null;

    const imageBase64 = readImageBase64(payload);
    if (imageBase64) return imageBase64;

    const imageUrl = readImageUrl(payload);
    if (!imageUrl || !allowUrlDownload) return null;

    const downloaded = await fetchImageUrlAsBase64(imageUrl);
    return downloaded || null;
  };

  const requestPromise = (async () => {
    // Mirror the batch lookup's endpoint fallback: try the already-discovered
    // endpoint first, but fall through to the remaining candidates instead of
    // giving up after the first (possibly wrong/404ing) one.
    const endpoints =
      typeof resolvedImageBatchEndpoint === "string" && resolvedImageBatchEndpoint
        ? [
            resolvedImageBatchEndpoint,
            ...IMAGE_BATCH_ENDPOINT_CANDIDATES.filter(
              (candidate) => candidate !== resolvedImageBatchEndpoint
            ),
          ]
        : IMAGE_BATCH_ENDPOINT_CANDIDATES;

    lookup: for (const endpoint of endpoints) {
      for (const body of queryBodies) {
        if (!isImageEndpointAvailable(endpoint)) continue lookup;
        const resolved = await loadFromBody(endpoint, body).catch(() => null);
        if (resolved === IMAGE_LOOKUP_FINAL_MISS) break lookup;
        if (typeof resolved === "string" && resolved) {
          resolvedImageBatchEndpoint = endpoint;
          setImageBase64Cache(positiveCacheKey, {
            value: resolved,
            expiresAt: Date.now() + cacheTtlMs,
          });
          return resolved;
        }
      }
    }

    if (!skipMissCache) {
      imageMissCache.set(missCacheKey, Date.now() + missCacheTtlMs);
    }
    return null;
  })().finally(() => {
    imageInFlightCache.delete(inFlightKey);
  });

  imageInFlightCache.set(inFlightKey, requestPromise);
  return requestPromise;
};

type ProductImageBatchLookupOptions = ProductImageLookupOptions & {
  batchConcurrency?: number;
  maxKeys?: number;
  batchOnly?: boolean;
};

export type ProductImageBatchLookupOutcome = {
  resolved: Record<string, string>;
  handledKeys: Set<string>;
  endpointAvailable: boolean;
};

export const fetchProductImageBase64BatchDetailed = async (
  lookupKeys: string[],
  options?: ProductImageBatchLookupOptions
): Promise<ProductImageBatchLookupOutcome> => {
  const maxKeys =
    Number.isFinite(options?.maxKeys) && (options?.maxKeys || 0) > 0
      ? Math.floor(options?.maxKeys as number)
      : PRODUCT_IMAGE_BATCH_MAX_ITEMS;
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((key) => safeDecode(key || "").trim()).filter(Boolean))
  ).slice(0, maxKeys);

  if (normalizedKeys.length === 0) {
    return {
      resolved: {},
      handledKeys: new Set<string>(),
      endpointAvailable: true,
    };
  }

  // Same positive cache the single-image lookup reads; it also holds photos
  // seeded right after an admin upload.
  const now = Date.now();
  const cachedResolved: Record<string, string> = {};
  const uncachedKeys: string[] = [];
  for (const key of normalizedKeys) {
    const cached = imageBase64Cache.get(key.toLowerCase());
    if (cached && cached.expiresAt > now && cached.value) {
      cachedResolved[key.toLowerCase()] = cached.value;
    } else {
      uncachedKeys.push(key);
    }
  }
  if (uncachedKeys.length === 0) {
    return {
      resolved: cachedResolved,
      handledKeys: new Set(Object.keys(cachedResolved)),
      endpointAvailable: true,
    };
  }

  const batchResponse = await fetchProductImageBase64BatchFromEndpoint(
    uncachedKeys,
    options
  ).catch(() => null);

  return {
    resolved: { ...cachedResolved, ...(batchResponse?.resolved ?? {}) },
    handledKeys: new Set([
      ...Object.keys(cachedResolved),
      ...(batchResponse?.handledKeys ?? new Set<string>()),
    ]),
    endpointAvailable: Boolean(batchResponse) || Object.keys(cachedResolved).length > 0,
  };
};

export const fetchProductImageBase64Batch = async (
  lookupKeys: string[],
  options?: ProductImageBatchLookupOptions
) => {
  const maxKeys =
    Number.isFinite(options?.maxKeys) && (options?.maxKeys || 0) > 0
      ? Math.floor(options?.maxKeys as number)
      : PRODUCT_IMAGE_BATCH_MAX_ITEMS;
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((key) => safeDecode(key || "").trim()).filter(Boolean))
  ).slice(0, maxKeys);

  if (normalizedKeys.length === 0) {
    return {} as Record<string, string>;
  }

  const resolved = new Map<string, string>();
  const batchOutcome = await fetchProductImageBase64BatchDetailed(
    normalizedKeys,
    options
  );

  for (const [lookupKey, imageBase64] of Object.entries(batchOutcome.resolved)) {
    if (!imageBase64) continue;
    resolved.set(lookupKey.toLowerCase(), imageBase64);
  }

  if (options?.batchOnly) {
    return Object.fromEntries(resolved);
  }

  const remainingKeys = normalizedKeys.filter(
    (lookupKey) => !batchOutcome.handledKeys.has(lookupKey.toLowerCase())
  );

  if (remainingKeys.length === 0) {
    return Object.fromEntries(resolved);
  }

  let cursor = 0;
  const workerCount = Math.min(
    Number.isFinite(options?.batchConcurrency) && (options?.batchConcurrency || 0) > 0
      ? Math.floor(options?.batchConcurrency as number)
      : 4,
    remainingKeys.length
  );
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < remainingKeys.length) {
      const currentIndex = cursor;
      cursor += 1;

      const key = remainingKeys[currentIndex];
      const imageBase64 = await fetchProductImageBase64(key, options).catch(() => null);
      if (typeof imageBase64 === "string" && imageBase64) {
        resolved.set(key.toLowerCase(), imageBase64);
      }
    }
  });

  await Promise.allSettled(workers);
  return Object.fromEntries(resolved);
};

/**
 * Evicts in-memory image caches for a given product code/article so that the
 * next lookup fetches a fresh copy from 1C (e.g. after an admin image upload).
 */
// After an admin upload the server already holds the new photo's bytes.
// Seeding them here lets the first catalog thumbnail and product-page request
// skip a 1C round trip — which right after an upload may also still return
// the previous photo while 1C finishes storing the new one.
export const seedProductImageBase64Cache = (
  lookupKeys: Array<string | null | undefined>,
  imageBase64: string,
  ttlMs = 1000 * 60 * 60
) => {
  const value = normalizeBase64(imageBase64 || "");
  if (!value || !hasBinaryContent(value)) return;
  for (const lookupKey of lookupKeys) {
    const normalized = (lookupKey || "").trim().toLowerCase();
    if (!normalized) continue;
    setImageBase64Cache(normalized, { value, expiresAt: Date.now() + ttlMs });
  }
};

export const clearProductImageCacheForProduct = (lookupKey: string) => {
  const normalized = (lookupKey || "").trim().toLowerCase();
  if (!normalized) return;

  imageBase64Cache.delete(normalized);
  authoritativeImageMisses.delete(normalized);

  // imageMissCache keys are formatted as "<lookupKey>::<timeoutMs>::<0|1>"
  for (const key of imageMissCache.keys()) {
    if (key.startsWith(`${normalized}::`)) {
      imageMissCache.delete(key);
    }
  }

  for (const key of imageInFlightCache.keys()) {
    if (key === normalized || key.startsWith(`${normalized}::`)) {
      imageInFlightCache.delete(key);
    }
  }
};

export const getProductImagePath = (code: string, articleHint?: string) => {
  const normalizedCode = (code || "").trim();
  const basePath = `/product-image/${encodeURIComponent(normalizedCode)}`;

  const normalizedArticle = (articleHint || "").trim();
  if (!normalizedArticle) return basePath;
  if (normalizedArticle.toLowerCase() === normalizedCode.toLowerCase()) return basePath;

  return `${basePath}?article=${encodeURIComponent(normalizedArticle)}`;
};
