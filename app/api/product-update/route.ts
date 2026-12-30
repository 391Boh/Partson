import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";

import { clearAllOneCCache, oneCRequest } from "app/api/_lib/oneC";
import { checkRateLimit, setRateLimitHeaders } from "app/api/_lib/rateLimit";
import { isNonEmptyString } from "app/api/_lib/requestValidation";
import { clearCatalogImageResultCacheForProduct } from "app/lib/catalog-image-result-cache";
import {
  fetchExactCatalogProductByLookup,
  findFullCatalogSnapshotProduct,
  invalidateFullCatalogSnapshot,
  patchFullCatalogSnapshotProduct,
} from "app/lib/catalog-server";
import { setProductEditOverride } from "app/lib/product-edit-overrides";
import { buildProductPath } from "app/lib/product-url";
import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { classifyOneCWriteFailure, isBelowCostRefusal } from "app/lib/onec-write-outcome";
import { describeEditConflicts, findEditConflicts, readAdminEditState, type AdminEditState } from "app/lib/admin-edit-conflicts";
import { recordCatalogChange } from "app/lib/catalog-change-log";
import { recordPriceHistory } from "app/lib/pricing-store";
import { clearProductImageCacheForProduct, seedProductImageBase64Cache } from "app/lib/product-image";
import { clearRouteImageCacheForProduct } from "app/lib/product-image-route-cache";
import { clearCatalogPageRouteCache } from "app/lib/catalog-page-route-cache";
import { readOneCPriceResultValue } from "app/api/_lib/onec-price-result";
import { setProductPromoPriceOverride } from "app/lib/product-promo-overrides";
import { confirmOneCPromoPrice, promoConfirmationError } from "app/api/_lib/confirm-onec-promo-price";

export const runtime = "nodejs";

const eur = (value: number) => `${value.toLocaleString("uk-UA", { maximumFractionDigits: 2 })} €`;

const ONEC_PRODUCT_UPDATE_ENDPOINT =
  (process.env.ONEC_PRODUCT_UPDATE_ENDPOINT || "edit").trim();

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

const readCode = (value: Record<string, unknown>) =>
  typeof value.code === "string" && value.code.trim()
    ? value.code.trim()
    : typeof value["Код"] === "string"
      ? value["Код"].trim()
      : "";

const readNonNegativeNumber = (
  value: Record<string, unknown>,
  localKey: string,
  oneCKey: string
) => {
  const raw =
    value[localKey] !== undefined && value[localKey] !== null
      ? value[localKey]
      : value[oneCKey];
  if (raw === undefined || raw === null || raw === "") return undefined;

  const numberValue = Number(raw);
  if (!Number.isFinite(numberValue) || numberValue < 0) {
    return null;
  }

  return numberValue;
};

const readImage = (value: Record<string, unknown>, code: string) => {
  const imageDataUrl =
    typeof value.imageDataUrl === "string" ? value.imageDataUrl.trim() : "";
  const imageBase64 =
    typeof value.image_base64 === "string" ? value.image_base64.trim() : "";
  const match = imageDataUrl ? DATA_URI_REGEX.exec(imageDataUrl) : null;

  if (imageDataUrl && !match) {
    return { ok: false as const, error: "imageDataUrl must be a valid data URI (jpeg/png/webp/gif)" };
  }

  const base64 = (match?.[2] ?? imageBase64).replace(/[\r\n\s]/g, "");
  if (!base64) return { ok: true as const, imageBase64: "", fileName: "" };

  const mimeType = match?.[1].toLowerCase() ?? "";
  const ext = mimeType === "image/jpeg" ? "jpg" : mimeType.split("/")[1] || "jpg";
  const fileName =
    typeof value.file_name === "string" && value.file_name.trim()
      ? value.file_name.trim()
      : typeof value.imageName === "string" && value.imageName.trim()
        ? value.imageName.trim()
        : `${code}.${ext}`;

  return { ok: true as const, imageBase64: base64, fileName };
};

export async function POST(request: NextRequest) {
  // Bulk mode (catalog CSV import): the admin panel saves rows one after
  // another. A higher limit of its own, and the catalog-wide caches are
  // dropped once when the import finishes (/api/admin/catalog-import), not
  // after every row — each of those would restart the full 1C catalog scan.
  const bulk = request.headers.get("x-partson-bulk") === "1";
  const rl = checkRateLimit({
    req: request,
    key: bulk ? "product-update-bulk" : "product-update",
    limit: bulk ? 180 : 20,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    const headers = new Headers({ "cache-control": "no-store" });
    setRateLimitHeaders(headers, rl);
    return new NextResponse(JSON.stringify({ ok: false, error: "Too many requests" }), {
      status: 429,
      headers,
    });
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

  const code = readCode(value);
  if (!isNonEmptyString(code, { minLength: 1, maxLength: 200 })) {
    return json({ ok: false, error: "code/Код is required" }, 400);
  }

  const priceEuro = readNonNegativeNumber(value, "priceEuro", "ЦінаПрод");
  if (priceEuro === null) {
    return json({ ok: false, error: "priceEuro/ЦінаПрод must be a non-negative number" }, 400);
  }

  const costPriceEuro = readNonNegativeNumber(value, "costPriceEuro", "ЦінаЗакуп");
  if (costPriceEuro === null) {
    return json({ ok: false, error: "costPriceEuro/ЦінаЗакуп must be a non-negative number" }, 400);
  }

  // Promo price shares 1C's price directory record with ЦінаПрод/ЦінаЗакуп
  // (see PROMO_PRICE_FIELDS in catalog-server.ts — "Акція" is the exact 1C
  // column). 0 clears an active promo: the read side already treats
  // promoPriceEuro > 0 as "has promo", so 0/absent both mean "no promo".
  const promoPriceEuro = readNonNegativeNumber(value, "promoPriceEuro", "Акція");
  if (promoPriceEuro === null) {
    return json({ ok: false, error: "promoPriceEuro/Акція must be a non-negative number" }, 400);
  }

  const image = readImage(value, code);
  if (!image.ok) return json({ ok: false, error: image.error }, 400);

  const productName =
    typeof value["Наименование"] === "string" && value["Наименование"].trim()
      ? value["Наименование"].trim()
      : typeof value.name === "string" && value.name.trim()
        ? value.name.trim()
        : undefined;

  const catalogNumber =
    typeof value["НомерПоКаталогу"] === "string" && value["НомерПоКаталогу"].trim()
      ? value["НомерПоКаталогу"].trim()
      : typeof value.catalogNumber === "string" && value.catalogNumber.trim()
        ? value.catalogNumber.trim()
        : undefined;

  // Read article BEFORE building oneCBody so артикул_ціни reaches the 1C BSL.
  const article = typeof value.article === "string" ? value.article.trim() : "";
  const productCode = typeof value.productCode === "string" ? value.productCode.trim() : "";

  const producer =
    typeof value["ПроизводительНаименование"] === "string" && value["ПроизводительНаименование"].trim()
      ? value["ПроизводительНаименование"].trim()
      : typeof value.producer === "string" && value.producer.trim()
        ? value.producer.trim()
        : undefined;

  const readOptionalString = (jsKey: string, onecKey: string) => {
    if (typeof value[jsKey] === "string") return value[jsKey] as string;
    if (typeof value[onecKey] === "string") return value[onecKey] as string;
    return undefined;
  };

  const group = readOptionalString("group", "Группа");
  const subGroup = readOptionalString("subGroup", "Подгруппа");
  const category = readOptionalString("category", "Категория");
  const description = readOptionalString("description", "Описание");

  // Quantity fields: absolute set, receipt (add), sale (subtract)
  const quantity = readNonNegativeNumber(value, "quantity", "Кількість");
  const receipt = readNonNegativeNumber(value, "receipt", "Поступлення");
  const sale = readNonNegativeNumber(value, "sale", "Реалізація");
  const stockValues = [quantity, receipt, sale].filter((n) => n !== undefined);
  // Override of 1C's below-cost price guard (ДозволитиНижчеЗакупки): sent
  // only after the admin has seen 1C's refusal and confirmed this exact price.
  // (Photo removal lives in /api/product-upload-image.)
  const allowBelowCost = value.allowBelowCost === true;
  if (stockValues.some((n) => n === null || !Number.isSafeInteger(n)) || stockValues.length > 1) {
    return json({ ok: false, error: "Вкажіть одну операцію з цілою невід’ємною кількістю" }, 400);
  }
  const hasPriceUpdate = priceEuro !== undefined || costPriceEuro !== undefined || promoPriceEuro !== undefined;

  const oneCBody: Record<string, unknown> = { Код: code };
  if (priceEuro !== undefined) oneCBody["ЦінаПрод"] = priceEuro;
  if (costPriceEuro !== undefined) oneCBody["ЦінаЗакуп"] = costPriceEuro;
  if (promoPriceEuro !== undefined) oneCBody["Акція"] = promoPriceEuro;
  if (image.fileName) oneCBody.file_name = image.fileName;
  if (image.imageBase64) oneCBody.image_base64 = image.imageBase64;
  if (allowBelowCost && hasPriceUpdate) oneCBody["ДозволитиНижчеЗакупки"] = true;
  if (productName) oneCBody["Наименование"] = productName;
  if (producer !== undefined) oneCBody["ПроизводительНаименование"] = producer;
  if (group !== undefined) oneCBody["Группа"] = group.trim();
  if (subGroup !== undefined) oneCBody["Подгруппа"] = subGroup.trim();
  if (category !== undefined) oneCBody["Категория"] = category.trim();
  if (description !== undefined) oneCBody["Описание"] = description.trim();
  // Only send НомерПоКаталогу when the user explicitly updates it.
  // Sending it for price-only updates causes 1C to try writing it to the Ціна
  // catalog object (which has no such field) and the price update fails.
  if (catalogNumber) oneCBody["НомерПоКаталогу"] = catalogNumber;

  // Price records use the catalog number as their "Наименование" in 1C.
  // The edit service expects this helper key to locate the price row without
  // trying to write "НомерПоКаталогу" into the price directory object.
  if (article && hasPriceUpdate) {
    oneCBody["артикул_ціни"] = article;
  }

  // Do NOT send a top-level `article`/"артикул" key here. 1C's ОбновитьТовар
  // treats its mere presence as "user wants to change НомерПоКаталогу" —
  // ЕстьНомерПоКаталогу = ЕстьПараметр(..,"НомерПоКаталогу") ИЛИ
  // ЕстьПараметр(..,"Артикул") ИЛИ ЕстьПараметр(..,"article") — which routes
  // into ОбновитьРеквизитыТовара even for unrelated edits (quantity, photo,
  // category) and throws "too many actual parameters" there. `Код` alone
  // already resolves the product at the very top of ОбновитьТовар, before any
  // field-specific section, so this key was never actually needed — an
  // intentional catalog-number change already goes through the dedicated
  // `НомерПоКаталогу` key above.
  if (quantity !== undefined) oneCBody["Кількість"] = quantity;
  if (receipt !== undefined) oneCBody["Поступлення"] = receipt;
  if (sale !== undefined) oneCBody["Реалізація"] = sale;

  if (Object.keys(oneCBody).length === 1) {
    return json({ ok: false, error: "Provide price, cost price, promo price, image, name, catalog number, producer, group, category, or quantity" }, 400);
  }

  // Concurrent edits: the form sends the values it showed for the fields it
  // changes. If 1C holds something else now (another admin, an order, 1C
  // itself), refuse before writing; saving again without `expected`
  // overwrites. A 1C that cannot answer the read does not block the save.
  const expectedState = readAdminEditState(value.expected);
  if (expectedState) {
    const changing: Record<string, boolean> = {
      name: productName !== undefined,
      article: catalogNumber !== undefined,
      producer: producer !== undefined,
      priceEuro: priceEuro !== undefined,
      costPriceEuro: costPriceEuro !== undefined,
      quantity: quantity !== undefined,
    };
    const relevant = Object.fromEntries(
      Object.entries(expectedState).filter(([field]) => changing[field])
    ) as AdminEditState;
    if (Object.keys(relevant).length) {
      const current = await fetchExactCatalogProductByLookup(code, {
        cacheTtlMs: 0, retries: 0, timeoutMs: 4_000, includeCostPrice: "costPriceEuro" in relevant,
      }).catch(() => null);
      if (current && current.code.trim().toLowerCase() === code.trim().toLowerCase()) {
        const conflicts = findEditConflicts(relevant, {
          name: current.name,
          article: current.article,
          producer: current.producer,
          priceEuro: current.priceEuro ?? null,
          costPriceEuro: current.costPriceEuro ?? null,
          quantity: current.quantity,
        });
        if (conflicts.length) {
          return json({ ok: false, reason: "conflict", error: describeEditConflicts(conflicts), conflicts }, 409);
        }
      } else {
        console.warn(`[product-update] conflict check skipped for ${code}: 1C read unavailable`);
      }
    }
  }

  const editStartedAt = Date.now();
  const result = await oneCRequest(ONEC_PRODUCT_UPDATE_ENDPOINT, {
    method: "POST",
    body: oneCBody,
    timeoutMs: 20_000,
    // Never repeat a write automatically: a timed-out attempt may already be
    // committed in 1C. The outcome is checked by reading the product instead.
    retries: 0,
    cacheTtlMs: 0,
  });

  const editMs = Date.now() - editStartedAt;
  const failure = classifyOneCWriteFailure(result);
  if (failure === "not_sent") {
    // Refused before reaching 1C (breaker open or no free slot): nothing was
    // written, so the admin may simply try again.
    return json({ ok: false, reason: "onec_busy", error: "1С зараз перевантажена, зміни не записано. Спробуйте ще раз за хвилину." }, 503);
  }
  if (failure === "unknown") {
    const verified = await verifyWriteByRead(code, {
      productName, catalogNumber, producer, quantity: quantity ?? undefined, priceEuro, costPriceEuro,
      // A movement, photo, promo or description cannot be confirmed from the
      // catalog row, so those writes are always reported as unconfirmed.
      unverifiable: receipt !== undefined || sale !== undefined || Boolean(image.imageBase64) ||
        promoPriceEuro !== undefined || description !== undefined || group !== undefined || subGroup !== undefined || category !== undefined,
    });
    console.info(`[admin-timing] product-update 1C timeout after ${editMs}ms, read-back ${verified ? "confirmed" : "not confirmed"}`);
    if (!verified) {
      return json({
        ok: false,
        reason: "write_unconfirmed",
        error: "1С не відповіла вчасно, і запис не вдалося підтвердити. Оновіть товар і перевірте значення перед повтором.",
      }, 504);
    }
    invalidateAfterWrite(code, article);
    return json({ ok: true, verifiedByRead: true, code, Код: code, name: productName, catalogNumber, quantity, priceEuro, costPriceEuro });
  }
  if (result.status < 200 || result.status >= 300) {
    let oneCError: string | undefined;
    try {
      const parsed = JSON.parse(result.text) as { error?: string; message?: string };
      oneCError = parsed?.error ?? parsed?.message;
    } catch {
      oneCError = result.text?.slice(0, 200) || undefined;
    }
    return json({ ok: false, error: "1C returned an error", details: oneCError, status: result.status }, 502);
  }

  let parsed: {
    [key: string]: unknown;
    success?: boolean;
    found?: boolean;
    updated?: boolean;
    message?: string;
    error_message?: string;
    error?: string;
    Код?: string;
    count?: number;
    items?: unknown[];
    has_more?: boolean;
    next_cursor?: string;
    product_result?: { success?: boolean; message?: string; error_message?: string; Наименование?: string; НомерПоКаталогу?: string; ПроизводительНаименование?: string };
    price_result?: { success?: boolean; message?: string; error_message?: string; ЦінаПрод?: number | null; ЦінаЗакуп?: number | null; Акція?: number | null; Артикул?: string; [key: string]: unknown };
    photo_result?: { success?: boolean; message?: string; error_message?: string; file_name?: string };
    Кількість?: number | string;
    quantity?: number | string;
    quantity_result?: { success?: boolean; message?: string; error_message?: string; Кількість?: number | string; КількістьДо?: number | string };
    group_result?: { success?: boolean; message?: string; error_message?: string; Група?: string };
  } = {};
  let replyText = "";
  try {
    const payload: unknown = JSON.parse(result.text);
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      parsed = payload as typeof parsed;
    } else if (typeof payload === "string") {
      replyText = payload;
    }
  } catch {
    replyText = result.text;
  }

  const updateError = parsed.error_message || parsed.error || parsed.message || replyText;
  const productNotFound = parsed.found === false || /не\s+найден|не\s+знайден|not\s+found/i.test(updateError);
  if (parsed.success === false || parsed.updated === false || parsed.error || parsed.error_message || productNotFound) {
    return json(
      {
        ok: false,
        error:
          updateError ||
          (productNotFound ? "Товар не знайдено в 1С" : "1C повернула помилку"),
      },
      422
    );
  }

  // 1C returned a catalog-search response instead of an update response:
  // { success: true, count: 0, items: [], has_more: false } — product was not found/updated.
  const isCatalogFormatResponse =
    Array.isArray(parsed.items) &&
    parsed.count !== undefined &&
    parsed.price_result === undefined &&
    parsed.photo_result === undefined;

  if (isCatalogFormatResponse) {
    return json(
      {
        ok: false,
        error: `Товар не знайдено в 1С (endpoint: ${ONEC_PRODUCT_UPDATE_ENDPOINT}). Перевірте правильність endpoint або НомерПоКаталогу.`,
        oneCResponse: "catalog-format-count-0",
        endpoint: ONEC_PRODUCT_UPDATE_ENDPOINT,
      },
      422
    );
  }

  // Partial failure — any sub-result explicitly failed on 1C side
  const productOk = !parsed.product_result || parsed.product_result.success !== false;
  const priceOk = !parsed.price_result || parsed.price_result.success !== false;
  const photoOk = !parsed.photo_result || parsed.photo_result.success !== false;
  const quantityOk = !parsed.quantity_result || parsed.quantity_result.success !== false;
  // 1C answers an unknown group name with success: true and only a
  // "Групу не знайдено" note, leaving the product where it was — without this
  // the admin saw "saved" while the group never changed.
  const groupMissing = /не\s+знайдено|не\s+найден/i.test(parsed.group_result?.message || "");
  const groupOk = !parsed.group_result || (parsed.group_result.success !== false && !groupMissing);
  if (!productOk || !priceOk || !photoOk || !quantityOk || !groupOk) {
    // Each sub-result follows the same 1C convention as the top-level
    // success:false case above: `message` is only filled on success,
    // `error_message` carries the actual reason on failure.
    const errors: string[] = [];
    if (!productOk) errors.push(parsed.product_result?.message || parsed.product_result?.error_message || "Помилка оновлення реквізитів");
    const priceMessage = parsed.price_result?.message || parsed.price_result?.error_message || "";
    if (
      !priceOk && !allowBelowCost && isBelowCostRefusal(priceMessage) && productOk && photoOk && quantityOk && groupOk &&
      // A movement is already posted; a confirming resend would post it twice.
      receipt === undefined && sale === undefined
    ) {
      // Only the price was refused by 1C's below-cost guard. 1C writes the
      // requisites, group, quantity and photo before and after the price
      // without a transaction, so those are already committed: drop cached
      // copies now and tell the client which fields need no resend. The
      // client confirms by resending only the prices with allowBelowCost.
      const committed = [
        productName !== undefined && "name",
        catalogNumber !== undefined && "catalogNumber",
        producer !== undefined && "producer",
        (group !== undefined || subGroup !== undefined || category !== undefined) && "category",
        quantity !== undefined && "quantity",
        Boolean(image.imageBase64) && "image",
      ].filter((field): field is string => Boolean(field));
      if (committed.length) invalidateAfterWrite(code, article);
      return json({
        ok: false,
        reason: "below_cost",
        error: priceMessage || "Ціна продажу нижча за закупівельну",
        priceEuro, costPriceEuro, promoPriceEuro,
        committed,
      }, 409);
    }
    if (!priceOk) errors.push(priceMessage || "Помилка оновлення ціни");
    if (!photoOk) errors.push(parsed.photo_result?.message || parsed.photo_result?.error_message || "Помилка оновлення фото");
    if (!quantityOk) errors.push(parsed.quantity_result?.message || parsed.quantity_result?.error_message || "Помилка оновлення кількості");
    if (!groupOk) {
      errors.push(groupMissing
        ? `${parsed.group_result?.message}. Оберіть групу з підказок — 1С шукає її за точною назвою`
        : parsed.group_result?.error_message || parsed.group_result?.message || "Помилка зміни групи");
    }
    // The parts that did succeed are already written in 1C: drop cached
    // catalog answers so the page doesn't keep showing the old values.
    clearAllOneCCache();
    clearCatalogPageRouteCache();
    invalidateFullCatalogSnapshot();
    return json({ ok: false, error: errors.join("; ") }, 422);
  }

  // Clear the entire 1C in-memory cache so that catalog query responses
  // (whose cache keys contain only filter params, not individual product codes)
  // are also evicted. Without this, router.refresh() on the catalog page would
  // still return stale data even after the product was updated in 1C.
  // Bulk saves skip this; the snapshot patch below still shows each change.
  if (!bulk) {
    clearAllOneCCache();
    clearCatalogPageRouteCache();
    // The confirmed values are already patched into the snapshot above.
    invalidateFullCatalogSnapshot({ patched: true });
  }
  // A price/name/stock edit doesn't change the photo; evicting it here only
  // forced the next catalog/product view through a fresh 1C image lookup.
  // Photo uploads and article renames (which re-key lookups) still evict.
  if (image.imageBase64 || catalogNumber) {
    clearProductImageCacheForProduct(code);
    if (article) clearProductImageCacheForProduct(article);
    if (productCode) clearProductImageCacheForProduct(productCode);
  }
  // A new catalog number re-keys the image lookups (the thumbnail and route
  // caches are keyed by code and article), so it evicts them like a photo.
  if (catalogNumber && !image.imageBase64) {
    clearProductImageCacheForProduct(catalogNumber);
    clearCatalogImageResultCacheForProduct(code, catalogNumber);
    await clearRouteImageCacheForProduct(code, catalogNumber);
  }
  if (image.imageBase64) {
    clearCatalogImageResultCacheForProduct(code, article || undefined);
    // /product-image/[code]/route.ts caches its final served response
    // (routeImageHitCache, 4h TTL) and "no image" status (routeMissCache,
    // 2-3min TTL) keyed by code/article — neither is content-hash-based like
    // optimizedImageCache is, so without this, a replaced image would keep
    // serving the old bytes from that cache for up to 4h even though every
    // other image cache layer was correctly evicted above.
    await clearRouteImageCacheForProduct(code, article || undefined);
    seedProductImageBase64Cache([code, article, productCode, catalogNumber], image.imageBase64);
  }

  // Bust ISR page cache so the next render fetches fresh data from 1C.
  // Use specific paths to avoid busting ALL pre-built product pages at once.
  try {
    if (!bulk) revalidateTag("product-page-data", { expire: 0 });
    if (article) revalidatePath(`/product/${encodeURIComponent(article)}`, "page");
    if (code !== article) revalidatePath(`/product/${encodeURIComponent(code)}`, "page");
  } catch {
    // can throw outside of a request context (e.g., tests/build)
  }

  // Movement responses can contain the submitted amount or the previous
  // balance (КількістьДо). Read the committed product after a receipt/sale
  // rather than displaying an ambiguous echo as its current stock.
  const rawQuantity =
    parsed.Кількість ??
    parsed.quantity ??
    (quantity !== undefined ? parsed.quantity_result?.Кількість : undefined);
  let stockRereads = 0;
  let confirmedQuantity = typeof rawQuantity === "number"
    ? rawQuantity
    : typeof rawQuantity === "string" && rawQuantity.trim()
      ? Number(rawQuantity.replace(",", ".")) : undefined;
  const validStock = (stock: unknown): stock is number =>
    typeof stock === "number" && Number.isSafeInteger(stock) && stock >= 0;
  if (stockValues.length && (receipt !== undefined || sale !== undefined || !validStock(confirmedQuantity) || (quantity !== undefined && confirmedQuantity !== quantity))) {
    // A movement echo is not the remaining balance. Read the committed stock
    // without cache rather than repeating a write that may already have succeeded.
    confirmedQuantity = undefined;
    stockRereads = 0;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      stockRereads += 1;
      if (attempt) await new Promise((resolve) => setTimeout(resolve, attempt * 200));
      const fresh = await fetchExactCatalogProductByLookup(code, {
        cacheTtlMs: 0, retries: 0, timeoutMs: 3_500,
      }).catch(() => null);
      if (fresh?.code.trim().toLowerCase() === code.trim().toLowerCase() && validStock(fresh.quantity)) {
        confirmedQuantity = fresh.quantity;
        if (quantity === undefined || confirmedQuantity === quantity) break;
      }
    }
  }
  console.info(
    `[admin-timing] product-update 1C ${ONEC_PRODUCT_UPDATE_ENDPOINT} ${editMs}ms` +
      (stockRereads ? ` +${stockRereads} stock re-read(s), total ${Date.now() - editStartedAt}ms` : "") +
      ` fields=${Object.keys(oneCBody).filter((key) => key !== "Код" && key !== "image_base64").join(",")}`
  );
  if (stockValues.length && !validStock(confirmedQuantity)) {
    return json({ ok: false, error: "Не вдалося підтвердити залишок після запиту до 1С. Перевірте товар перед повторним поступленням або продажем." }, 502);
  }
  if (quantity !== undefined && confirmedQuantity !== quantity) {
    return json({ ok: false, error: `1С повернула залишок ${confirmedQuantity} замість ${quantity}. Перевірте поточний залишок товару.` }, 409);
  }

  // 1C's price_result echoes back its whole price row, not just the field(s)
  // this request actually asked to change — editing only ЦінаЗакуп (cost
  // price) still comes back with a price_result.ЦінаПрод, but as an
  // unpopulated 0 rather than the product's real, unrelated sell price.
  // Trusting that unconditionally overwrote a perfectly good sell price with
  // 0 every time an admin edited only the cost or promo price — confirmed by
  // testing directly against the API. Only trust 1C's echo for a field this
  // request actually sent; otherwise there's nothing to confirm, so leave it
  // undefined (setProductEditOverride below then leaves that field alone
  // instead of clobbering it).
  const confirmedPriceEuro =
    priceEuro === undefined
      ? undefined
      : readOneCPriceResultValue(parsed.price_result, "sale") ??
        priceEuro;
  const confirmedCostPriceEuro =
    costPriceEuro === undefined
      ? undefined
      : readOneCPriceResultValue(parsed.price_result, "cost") ??
        costPriceEuro;
  if (value.requirePriceConfirmation === true && hasPriceUpdate) {
    const matches = (expected: number | undefined, field: "sale" | "cost") => {
      const actual = readOneCPriceResultValue(parsed.price_result, field) ?? readOneCPriceResultValue(parsed, field);
      return expected === undefined || (actual !== undefined && Math.abs(actual - expected) < 0.000001);
    };
    if (!matches(priceEuro, "sale") || !matches(costPriceEuro, "cost")) {
      return json({ ok: false, error: "1С не підтвердила введену ціну. Перевірте запис ціни за артикулом товару." }, 502);
    }
  }
  // Confirm promo writes even for older callers without requirePriceConfirmation,
  // and when a full edit changes regular and promo prices together.
  if (promoPriceEuro !== undefined && !await confirmOneCPromoPrice(promoPriceEuro, parsed, catalogNumber || article || code)) {
    return json({ ok: false, error: promoConfirmationError(parsed) }, 502);
  }
  const confirmedPromoPriceEuro = promoPriceEuro;
  if (confirmedPromoPriceEuro !== undefined) setProductPromoPriceOverride(code, catalogNumber || article, confirmedPromoPriceEuro);
  const confirmedName = parsed.product_result?.Наименование ?? productName;
  const confirmedCatalogNumber = parsed.product_result?.НомерПоКаталогу ?? catalogNumber;

  const hasUpdatedPrice =
    (typeof confirmedPriceEuro === "number" && Number.isFinite(confirmedPriceEuro) && confirmedPriceEuro > 0) ||
    (typeof confirmedCostPriceEuro === "number" && Number.isFinite(confirmedCostPriceEuro) && confirmedCostPriceEuro > 0);

  // See product-edit-overrides.ts for why this exists: the product page's
  // sitemap-derived fast path and its own live-refresh call (now
  // fire-and-forget, not awaited) can both keep showing pre-edit data
  // indefinitely without this — recording what 1C just confirmed here makes
  // the edit visible on the very next request regardless.
  const overridePatch = {
    ...(confirmedName ? { name: confirmedName } : {}),
    ...(confirmedCatalogNumber ? { article: confirmedCatalogNumber } : {}),
    ...(producer !== undefined ? { producer } : {}),
    ...(typeof confirmedQuantity === "number" && Number.isFinite(confirmedQuantity)
      ? { quantity: confirmedQuantity }
      : {}),
    ...(typeof confirmedPriceEuro === "number" ? { priceEuro: confirmedPriceEuro } : {}),
    ...(typeof confirmedCostPriceEuro === "number" ? { costPriceEuro: confirmedCostPriceEuro } : {}),
  };
  setProductEditOverride(code, overridePatch);
  const productBeforeEdit = findFullCatalogSnapshotProduct(code);
  // Same confirmed values into the in-memory catalog snapshot, which the
  // header's quick search and other snapshot readers use — otherwise they
  // kept showing the pre-edit product until a background rescan finished.
  patchFullCatalogSnapshotProduct(code, {
    ...overridePatch,
    ...(group ? { group } : {}),
    ...(subGroup ? { subGroup } : {}),
    ...(category !== undefined ? { category } : {}),
  });
  // The product's real URL is its name slug, not /product/<article> or
  // /product/<code> revalidated above, and a renamed or re-articled product
  // moves to a new one. Refresh both, so neither keeps serving a pre-edit
  // page (or a 404 cached before the edit) for the revalidate period.
  const productAfterEdit = findFullCatalogSnapshotProduct(code);
  try {
    for (const path of new Set([productBeforeEdit, productAfterEdit].flatMap((item) => (item ? [buildProductPath(item)] : [])))) {
      revalidatePath(path, "page");
    }
  } catch {
    // can throw outside of a request context (e.g., tests/build)
  }

  {
    const changes = [
      // 1C echoes the name after any attribute edit; journal it only when
      // the admin actually sent a new one.
      productName && confirmedName ? `назва «${confirmedName}»` : "",
      confirmedCatalogNumber ? `артикул ${confirmedCatalogNumber}` : "",
      producer !== undefined ? `виробник ${producer || "—"}` : "",
      group || subGroup || category ? `група ${subGroup || group || category}` : "",
      confirmedPriceEuro !== undefined ? `ціна ${eur(confirmedPriceEuro)}` : "",
      confirmedCostPriceEuro !== undefined ? `закупка ${eur(confirmedCostPriceEuro)}` : "",
      confirmedPromoPriceEuro !== undefined ? (confirmedPromoPriceEuro > 0 ? `акція ${eur(confirmedPromoPriceEuro)}` : "акцію знято") : "",
      receipt !== undefined ? `надходження +${receipt}` : "",
      sale !== undefined ? `реалізація −${sale}` : "",
      confirmedQuantity !== undefined ? `залишок ${confirmedQuantity}` : "",
      image.fileName ? "фото" : "",
    ].filter(Boolean);
    // 1C returns the previous values next to the written ones (price_result).
    const written = parsed.price_result;
    if (priceOk && written && typeof written.ЦінаПрод === "number" && typeof written.ПопЦінаПрод === "number") {
      void recordPriceHistory([{
        code,
        article: typeof written.Артикул === "string" ? written.Артикул : article || code,
        price: written.ЦінаПрод,
        purchase: Number(written.ЦінаЗакуп) || 0,
        promo: Number(written.Акція) || 0,
        previousPrice: Number(written.ПопЦінаПрод) || 0,
        previousPurchase: Number(written.ПопЦінаЗакуп) || 0,
        previousPromo: Number(written.ПопАкція) || 0,
        source: "Сайт",
        user: adminEmail,
      }]);
    }
    void recordCatalogChange({
      action: "product.update",
      actor: adminEmail,
      target: confirmedName || article || code,
      code,
      details: changes.join(" · ") || undefined,
      ...(productName ? { renamed: true } : {}),
    });
  }

  return json({
    ok: true,
    code,
    Код: code,
    updatedBy: adminEmail,
    ...(confirmedPriceEuro !== undefined ? { priceEuro: confirmedPriceEuro, "ЦінаПрод": confirmedPriceEuro } : {}),
    ...(confirmedCostPriceEuro !== undefined ? { costPriceEuro: confirmedCostPriceEuro, "ЦінаЗакуп": confirmedCostPriceEuro } : {}),
    ...(confirmedPromoPriceEuro !== undefined ? { promoPriceEuro: confirmedPromoPriceEuro, "Акція": confirmedPromoPriceEuro } : {}),
    ...((confirmedPriceEuro !== undefined || confirmedCostPriceEuro !== undefined)
      ? { hasPrice: hasUpdatedPrice, "ЕстьЦена": hasUpdatedPrice }
      : {}),
    ...(confirmedName ? { name: confirmedName } : {}),
    ...(confirmedCatalogNumber ? { catalogNumber: confirmedCatalogNumber } : {}),
    ...(producer !== undefined ? { producer } : {}),
    ...(image.fileName ? { fileName: image.fileName } : {}),
    ...(confirmedQuantity !== undefined
      ? { quantity: confirmedQuantity, "Кількість": confirmedQuantity }
      : {}),
  });
}

async function verifyWriteByRead(
  code: string,
  expected: {
    productName?: string;
    catalogNumber?: string;
    producer?: string;
    quantity?: number;
    priceEuro?: number;
    costPriceEuro?: number;
    unverifiable: boolean;
  }
) {
  if (expected.unverifiable) return false;
  const fresh = await fetchExactCatalogProductByLookup(code, {
    cacheTtlMs: 0, retries: 0, timeoutMs: 5_000,
    // Without it the purchase price reads back empty and any edit that
    // touched ЦінаЗакуп could never be confirmed.
    includeCostPrice: expected.costPriceEuro !== undefined,
  }).catch(() => null);
  if (!fresh || fresh.code.trim().toLowerCase() !== code.trim().toLowerCase()) return false;
  const same = (a: string | undefined, b: string) => a === undefined || a.trim().toLowerCase() === b.trim().toLowerCase();
  // The catalog reads a zero price as "none" (null/undefined).
  const sameNumber = (a: number | undefined, b: number | null | undefined) =>
    a === undefined || (typeof b === "number" ? Math.abs(a - b) < 0.000001 : a === 0);
  return (
    same(expected.productName, fresh.name) &&
    same(expected.catalogNumber, fresh.article) &&
    same(expected.producer, fresh.producer) &&
    sameNumber(expected.quantity, fresh.quantity) &&
    sameNumber(expected.priceEuro, fresh.priceEuro) &&
    sameNumber(expected.costPriceEuro, fresh.costPriceEuro)
  );
}

// Same cache drop as a confirmed edit, for a write confirmed by reading back.
function invalidateAfterWrite(code: string, article: string) {
  clearAllOneCCache();
  clearCatalogPageRouteCache();
  invalidateFullCatalogSnapshot();
  try {
    revalidateTag("product-page-data", { expire: 0 });
    if (article) revalidatePath(`/product/${encodeURIComponent(article)}`, "page");
    if (code !== article) revalidatePath(`/product/${encodeURIComponent(code)}`, "page");
  } catch {
    // outside a request context (tests/build)
  }
}
