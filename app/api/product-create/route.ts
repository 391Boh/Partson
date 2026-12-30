import { revalidatePath, revalidateTag } from "next/cache";
import { classifyOneCWriteFailure } from "app/lib/onec-write-outcome";
import { NextRequest, NextResponse } from "next/server";

import { clearAllOneCCache, oneCRequest } from "app/api/_lib/oneC";
import { checkRateLimit, setRateLimitHeaders } from "app/api/_lib/rateLimit";
import { isNonEmptyString } from "app/api/_lib/requestValidation";
import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { recordCatalogChange } from "app/lib/catalog-change-log";
import { clearCatalogPageRouteCache } from "app/lib/catalog-page-route-cache";
import { clearCatalogImageResultCacheForProduct } from "app/lib/catalog-image-result-cache";
import { clearProductImageCacheForProduct, seedProductImageBase64Cache } from "app/lib/product-image";
import { clearRouteImageCacheForProduct } from "app/lib/product-image-route-cache";
import {
  addFullCatalogSnapshotProduct,
  fetchCatalogProductsByCodes,
  invalidateFullCatalogSnapshot,
} from "app/lib/catalog-server";

export const runtime = "nodejs";

const ONEC_CREATE_ENDPOINT =
  (process.env.ONEC_PRODUCT_CREATE_ENDPOINT || "createproduct").trim();

const MAX_PAYLOAD_BYTES = 3 * 1024 * 1024;
const DATA_URI_REGEX =
  /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/\r\n=]+)$/i;

const json = (payload: unknown, status = 200) =>
  new NextResponse(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const compactArticle = (value: string) => value.toUpperCase().replace(/[^0-9A-ZА-ЯІЇЄҐ]/gu, "");

type DuplicateProduct = { code: string; name: string; article: string; producer: string };

const readItems = (text: string): Record<string, unknown>[] => {
  try {
    const parsed = JSON.parse(text.replace(/^﻿/, "")) as unknown;
    if (Array.isArray(parsed)) return parsed as Record<string, unknown>[];
    if (parsed && typeof parsed === "object") {
      const list = Object.values(parsed).find(Array.isArray);
      if (list) return list as Record<string, unknown>[];
    }
  } catch {
    /* not JSON: treat as no match */
  }
  return [];
};

// Exact (indexed) article lookups in 1C: as typed and without separators.
// A lookup failure never blocks creation — 1C stays the source of truth.
const findDuplicateProduct = async (article: string, producer: string): Promise<DuplicateProduct | null> => {
  const key = compactArticle(article);
  if (key.length < 3) return null;
  const producerKey = producer.trim().toLowerCase();
  for (const lookup of [...new Set([article, key])]) {
    const result = await oneCRequest("allgoods", {
      method: "POST",
      body: { НомерПоКаталогу: lookup, Лимит: 20, ВключатьФотоBase64: false },
      timeoutMs: 6000,
      retries: 0,
      // Fresh every time: the same lookup re-runs after a timed-out create,
      // and a cached pre-create "no match" would hide the new product.
      cacheTtlMs: 0,
    }).catch(() => null);
    if (!result || !("text" in result) || typeof result.text !== "string") continue;
    for (const item of readItems(result.text)) {
      const itemArticle = String(item["НомерПоКаталогу"] ?? "");
      const itemProducer = String(item["ПроизводительНаименование"] ?? "");
      if (compactArticle(itemArticle) !== key) continue;
      if (producerKey && itemProducer.trim().toLowerCase() !== producerKey) continue;
      return {
        code: String(item["Код"] ?? ""),
        name: String(item["Наименование"] ?? ""),
        article: itemArticle,
        producer: itemProducer,
      };
    }
  }
  return null;
};

export async function POST(request: NextRequest) {
  const rl = checkRateLimit({
    req: request,
    key: "product-create",
    limit: 10,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    const headers = new Headers({ "cache-control": "no-store" });
    setRateLimitHeaders(headers, rl);
    return new NextResponse(
      JSON.stringify({ ok: false, error: "Too many requests" }),
      { status: 429, headers }
    );
  }

  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Unauthorized" }, 401);
  const adminEmail = admin.email;

  const rawBody = await request.text().catch(() => "");
  if (rawBody.length > MAX_PAYLOAD_BYTES) {
    return json({ ok: false, error: "Payload too large (max ~3 MB)" }, 413);
  }

  let value: Record<string, unknown>;
  try {
    value = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  // Required: Наименование
  const name =
    typeof value["Наименование"] === "string" && value["Наименование"].trim()
      ? value["Наименование"].trim()
      : typeof value.name === "string" && value.name.trim()
        ? value.name.trim()
        : "";

  if (!isNonEmptyString(name, { minLength: 1, maxLength: 500 })) {
    return json({ ok: false, error: "name / Наименование is required" }, 400);
  }

  const article =
    typeof value["НомерПоКаталогу"] === "string" && value["НомерПоКаталогу"].trim()
      ? value["НомерПоКаталогу"].trim()
      : typeof value.article === "string" && value.article.trim()
        ? value.article.trim()
        : "";

  const producer =
    typeof value["ПроизводительНаименование"] === "string" && value["ПроизводительНаименование"].trim()
      ? value["ПроизводительНаименование"].trim()
      : typeof value.producer === "string" && value.producer.trim()
        ? value.producer.trim()
        : "";

  const group =
    typeof value.group === "string" ? value.group.trim()
      : typeof value["Группа"] === "string" ? value["Группа"].trim()
        : "";

  const subGroup =
    typeof value.subGroup === "string" ? value.subGroup.trim()
      : typeof value["Подгруппа"] === "string" ? value["Подгруппа"].trim()
        : "";

  const category =
    typeof value.category === "string" ? value.category.trim()
      : typeof value["Категория"] === "string" ? value["Категория"].trim()
        : "";

  const readPrice = (jsKey: string, onecKey: string): number | undefined => {
    const raw = value[jsKey] !== undefined ? value[jsKey] : value[onecKey];
    if (raw === undefined || raw === null || raw === "") return undefined;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const priceEuro = readPrice("priceEuro", "ЦінаПрод");
  const costPriceEuro = readPrice("costPriceEuro", "ЦінаЗакуп");

  // Optional image
  const imageDataUrl = typeof value.imageDataUrl === "string" ? value.imageDataUrl.trim() : "";
  const rawBase64 = typeof value.image_base64 === "string" ? value.image_base64.trim() : "";
  const match = imageDataUrl ? DATA_URI_REGEX.exec(imageDataUrl) : null;
  if (imageDataUrl && !match) {
    return json({ ok: false, error: "imageDataUrl must be a valid data URI (jpeg/png/webp/gif)" }, 400);
  }
  const mimeType = match?.[1].toLowerCase() ?? "";
  const base64Data = (match?.[2] ?? rawBase64).replace(/[\r\n\s]/g, "");
  const ext = mimeType === "image/jpeg" ? "jpg" : mimeType.split("/")[1] || "jpg";
  const fileName =
    base64Data
      ? (typeof value.file_name === "string" && value.file_name.trim()
          ? value.file_name.trim()
          : `${article || name.slice(0, 20).replace(/\s+/g, "_")}.${ext}`)
      : "";

  // The same article from the same producer is almost always a double entry:
  // stop it unless the admin confirms (allowDuplicate). Articles compare
  // without spaces, dashes, dots and case ("55.0169" = "550169").
  if (article && value.allowDuplicate !== true) {
    const duplicate = await findDuplicateProduct(article, producer);
    if (duplicate) {
      return json({
        ok: false,
        duplicate,
        error: `Товар з артикулом ${duplicate.article}${duplicate.producer ? ` (${duplicate.producer})` : ""} уже є: ${duplicate.name} [${duplicate.code}]. Щоб створити ще один, підтвердьте дублікат.`,
      }, 409);
    }
  }

  const oneCBody: Record<string, unknown> = {
    Наименование: name,
  };
  if (article) oneCBody["НомерПоКаталогу"] = article;
  if (producer) oneCBody["ПроизводительНаименование"] = producer;
  if (group) oneCBody["Группа"] = group;
  if (subGroup) oneCBody["Подгруппа"] = subGroup;
  if (category) oneCBody["Категория"] = category;
  if (priceEuro !== undefined) oneCBody["ЦінаПрод"] = priceEuro;
  if (costPriceEuro !== undefined) oneCBody["ЦінаЗакуп"] = costPriceEuro;
  if (fileName) oneCBody.file_name = fileName;
  if (base64Data) oneCBody.image_base64 = base64Data;

  const startedAt = Date.now();
  const result = await oneCRequest(ONEC_CREATE_ENDPOINT, {
    method: "POST",
    body: oneCBody,
    timeoutMs: 25_000,
    retries: 0,
    cacheTtlMs: 0,
  });
  // Admins report creation is sometimes slow; log 1C's share of it so the
  // slow step is visible in `pm2 logs` (no product data, just timing).
  console.info(
    `[admin-timing] product-create 1C ${ONEC_CREATE_ENDPOINT} ${Date.now() - startedAt}ms status=${result.status} image=${base64Data ? Math.round(base64Data.length / 1024) + "KB" : "none"}`
  );

  let failure: { error?: string; message?: string; details?: string } = {};
  if (result.status < 200 || result.status >= 300) {
    try {
      failure = JSON.parse(result.text) as typeof failure;
    } catch {
      failure = { message: result.text?.slice(0, 200) || undefined };
    }
  }
  const failureKind = classifyOneCWriteFailure(result);
  if (failureKind === "not_sent") {
    // Refused before reaching 1C: nothing was created, a retry is safe.
    return json({ ok: false, reason: "onec_busy", error: "1С зараз перевантажена, товар не створено. Спробуйте ще раз за хвилину." }, 503);
  }
  // Sent, then timed out: the product may already exist. Without a confirmed
  // duplicate a fresh article+producer match can only be this request's
  // product; otherwise the outcome is unknown and must not be resubmitted.
  let recovered: DuplicateProduct | null = null;
  if (failureKind === "unknown") {
    if (article && value.allowDuplicate !== true) recovered = await findDuplicateProduct(article, producer);
    console.info(`[admin-timing] product-create timeout, read-back ${recovered ? `found ${recovered.code}` : "found nothing"}`);
    if (!recovered) {
      return json({
        ok: false,
        reason: "write_unconfirmed",
        error: "1С не відповіла вчасно. Перевірте пошуком за артикулом, чи створено товар, перш ніж створювати ще раз.",
      }, 504);
    }
  } else if (result.status < 200 || result.status >= 300) {
    return json({ ok: false, error: "1C returned an error", details: failure.error ?? failure.message, status: result.status }, 502);
  }

  let parsed: {
    success?: boolean;
    Код?: string;
    code?: string;
    message?: string;
    error_message?: string;
    НомерПоКаталогу?: string;
    Наименование?: string;
  } = {};
  if (recovered) {
    parsed = { success: true, Код: recovered.code, НомерПоКаталогу: recovered.article, Наименование: recovered.name };
  } else {
    try {
      parsed = JSON.parse(result.text) as typeof parsed;
    } catch {
      // Non-JSON 2xx treated as success
    }
  }

  // Same 1C convention as product-update/product-upload-image: `message` is
  // only filled on success, `error_message` carries the real reason on failure.
  if (parsed.success === false) {
    return json({ ok: false, error: parsed.message || parsed.error_message || "1C повернула помилку при створенні товару" }, 422);
  }

  const newCode = parsed.Код || parsed.code || "";
  const newArticle = parsed.НомерПоКаталогу || article;
  const newName = parsed.Наименование || name;

  clearAllOneCCache();
  clearCatalogPageRouteCache();
  // Patched: the new product is added to the snapshot below; without it the
  // snapshot is rescanned at once.
  invalidateFullCatalogSnapshot({ patched: Boolean(newCode) });
  // Image caches are keyed by code and by article. A new product can reuse an
  // article seen before (a removed product, a cached "no photo", or a photo
  // cached under the wrong product), so start its image lookups clean — the
  // same eviction product-update does after a photo upload — and serve the
  // uploaded photo at once instead of waiting on 1C.
  if (newCode) {
    for (const key of [newCode, newArticle]) {
      if (key) clearProductImageCacheForProduct(key);
    }
    clearCatalogImageResultCacheForProduct(newCode, newArticle || undefined);
    await clearRouteImageCacheForProduct(newCode, newArticle || undefined);
    if (base64Data) seedProductImageBase64Cache([newCode, newArticle], base64Data);
  }
  // Put the new product into the in-memory catalog snapshot right away, so
  // search and its product page find it without waiting for a full rescan.
  if (newCode) {
    await fetchCatalogProductsByCodes([newCode], { timeoutMs: 4000, cacheTtlMs: 0 })
      .then((found) => {
        const product = found?.get(newCode.toLowerCase());
        if (product) addFullCatalogSnapshotProduct(product);
        else invalidateFullCatalogSnapshot();
      })
      .catch(() => invalidateFullCatalogSnapshot());
  }
  try {
    revalidateTag("product-page-data", "max");
    revalidatePath("/product/[code]", "page");
    revalidatePath("/katalog", "page");
  } catch {
    // can throw outside request context
  }

  void recordCatalogChange({
    action: "product.create",
    actor: adminEmail,
    target: newName,
    code: newCode || newArticle,
    details: [newArticle ? `артикул ${newArticle}` : "", producer ? `виробник ${producer}` : "", base64Data ? "з фото" : ""]
      .filter(Boolean)
      .join(" · ") || undefined,
  });

  return json({
    ok: true,
    code: newCode,
    name: newName,
    article: newArticle,
    createdBy: adminEmail,
    endpoint: ONEC_CREATE_ENDPOINT,
    ...(recovered ? { verifiedByRead: true } : {}),
  });
}
