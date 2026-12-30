import "server-only";
import { productGtin } from "app/lib/product-identifiers";
import { readVehicleSelection, vehicleModelQuery, matchesVehicleFitment, type VehicleSelection } from "./vehicle-fitment";

import { oneCRequest } from "app/api/_lib/oneC";
import { getProductPromoPriceOverride } from "./product-promo-overrides";
import { isPublicCatalogProduct } from "./public-catalog-product";
import { getProductTreeDataset } from "app/lib/product-tree";
import { buildAnalogIndex, compactAnalogKey, findAnalogsOfMatches, findSlashArticleAnalogs, type AnalogIndex } from "app/lib/catalog-analog-index";
import { parseAnalogCodesFromName } from "app/lib/product-url";
import { processShared } from "app/lib/process-shared";
import { canExpandSearchAnalogs, crossNumbersNamedBy, matchSlashArticles, hasArticleSlash, searchFieldsForQuery, buildSearchVocabulary, compareProductNames, correctSearchSpelling, decodeSearchCursor, encodeSearchCursor, compactSearchCode, isSearchArticleAllowed, layoutAlternatives, matchesSearchField, rankSearchMatches, searchAlternatives, searchPrefilter, stemVariants, searchProductFields, WEAK_LITERAL_HITS, type SearchField, type SearchSortOrder } from "app/lib/catalog-search";

export interface CatalogProduct {
  gtin?: string;
  code: string;
  article: string;
  name: string;
  producer: string;
  quantity: number;
  priceEuro?: number | null;
  costPriceEuro?: number | null;
  group?: string;
  subGroup?: string;
  category?: string;
  hasPhoto?: boolean;
  hasPrice?: boolean;
  inStock?: boolean;
  description?: string;
}

export interface CatalogQueryPageResult {
  items: CatalogProduct[];
  hasMore: boolean;
  nextCursor: string;
  cursorField?: string | null;
  totalCount?: number | null;
  correctedQuery?: string;
  directOffset?: number;
}

export type CatalogSearchFilter =
  | "all"
  | "article"
  | "name"
  | "code"
  | "producer"
  | "description";

const PAGE_FIELD = "\u041d\u043e\u043c\u0435\u0440\u0421\u0442\u0440\u0430\u043d\u0438\u0446\u044b";
const OFFSET_FIELD = "\u0421\u043c\u0435\u0449\u0435\u043d\u0438\u0435";
const LIMIT_FIELD = "\u041b\u0438\u043c\u0438\u0442";
const PRICE_CODE_FIELD = "\u041a\u043e\u0434";

const NAME_FIELDS = [
  "\u041d\u043e\u043c\u0435\u043d\u043a\u043b\u0430\u0442\u0443\u0440\u0430\u041d\u0430\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u043d\u0438\u0435",
  "\u041d\u0430\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u043d\u0438\u0435",
  "\u041d\u0430\u0439\u043c\u0435\u043d\u0443\u0432\u0430\u043d\u043d\u044f",
  "name",
];
const CODE_FIELDS = [
  "\u041d\u043e\u043c\u0435\u043d\u043a\u043b\u0430\u0442\u0443\u0440\u0430\u041a\u043e\u0434",
  "\u041a\u043e\u0434",
  "code",
  "ID",
  "Id",
];
const GTIN_FIELDS = ["GTIN", "gtin", "EAN", "ean", "EAN13", "ean13", "EAN-13", "ШтрихКод", "Штрихкод", "ШтрихКодEAN13", "Barcode", "barcode"];
const ARTICLE_FIELDS = [
  "\u041d\u043e\u043c\u0435\u0440\u041f\u043e\u041a\u0430\u0442\u0430\u043b\u043e\u0433\u0443",
  "\u0410\u0440\u0442\u0438\u043a\u0443\u043b",
  "article",
];
const PRODUCER_FIELDS = [
  "\u041f\u0440\u043e\u0438\u0437\u0432\u043e\u0434\u0438\u0442\u0435\u043b\u044c\u041d\u0430\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u043d\u0438\u0435",
  "\u0412\u0438\u0440\u043e\u0431\u043d\u0438\u043a",
  "\u041f\u0440\u043e\u0438\u0437\u0432\u043e\u0434\u0438\u0442\u0435\u043b\u044c",
  "\u0411\u0440\u0435\u043d\u0434",
  "producer",
];
const QTY_FIELDS = [
  "\u041a\u043e\u043b\u0438\u0447\u0435\u0441\u0442\u0432\u043e",
  "\u041a\u0456\u043b\u044c\u043a\u0456\u0441\u0442\u044c",
  "\u041a\u043e\u043b\u0438\u0447\u0435\u0441\u0442\u0432\u043e\u0421\u0432\u043e\u0431\u043e\u0434\u043d\u043e",
  "\u041e\u0441\u0442\u0430\u0442\u043e\u043a",
  "quantity",
  "Quantity",
];
const GROUP_FIELDS = [
  "\u0413\u0440\u0443\u043f\u043f\u0430",
  "\u0420\u043e\u0434\u0438\u0442\u0435\u043b\u044c\u041d\u0430\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u043d\u0438\u0435",
];
const SUBGROUP_FIELDS = [
  "\u041f\u043e\u0434\u0433\u0440\u0443\u043f\u043f\u0430",
  "\u0420\u043e\u0434\u0438\u0442\u0435\u043b\u044c\u0420\u043e\u0434\u0438\u0442\u0435\u043b\u044c\u041d\u0430\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u043d\u0438\u0435",
  "Subcategory",
];
const CATEGORY_FIELDS = ["\u041a\u0430\u0442\u0435\u0433\u043e\u0440\u0438\u044f", "Category"];
const PRICE_FIELDS = [
  "priceEuro",
  "price_euro",
  "PriceEuro",
  "\u0426\u0456\u043d\u0430\u041f\u0440\u043e\u0434",
  "\u0426\u0435\u043d\u0430\u041f\u0440\u043e\u0434",
  "\u0426\u0456\u043d\u0430\u041f\u0440\u043e\u0434\u0430\u0436\u0443",
  "\u0426\u0435\u043d\u0430\u041f\u0440\u043e\u0434\u0430\u0436\u0438",
  "\u0426\u0456\u043d\u0430\u0421\u0430\u0439\u0442",
  "\u0426\u0435\u043d\u0430\u0421\u0430\u0439\u0442",
  "\u0426\u0456\u043d\u0430\u0420\u043e\u0437\u0434\u0440\u0456\u0431",
  "\u0426\u0435\u043d\u0430\u0420\u043e\u0437\u043d\u0438\u0446\u0430",
  "\u0420\u043e\u0437\u043d\u0438\u0447\u043d\u0430\u044f\u0426\u0435\u043d\u0430",
  "\u0426\u0435\u043d\u0430",
  "\u0426\u0456\u043d\u0430",
  "price",
  "Price",
  "cost",
  "Cost",
];
const PURCHASE_PRICE_FIELDS = [
  "costPriceEuro",
  "purchasePrice",
  "purchase_price",
  "\u0426\u0456\u043d\u0430\u0417\u0430\u043a\u0443\u043f",
  "\u0426\u0456\u043d\u0430\u0417\u0430\u043a\u0443\u043f\u0456\u0432\u043b\u0456",
  "\u0426\u0456\u043d\u0430\u0417\u0430\u043a\u0443\u043f\u043a\u0438",
  "\u0426\u0435\u043d\u0430\u0417\u0430\u043a\u0443\u043f\u043a\u0438",
  "\u0426\u0456\u043d\u0430\u0417\u0430\u043a",
  "\u0426\u0435\u043d\u0430\u0417\u0430\u043a",
  "\u0421\u0435\u0431\u0435\u0441\u0442\u043e\u0438\u043c\u043e\u0441\u0442\u044c",
  "\u0421\u043e\u0431\u0456\u0432\u0430\u0440\u0442\u0456\u0441\u0442\u044c",
  "\u0426\u0456\u043d\u0430\u041f\u043e\u0441\u0442\u0430\u0447\u0430\u043b\u044c\u043d\u0438\u043a\u0430",
  "\u0426\u0435\u043d\u0430\u041f\u043e\u0441\u0442\u0430\u0432\u0449\u0438\u043a\u0430",
];
// Partner-only promotional price from 1C. Keep this value out of
// CatalogProduct/normal public catalog payloads; it is parsed only by the
// authenticated catalog-prices endpoint below.
const PROMO_PRICE_FIELDS = [
  "\u0410\u043a\u0446\u0456\u044f", // Акція — exact 1C column name
  "\u0410\u043a\u0446\u0438\u044f",
  "\u0426\u0456\u043d\u0430\u0410\u043a\u0446\u0456\u0457", // ЦінаАкції
  "\u0426\u0435\u043d\u0430\u0410\u043a\u0446\u0438\u0438", // ЦенаАкции
  "\u0426\u0435\u043d\u0430\u0410\u043a\u0446\u0438\u044f", // ЦенаАкция
  "\u0410\u043a\u0446\u0438\u043e\u043d\u043d\u0430\u044f\u0426\u0435\u043d\u0430", // АкционнаяЦена
  "promoPriceEuro",
  "promo_price_euro",
  "actionPriceEuro",
  "salePriceEuro",
  "discountPriceEuro",
];
const PHOTO_FIELDS = [
  "\u0415\u0441\u0442\u044c\u0424\u043e\u0442\u043e",
  "\u0415\u0441\u0442\u044c\u0444\u043e\u0442\u043e",
  "\u0404\u0441\u0442\u044c\u0424\u043e\u0442\u043e",
  "\u0404\u0441\u0442\u044c\u0444\u043e\u0442\u043e",
  "\u0415\u0441\u0442\u044c\u0418\u0437\u043e\u0431\u0440\u0430\u0436\u0435\u043d\u0438\u0435",
  "\u0404\u0417\u043e\u0431\u0440\u0430\u0436\u0435\u043d\u043d\u044f",
  "\u0415\u0441\u0442\u044c\u041a\u0430\u0440\u0442\u0438\u043d\u043a\u0430",
  "\u0404\u041a\u0430\u0440\u0442\u0438\u043d\u043a\u0430",
  "hasPhoto",
  "HasPhoto",
  "has_photo",
  "hasImage",
  "HasImage",
  "has_image",
];
const HAS_PRICE_FIELDS = [
  "\u0415\u0441\u0442\u044c\u0426\u0435\u043d\u0430", // \u0415\u0441\u0442\u044c\u0426\u0435\u043d\u0430
  "\u0404\u0441\u0442\u044c\u0426\u0456\u043d\u0430", // \u0404\u0441\u0442\u044c\u0426\u0456\u043d\u0430
  "hasPrice",
  "HasPrice",
  "has_price",
];
const IN_STOCK_FIELDS = [
  "\u0412\u041d\u0430\u043b\u0438\u0447\u0438\u0438", // \u0412\u041d\u0430\u043b\u0438\u0447\u0438\u0438
  "\u0412\u041d\u0430\u044f\u0432\u043d\u043e\u0441\u0442\u0456", // \u0412\u041d\u0430\u044f\u0432\u043d\u043e\u0441\u0442\u0456
  "inStock",
  "InStock",
  "in_stock",
  "isInStock",
];
const ALLGOODS_ONLY_IN_STOCK_FIELD = "\u0422\u043e\u043b\u044c\u043a\u043e\u0412\u041d\u0430\u043b\u0438\u0447\u0438\u0438"; // \u0422\u043e\u043b\u044c\u043a\u043e\u0412\u041d\u0430\u043b\u0438\u0447\u0438\u0438
const ALLGOODS_ONLY_WITH_PHOTO_FIELD = "ТолькоЗФото";
const ALLGOODS_LIMIT_FIELD = "\u041b\u0438\u043c\u0438\u0442";
const ALLGOODS_CURSOR_FIELD = "\u041f\u043e\u0441\u043b\u0435\u041a\u043e\u0434\u0430";
const ALLGOODS_NAME_FIELD = "\u041d\u0430\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u043d\u0438\u0435";
const ALLGOODS_CODE_FIELD = "\u041a\u043e\u0434";
const ALLGOODS_ARTICLE_FIELD = "\u041d\u043e\u043c\u0435\u0440\u041f\u043e\u041a\u0430\u0442\u0430\u043b\u043e\u0433\u0443";
const ALLGOODS_ARTICLE_ALT_FIELD = "\u0410\u0440\u0442\u0438\u043a\u0443\u043b"; // \u0410\u0440\u0442\u0438\u043a\u0443\u043b
const ALLGOODS_PRODUCER_FIELD = "\u041f\u0440\u043e\u0438\u0437\u0432\u043e\u0434\u0438\u0442\u0435\u043b\u044c\u041d\u0430\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u043d\u0438\u0435";
const ALLGOODS_PRODUCER_PREFIX_SEARCH_FIELD = "\u041f\u043e\u0438\u0441\u043a\u041f\u0440\u043e\u0438\u0437\u0432\u043e\u0434\u0438\u0442\u0435\u043b\u044f";
const ALLGOODS_GROUP_FIELD = "\u0413\u0440\u0443\u043f\u043f\u0430";
const ALLGOODS_SUBGROUP_FIELD = "\u041f\u043e\u0434\u0433\u0440\u0443\u043f\u043f\u0430";
const ALLGOODS_SORT_NAME_FIELD = "СортировкаПоНазве";
const ALLGOODS_SORT_PRICE_FIELD = "\u0421\u043e\u0440\u0442\u0438\u0440\u043e\u0432\u043a\u0430\u041f\u043e\u0426\u0435\u043d\u0435";
const ALLGOODS_INCLUDE_DESCRIPTION_FIELD = "\u0412\u043a\u043b\u044e\u0447\u0430\u0442\u044c\u041e\u043f\u0438\u0441\u0430\u043d\u0438\u0435";
const ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD = "\u0412\u043a\u043b\u044e\u0447\u0430\u0442\u044c\u0424\u043e\u0442\u043eBase64";
const ALLGOODS_INCLUDE_TOTAL_COUNT_FIELD = "\u0412\u043a\u043b\u044e\u0447\u0430\u0442\u044c\u041e\u0431\u0449\u0435\u0435\u041a\u043e\u043b\u0438\u0447\u0435\u0441\u0442\u0432\u043e";
// "\u0412\u043a\u043b\u044e\u0447\u0430\u0442\u044c\u0426\u0456\u043d\u0443\u0417\u0430\u043a\u0443\u043f" \u2014 1C omits cost/purchase price from allgoods responses
// unless explicitly asked for (see docs/1c/\u041f\u043e\u043b\u0443\u0447\u0438\u0442\u044c\u0422\u043e\u0432\u0430\u0440\u044b\u041f\u0430\u043a\u0435\u0442\u043e\u043c_\u043e\u043f\u0442\u0438\u043c\u0438\u0437\u0438\u0440\u043e\u0432\u0430\u043d\u043d\u0430\u044f.bsl).
// Only ever set this for admin-authenticated cost-price lookups.
const ALLGOODS_INCLUDE_COST_PRICE_FIELD = "\u0412\u043a\u043b\u044e\u0447\u0430\u0442\u044c\u0426\u0456\u043d\u0443\u0417\u0430\u043a\u0443\u043f";
const ALLGOODS_ONLY_WITH_PRICE_FIELD = "\u0422\u043e\u043b\u044c\u043a\u043e\u0421\u0426\u0435\u043d\u043e\u0439";
// Exact product codes, up to 50, in one allgoods call (1C module from 21.10).
const ALLGOODS_CODES_FIELD = "Коди";
const ALLGOODS_CODES_MAX = 50;
// An older 1C ignores Коди and answers with the unfiltered catalog.
let allgoodsCodesUnsupportedUntil = 0;
/** lookupFields for a lookup by 1C code only (no article/alt-article calls). */
export const CATALOG_CODE_LOOKUP_FIELDS = [ALLGOODS_CODE_FIELD];
const ALLGOODS_ONLY_WITHOUT_PRICE_FIELD = "\u0422\u043e\u043b\u044c\u043a\u043e\u0411\u0435\u0437\u0426\u0435\u043d\u044b"; // ТолькоБезЦены
// 1C reports it once ТолькоСЦеной means a sale price and ТолькоБезЦены exists.
const ALLGOODS_SALE_PRICE_FILTER_MODE = "sale_v1";
let allgoodsSupportsSalePriceFilter = false;
// An older 1C ignores ПрямаяСтраница with a price filter; don't ask it on
// every direct jump.
let pricedFirstDirectUnsupportedUntil = 0;
const PRICED_FIRST_DIRECT_RECHECK_MS = 1000 * 60 * 10;

const INFO_ARTICLE_FIELD = "\u041d\u043e\u043c\u0435\u0440\u041f\u043e\u041a\u0430\u0442\u0430\u043b\u043e\u0433\u0443";
const INFO_DESC_FIELDS = ["\u041e\u043f\u0438\u0441\u0430\u043d\u0438\u0435", "\u041e\u043f\u0438\u0441"];
const ALLGOODS_DESC_FIELDS = [
  "\u041e\u043f\u0438\u0441\u0430\u043d\u0438\u0435",
  "\u041e\u043f\u0438\u0441",
  "Description",
  "description",
  "\u041e\u043f\u0438\u0441\u0430\u043d\u0438\u0435\u041d\u043e\u043c\u0435\u043d\u043a\u043b\u0430\u0442\u0443\u0440\u044b",
  "\u041d\u043e\u043c\u0435\u043d\u043a\u043b\u0430\u0442\u0443\u0440\u0430\u041e\u043f\u0438\u0441\u0430\u043d\u0438\u0435",
  "\u0422\u0435\u043a\u0441\u0442\u041e\u043f\u0438\u0441\u0430\u043d\u0438\u044f",
];

const PRIVAT_URL =
  "https://api.privatbank.ua/p24api/pubinfo?json&exchange&coursid=5";
let cachedEuroRate = 50;
let lastEuroFetchAt = 0;
let euroRateRefreshPromise: Promise<number> | null = null;
const EURO_RATE_TTL_MS = 1000 * 60 * 30;
const EURO_RATE_REVALIDATE_SECONDS = Math.max(1, Math.floor(EURO_RATE_TTL_MS / 1000));

const maybeFixMojibake = (input: string) => {
  const value = input.trim();
  if (!value || !/(?:Р.|С.){2,}/.test(value)) return value;

  try {
    const decoded = Buffer.from(value, "latin1").toString("utf8").trim();
    if (!decoded) return value;

    const score = (sample: string) =>
      (sample.match(/[A-Za-zА-Яа-яІіЇїЄєҐґ0-9]/g) || []).length;

    return score(decoded) >= score(value) ? decoded : value;
  } catch {
    return value;
  }
};

const readFirstString = (
  source: Record<string, unknown>,
  keys: readonly string[],
  fallback = ""
) => {
  for (const key of keys) {
    const value = source?.[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return maybeFixMojibake(trimmed);
  }
  return fallback;
};

const readFirstNumber = (
  source: Record<string, unknown>,
  keys: readonly string[],
  fallback = Number.NaN
) => {
  for (const key of keys) {
    const value = source?.[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
      const cleaned = value
        .replace(/\s+/g, "")
        .replace(",", ".")
        .replace(/[^\d.+-]/g, "");
      const numberValue = Number(cleaned);
      if (Number.isFinite(numberValue)) return numberValue;
    }
    const numberValue = Number(value);
    if (Number.isFinite(numberValue)) return numberValue;
  }
  return fallback;
};

const hasAnyField = (source: Record<string, unknown>, keys: readonly string[]) =>
  keys.some((key) => Object.prototype.hasOwnProperty.call(source, key));

const readFirstBoolean = (
  source: Record<string, unknown>,
  keys: readonly string[],
  fallback = false
) => {
  for (const key of keys) {
    const value = source?.[key];
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (!normalized) continue;
      if (["true", "1", "yes", "y", "так", "да", "истина", "істина"].includes(normalized)) {
        return true;
      }
      if (["false", "0", "no", "n", "ні", "нет", "ложь", "хибність"].includes(normalized)) {
        return false;
      }
    }
  }
  return fallback;
};

const normalizeProduct = (raw: unknown): CatalogProduct => {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const code = readFirstString(record, CODE_FIELDS);
  const article = readFirstString(record, ARTICLE_FIELDS);
  const name = readFirstString(record, NAME_FIELDS) || code || article || "Товар";
  const producer = readFirstString(record, PRODUCER_FIELDS);
  const quantity = readFirstNumber(record, QTY_FIELDS, 0);
  const hasPriceField = hasAnyField(record, PRICE_FIELDS);
  const priceEuro = hasPriceField
    ? readFirstNumber(record, PRICE_FIELDS, Number.NaN)
    : Number.NaN;
  const rawCostPriceEuro = readFirstNumber(record, PURCHASE_PRICE_FIELDS, Number.NaN);
  const rawGroup = readFirstString(record, GROUP_FIELDS);
  const rawSubGroup = readFirstString(record, SUBGROUP_FIELDS);
  const rawCategory = readFirstString(record, CATEGORY_FIELDS);
  const shouldPromoteMissingCategory =
    !rawCategory &&
    rawGroup &&
    rawSubGroup &&
    rawGroup.toLocaleLowerCase("uk-UA") !== rawSubGroup.toLocaleLowerCase("uk-UA");
  const category = shouldPromoteMissingCategory ? rawGroup : rawCategory;
  const group = shouldPromoteMissingCategory ? rawSubGroup : rawGroup;
  const subGroup = shouldPromoteMissingCategory ? "" : rawSubGroup;
  const hasPhoto = readFirstBoolean(record, PHOTO_FIELDS, false);
  const hasPriceBool = readFirstBoolean(record, HAS_PRICE_FIELDS, undefined as unknown as boolean);
  const inStockBool = readFirstBoolean(record, IN_STOCK_FIELDS, undefined as unknown as boolean);
  const description = readDescriptionFromRecord(record) || undefined;
  const resolvedCode = code || article || readFirstString(record, ["ID", "Id"]) || name;
  const safeQty = Number.isFinite(quantity) ? quantity : 0;

  return {
    code: resolvedCode,
    gtin: productGtin(readFirstString(record, GTIN_FIELDS)),
    article,
    name,
    producer,
    quantity: safeQty,
    priceEuro: hasPriceField
      ? Number.isFinite(priceEuro) && priceEuro > 0
        ? priceEuro
        : null
      : undefined,
    costPriceEuro: Number.isFinite(rawCostPriceEuro) && rawCostPriceEuro > 0 ? rawCostPriceEuro : undefined,
    group,
    subGroup,
    category,
    hasPhoto,
    hasPrice: hasPriceBool === true ? true : (hasPriceField && Number.isFinite(priceEuro) && priceEuro > 0) ? true : hasPriceBool === false ? false : undefined,
    inStock: inStockBool === true ? true : inStockBool === false ? false : safeQty > 0 ? true : undefined,
    description,
  };
};

const parseItemsFromText = (payload: string) => {
  try {
    const parsed = JSON.parse(payload) as unknown;
    const records = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { items?: unknown[] })?.items)
      ? (parsed as { items: unknown[] }).items
      : [];

    return records.map(normalizeProduct);
  } catch {
    return [] as CatalogProduct[];
  }
};

const parseAllgoodsPayload = (payload: string) => {
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    if (parsed?.success === false || !Array.isArray(parsed?.items)) {
      throw new Error("Invalid catalog search response");
    }
    const records = Array.isArray(parsed?.items) ? parsed.items : [];
    // total_count = всі записи за фільтром; count = кількість на поточній сторінці
    const rawCount = Number(parsed?.total_count ?? parsed?.totalCount);
    const totalCount = Number.isFinite(rawCount) && rawCount >= 0 ? Math.floor(rawCount) : null;
    const nextCursor = [
      parsed?.next_cursor,
      parsed?.nextCursor,
      parsed?.cursor,
      parsed?.[ALLGOODS_CURSOR_FIELD],
    ].find((value) => typeof value === "string" && value.trim()) as string | undefined;
    const rawHasMore = parsed?.has_more ?? parsed?.hasMore;
    const hasMore = rawHasMore === undefined || rawHasMore === null
      ? Boolean(nextCursor && records.length > 0)
      : rawHasMore === true || rawHasMore === 1 || rawHasMore === "true" || rawHasMore === "1";

    return {
      items: records.map(normalizeProduct),
      directOffset: parsed.pagination_mode === "offset_v1" && typeof parsed.offset === "number" ? parsed.offset : undefined,
      // "name_v1" once 1C applies СортировкаПоНазве itself.
      sortMode: typeof parsed.sort_mode === "string" ? parsed.sort_mode : "",
      priceFilterMode: typeof parsed.price_filter === "string" ? parsed.price_filter : "",
      hasMore,
      nextCursor: typeof nextCursor === "string" ? nextCursor.trim() : "",
      totalCount,
    };
  } catch {
    throw new Error("Catalog returned an invalid response");
  }
};

const deriveAllgoodsFallbackCursor = (items: CatalogProduct[]) => {
  if (!Array.isArray(items) || items.length === 0) return "";

  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    const code = (item?.code || "").trim();
    if (code) return code;

    const article = (item?.article || "").trim();
    if (article) return article;
  }

  return "";
};

const isExactCatalogLookupMatch = (
  item: CatalogProduct | null | undefined,
  lookupValue: string
) => {
  const target = normalizeFacetValue(lookupValue);
  if (!item || !target) return false;

  return (
    normalizeFacetValue(item.code) === target ||
    normalizeFacetValue(item.article) === target
  );
};

// 1C's own product codes: "00-00000466", or "РТ-00001873" for products
// created on the site.
const ONEC_CODE_SHAPE = /^(?:\d{2}|[А-ЯҐЄІЇ]{2})-\d{8}$/u;

const fetchAllgoodsResponsesByExactLookup = async (
  lookupValue: string,
  options?: {
    limit?: number;
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
    cacheTtlMs?: number;
    includeDescription?: boolean;
    includeCostPrice?: boolean;
    lookupFields?: string[];
  }
): Promise<Awaited<ReturnType<typeof oneCRequest>>[]> => {
  const normalized = (lookupValue || "").trim();
  if (!normalized) return [] as Awaited<ReturnType<typeof oneCRequest>>[];

  const limit =
    Number.isFinite(options?.limit) && (options?.limit || 0) > 0
      ? Math.min(Math.floor(options?.limit as number), 24)
      : 8;

  // Same ВключатьЦінуЗакуп flag the batched price-details lookup sends —
  // without it here too, the per-key fallback below always comes back with
  // ЦінаПрод but no cost price, even for admin callers that asked for one.
  // Every 1C code has ONEC_CODE_SHAPE (all 6 388 public products checked
  // 20.11), so a token of any other shape is only ever a catalog number: asking
  // 1C to match it as a code was a guaranteed-empty call — about a third of the
  // ~23k daily allgoods requests on a 1C that serves 4 at a time.
  const lookupFields =
    options?.lookupFields && options.lookupFields.length > 0
      ? options.lookupFields
      : ONEC_CODE_SHAPE.test(normalized)
        ? [ALLGOODS_CODE_FIELD, ALLGOODS_ARTICLE_FIELD, ALLGOODS_ARTICLE_ALT_FIELD]
        : [ALLGOODS_ARTICLE_FIELD, ALLGOODS_ARTICLE_ALT_FIELD];
  // A 1C code is asked as a code first; the two catalog-number queries only
  // follow when that names no such product. Their answers are returned
  // together, so confirmCatalogProductsMissing still sees all three.
  if (!options?.lookupFields?.length && ONEC_CODE_SHAPE.test(normalized)) {
    const byCode = await fetchAllgoodsResponsesByExactLookup(normalized, {
      ...options,
      lookupFields: [ALLGOODS_CODE_FIELD],
    });
    const target = normalizeFacetValue(normalized);
    const found = byCode.some((response) =>
      parseAllgoodsPayload(response.text).items.some((item) => normalizeFacetValue(item.code) === target)
    );
    if (found) return byCode;
    const byArticle = await fetchAllgoodsResponsesByExactLookup(normalized, {
      ...options,
      lookupFields: [ALLGOODS_ARTICLE_FIELD, ALLGOODS_ARTICLE_ALT_FIELD],
    });
    return [...byCode, ...byArticle];
  }
  const requestBodies: Array<Record<string, unknown>> = lookupFields.map((field) => ({
    [ALLGOODS_LIMIT_FIELD]: limit,
    [field]: normalized,
    [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: options?.includeDescription === true,
    ...(options?.includeCostPrice === true
      ? { [ALLGOODS_INCLUDE_COST_PRICE_FIELD]: true }
      : {}),
  }));

  // Deduplicate request bodies before sending, then fire all in parallel
  const uniqueBodies = requestBodies.filter(
    (body, i, arr) =>
      arr.findIndex((b) => JSON.stringify(b) === JSON.stringify(body)) === i
  );

  const responses = await Promise.allSettled(
    uniqueBodies.map((body) =>
      oneCRequest("allgoods", {
        method: "POST",
        body,
        timeoutMs: options?.timeoutMs,
        retries: options?.retries ?? 0,
        retryDelayMs: options?.retryDelayMs ?? 100,
        cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 3,
        cacheKey: JSON.stringify({
          endpoint: "allgoods",
          body,
          timeoutMs: options?.timeoutMs ?? null,
          retries: options?.retries ?? 0,
          retryDelayMs: options?.retryDelayMs ?? 100,
        }),
      })
    )
  );

  return responses.flatMap((result) => {
    if (result.status === "rejected") return [];
    const response = result.value;
    return response && response.status >= 200 && response.status < 300
      ? [response]
      : [];
  });
};

/**
 * True only when 1C answered every exact code/article lookup for every token
 * and none of them names a product — "no such product", as opposed to "1C was
 * too slow to say". Each token is looked up by code and both article fields.
 */
export const confirmCatalogProductsMissing = async (
  tokens: string[],
  options?: { timeoutMs?: number }
) => {
  const unique = Array.from(new Set(tokens.map((token) => token.trim()).filter(Boolean)));
  if (unique.length === 0) return false;
  // fetchAllgoodsResponsesByExactLookup asks by code only for code-shaped tokens.
  const expectedAnswersFor = (token: string) =>
    new Set(
      ONEC_CODE_SHAPE.test(token)
        ? [ALLGOODS_CODE_FIELD, ALLGOODS_ARTICLE_FIELD, ALLGOODS_ARTICLE_ALT_FIELD]
        : [ALLGOODS_ARTICLE_FIELD, ALLGOODS_ARTICLE_ALT_FIELD]
    ).size;

  const missing = await Promise.all(
    unique.map(async (token) => {
      const responses = await fetchAllgoodsResponsesByExactLookup(token, {
        timeoutMs: options?.timeoutMs ?? 3000,
        cacheTtlMs: 1000 * 30,
      }).catch(() => []);
      if (responses.length < expectedAnswersFor(token)) return false;
      const target = normalizeFacetValue(token);
      return !responses.some((response) =>
        parseAllgoodsPayload(response.text).items.some(
          (item) => normalizeFacetValue(item.code) === target || normalizeFacetValue(item.article) === target
        )
      );
    })
  );
  return missing.every(Boolean);
};

const fetchAllgoodsProductsByExactLookup = async (
  lookupValue: string,
  options?: {
    limit?: number;
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
    cacheTtlMs?: number;
    includeDescription?: boolean;
    includeCostPrice?: boolean;
    lookupFields?: string[];
  }
) => {
  const normalized = (lookupValue || "").trim();
  if (!normalized) return [] as CatalogProduct[];

  const limit =
    Number.isFinite(options?.limit) && (options?.limit || 0) > 0
      ? Math.min(Math.floor(options?.limit as number), 24)
      : 8;
  const target = normalizeFacetValue(normalized);
  const merged: CatalogProduct[] = [];
  const seenProducts = new Set<string>();
  const responses = await fetchAllgoodsResponsesByExactLookup(normalized, options);

  for (const response of responses) {

    const parsed = parseAllgoodsPayload(response.text).items;
    for (const item of parsed) {
      const codeKey = normalizeFacetValue(item.code);
      const articleKey = normalizeFacetValue(item.article);
      const matches =
        (target && codeKey === target) ||
        (target && articleKey === target) ||
        (target && articleKey.includes(target));
      if (!matches) continue;

      const dedupeKey = codeKey || articleKey || `${item.name}:${item.producer}`;
      if (!dedupeKey || seenProducts.has(dedupeKey)) continue;
      seenProducts.add(dedupeKey);
      merged.push(item);
    }
  }

  return merged.slice(0, limit);
};

export const fetchAllgoodsProductsByNameQuery = async (
  query: string,
  options?: {
    limit?: number;
    page?: number;
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
    cacheTtlMs?: number;
  }
) => {
  const normalizedQuery = (query || "").replace(/\s+/g, " ").trim();
  if (!normalizedQuery) return [] as CatalogProduct[];

  return fetchAllgoodsProductsPage({
    page:
      Number.isFinite(options?.page) && (options?.page || 0) > 0
        ? Math.floor(options?.page as number)
        : 1,
    limit:
      Number.isFinite(options?.limit) && (options?.limit || 0) > 0
        ? Math.min(Math.floor(options?.limit as number), 60)
        : 48,
    body: {
      [ALLGOODS_NAME_FIELD]: normalizedQuery,
      [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: false,
    },
    timeoutMs: options?.timeoutMs,
    retries: options?.retries ?? 0,
    retryDelayMs: options?.retryDelayMs ?? 100,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 5,
  }).catch(() => []);
};

export const fetchExactCatalogProductByLookup = async (
  lookupValue: string,
  options?: {
    limit?: number;
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
    cacheTtlMs?: number;
    includeDescription?: boolean;
    includeCostPrice?: boolean;
    lookupFields?: string[];
  }
) => {
  const normalized = safeDecode(lookupValue || "").trim();
  if (!normalized) return null;

  const exactMatches = await fetchAllgoodsProductsByExactLookup(normalized, {
    limit: options?.limit,
    timeoutMs: options?.timeoutMs,
    retries: options?.retries ?? 0,
    retryDelayMs: options?.retryDelayMs ?? 100,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 30,
    includeDescription: options?.includeDescription,
    includeCostPrice: options?.includeCostPrice,
    lookupFields: options?.lookupFields,
  }).catch(() => []);

  return exactMatches.find((item) => isExactCatalogLookupMatch(item, normalized)) ?? null;
};

/** True once a 1C answer showed it ignores Коди (an older module). */
export const isAllgoodsCodesBatchUnsupported = () => Date.now() < allgoodsCodesUnsupportedUntil;

/**
 * Products by exact 1C code in one request (catalog-live's card refresh).
 * Null when 1C cannot answer this way — the request failed or the module
 * predates Коди — so the caller falls back to one lookup per code.
 */
export const fetchCatalogProductsByCodes = async (
  codes: string[],
  options?: { timeoutMs?: number; cacheTtlMs?: number; includeCostPrice?: boolean }
): Promise<Map<string, CatalogProduct> | null> => {
  const requested = [...new Set(codes.map((code) => code.trim()).filter(Boolean))].sort();
  if (requested.length === 0) return new Map();
  if (requested.length > ALLGOODS_CODES_MAX || Date.now() < allgoodsCodesUnsupportedUntil) return null;

  const body = {
    [ALLGOODS_CODES_FIELD]: requested,
    [ALLGOODS_LIMIT_FIELD]: requested.length,
    [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: false,
    [ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD]: false,
    // Admin reads only (catalog import preview); never set on public paths.
    ...(options?.includeCostPrice === true ? { [ALLGOODS_INCLUDE_COST_PRICE_FIELD]: true } : {}),
  };
  const response = await oneCRequest("allgoods", {
    method: "POST",
    body,
    timeoutMs: options?.timeoutMs,
    retries: 0,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 30,
    cacheKey: JSON.stringify({ endpoint: "allgoods", body }),
  });
  if (response.status < 200 || response.status >= 300) return null;

  const wanted = new Set(requested.map((code) => code.toLowerCase()));
  const found = new Map<string, CatalogProduct>();
  for (const item of parseAllgoodsPayload(response.text).items) {
    const key = item.code.trim().toLowerCase();
    if (!wanted.has(key)) {
      // A product nobody asked for: this 1C does not know Коди yet.
      allgoodsCodesUnsupportedUntil = Date.now() + 1000 * 60 * 10;
      return null;
    }
    found.set(key, item);
  }
  return found;
};

/**
 * Descriptions by exact 1C code in one request: the catalog asks once for all
 * the cards on screen instead of three lookups per card. Null when 1C cannot
 * answer this way; a code absent from the map has no description in allgoods.
 */
export const fetchProductDescriptionsByCodes = async (
  codes: string[],
  options?: { timeoutMs?: number; cacheTtlMs?: number }
): Promise<Map<string, string> | null> => {
  const unique = [...new Set(codes.map((code) => code.trim()).filter(Boolean))].sort();
  if (unique.length === 0) return new Map();
  if (unique.length > ALLGOODS_CODES_MAX) return null;

  // Cards already in the fresh snapshot carry their allgoods description;
  // only the rest (new products, a cold or just-edited snapshot) go to 1C.
  const fromSnapshot = new Map<string, string>();
  const requested: string[] = [];
  for (const code of unique) {
    const product = getFreshSnapshotProduct(code);
    if (!product) requested.push(code);
    else if (product.description?.trim()) fromSnapshot.set(code.toLowerCase(), product.description.trim());
  }
  if (requested.length === 0) return fromSnapshot;
  if (Date.now() < allgoodsCodesUnsupportedUntil) return null;

  const body = {
    [ALLGOODS_CODES_FIELD]: requested,
    [ALLGOODS_LIMIT_FIELD]: requested.length,
    [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: true,
    [ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD]: false,
  };
  const response = await oneCRequest("allgoods", {
    method: "POST",
    body,
    timeoutMs: options?.timeoutMs,
    retries: 0,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 5,
    cacheKey: JSON.stringify({ endpoint: "allgoods", body }),
  });
  if (response.status < 200 || response.status >= 300) return null;

  let records: unknown[];
  try {
    const parsed = JSON.parse(response.text) as { success?: unknown; items?: unknown };
    if (parsed?.success === false || !Array.isArray(parsed?.items)) return null;
    records = parsed.items;
  } catch {
    return null;
  }

  const wanted = new Set(requested.map((code) => code.toLowerCase()));
  const found = new Map<string, string>(fromSnapshot);
  for (const entry of records) {
    const record = asRecord(entry);
    if (!record) continue;
    const key = readFirstString(record, CODE_FIELDS).trim().toLowerCase();
    if (!wanted.has(key)) {
      allgoodsCodesUnsupportedUntil = Date.now() + 1000 * 60 * 10;
      return null;
    }
    const description = readDescriptionFromRecord(record);
    if (description) found.set(key, description);
  }
  return found;
};

const extractResponseErrorDetails = (responseText: string) => {
  try {
    const parsed = JSON.parse(responseText) as { details?: unknown; error?: unknown };
    return typeof parsed?.details === "string"
      ? parsed.details
      : typeof parsed?.error === "string"
        ? parsed.error
        : "";
  } catch {
    return "";
  }
};

const LOCAL_NAME_CURSOR_PREFIX = "nl1:";
const PRICED_FIRST_CURSOR_PREFIX = "pf1:";
// Request fields that do not narrow the listing.
const PRICED_FIRST_NEUTRAL_FIELDS = new Set([
  ALLGOODS_INCLUDE_DESCRIPTION_FIELD,
  ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD,
  ALLGOODS_INCLUDE_COST_PRICE_FIELD,
  ALLGOODS_INCLUDE_TOTAL_COUNT_FIELD,
  ALLGOODS_LIMIT_FIELD,
]);
const LOCAL_NAME_SORT_TTL_MS = 1000 * 60 * 3;
// Each entry holds up to LOCAL_NAME_SORT_MAX_BATCHES pages of products
// (~1.2 MB measured on prod); 24 entries per module copy pinned ~28 MB.
const LOCAL_NAME_SORT_MAX_ENTRIES = 8;
const LOCAL_NAME_SORT_MAX_BATCHES = 24;
const localNameSortCache = new Map<string, { items: CatalogProduct[]; expiresAt: number }>();
// Request fields that shape the response rather than narrow the product set.
const LOCAL_NAME_SORT_NON_FACET_KEYS = new Set<string>([
  ALLGOODS_INCLUDE_DESCRIPTION_FIELD,
  ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD,
  ALLGOODS_INCLUDE_TOTAL_COUNT_FIELD,
  ALLGOODS_INCLUDE_COST_PRICE_FIELD,
  ALLGOODS_ONLY_IN_STOCK_FIELD,
  ALLGOODS_ONLY_WITH_PRICE_FIELD,
  ALLGOODS_LIMIT_FIELD,
  ALLGOODS_CURSOR_FIELD,
  ALLGOODS_SORT_NAME_FIELD,
  "ЦенаОт",
  "ЦенаДо",
  "selectedCars",
  "selectedCategories",
  "page",
  "Смещение",
  "НомерСтраницы",
]);

const fetchAllgoodsProductsPageDetailed = async (options: {
  directOffset?: number;
  page?: number;
  limit?: number;
  body?: Record<string, unknown>;
  cursor?: string | null;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
  pricedItemsOnly?: boolean;
  withPhotoOnly?: boolean;
  priceFrom?: number | null;
  priceTo?: number | null;
  /** Default browse order: products with a sale price before the rest. */
  pricedFirst?: boolean;
}): Promise<CatalogQueryPageResult> => {
  const page =
    Number.isFinite(options.page) && (options.page || 0) > 0
      ? Math.floor(options.page as number)
      : 1;
  const limit =
    Number.isFinite(options.limit) && (options.limit || 0) > 0
      ? Math.min(Math.floor(options.limit as number), 500)
      : 10;
  const requestBodyBase = { ...(options.body || {}) };
  const isPriceSorted =
    typeof requestBodyBase[ALLGOODS_SORT_PRICE_FIELD] === "string";
  const nameSortDirection = isPriceSorted ? "" : requestBodyBase[ALLGOODS_SORT_NAME_FIELD];
  const isNameSorted = nameSortDirection === "ASC" || nameSortDirection === "DESC";
  const requestedCursor =
    typeof options.cursor === "string" ? options.cursor.trim() : "";

  if (!Object.prototype.hasOwnProperty.call(requestBodyBase, ALLGOODS_INCLUDE_DESCRIPTION_FIELD)) {
    requestBodyBase[ALLGOODS_INCLUDE_DESCRIPTION_FIELD] = false;
  }
  // Explicitly disable base64 photo data — not needed for catalog listings.
  requestBodyBase[ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD] = false;

  if (options.pricedItemsOnly) {
    requestBodyBase[ALLGOODS_ONLY_WITH_PRICE_FIELD] = true;
  }
  if (options.withPhotoOnly) {
    requestBodyBase[ALLGOODS_ONLY_WITH_PHOTO_FIELD] = true;
  }
  if (typeof options.priceFrom === "number" && Number.isFinite(options.priceFrom)) {
    requestBodyBase["ЦенаОт"] = options.priceFrom;
  }
  if (typeof options.priceTo === "number" && Number.isFinite(options.priceTo)) {
    requestBodyBase["ЦенаДо"] = options.priceTo;
  }

  const hasSalePrice = (item: CatalogProduct) =>
    typeof item.priceEuro === "number" &&
    Number.isFinite(item.priceEuro) &&
    item.priceEuro > 0;
  const hasUsablePrice = (item: CatalogProduct) =>
    hasSalePrice(item) || item.hasPrice === true;

  // "З фото" is filtered by 1C through ТолькоЗФото; the local pass keeps
  // the listing correct on a 1C build that predates that parameter and
  // would otherwise silently ignore it.
  // Roughly a third of the catalog carries no picture, so a page filtered
  // locally would come back short and end the listing early. Ask 1C for more
  // rows than the page needs and slice back down after filtering. Once 1C
  // applies ТолькоЗФото itself this only over-reads by a few rows.
  const sourceLimit = options.withPhotoOnly ? Math.min(500, Math.ceil(limit / 0.6)) : limit;

  const filterPricedItems = (items: CatalogProduct[]) => {
    const priced = options.pricedItemsOnly ? items.filter(hasUsablePrice) : items;
    return options.withPhotoOnly ? priced.filter((item) => item.hasPhoto === true) : priced;
  };

  const sortPricedWindow = (items: CatalogProduct[]) => {
    const sortDirection = requestBodyBase[ALLGOODS_SORT_PRICE_FIELD];
    if (sortDirection !== "ASC" && sortDirection !== "DESC") return items;

    return [...items].sort((left, right) => {
      const leftHasPrice =
        typeof left.priceEuro === "number" && Number.isFinite(left.priceEuro);
      const rightHasPrice =
        typeof right.priceEuro === "number" && Number.isFinite(right.priceEuro);
      // Items with no price aren't "the most expensive" — treating a missing
      // price as +Infinity sorted them first under DESC (rightPrice - Infinity
      // is very negative). They must sort last regardless of direction.
      if (leftHasPrice !== rightHasPrice) {
        return leftHasPrice ? -1 : 1;
      }
      if (leftHasPrice && rightHasPrice && left.priceEuro !== right.priceEuro) {
        return sortDirection === "DESC"
          ? (right.priceEuro as number) - (left.priceEuro as number)
          : (left.priceEuro as number) - (right.priceEuro as number);
      }
      return (left.code || left.article || "").localeCompare(right.code || right.article || "");
    });
  };

  const requestAllgoodsPage = async (
    body: Record<string, unknown>,
    cacheTtlMsOverride?: number
  ) => {
    const cursorValue =
      typeof body[ALLGOODS_CURSOR_FIELD] === "string"
        ? body[ALLGOODS_CURSOR_FIELD].trim()
        : "";
    const requestBody = {
      ...body,
      // Backward-compatible: the current 1C function ignores this field;
      // the optimized function avoids a full COUNT on continuation pages.
      [ALLGOODS_INCLUDE_TOTAL_COUNT_FIELD]: !cursorValue,
    };
    const response = await oneCRequest("allgoods", {
      method: "POST",
      body: requestBody,
      timeoutMs: options.timeoutMs,
      retries: options.retries ?? 1,
      retryDelayMs: options.retryDelayMs ?? 250,
      cacheTtlMs: cacheTtlMsOverride ?? options.cacheTtlMs,
    });

    if (response.status < 200 || response.status >= 300) {
      const details = extractResponseErrorDetails(response.text);
      throw new Error(
        details
          ? `Catalog allgoods failed: ${response.status} ${details}`
          : `Catalog allgoods failed: ${response.status}`
      );
    }

    return parseAllgoodsPayload(response.text);
  };

  if (isNameSorted) {
    const local = await fetchLocallyNameSortedPage();
    if (local) return local;
  }

  if (
    options.pricedFirst === true &&
    !isPriceSorted &&
    !isNameSorted &&
    !options.pricedItemsOnly &&
    // The priced-first walk builds its own request bodies and item windows,
    // so it cannot run the "З фото" fallback filter; that listing takes the
    // ordinary cursor path below.
    !options.withPhotoOnly &&
    options.priceFrom == null &&
    options.priceTo == null &&
    (!requestedCursor || requestedCursor.startsWith(PRICED_FIRST_CURSOR_PREFIX))
  ) {
    return fetchPricedFirstPage();
  }

  if (options.directOffset !== undefined && !isPriceSorted) {
    const parsed = await requestAllgoodsPage({
      ...requestBodyBase,
      ПрямаяСтраница: true,
      Смещение: options.directOffset,
      [ALLGOODS_LIMIT_FIELD]: limit,
    }, 0);
    // Older installations silently ignore pagination parameters. Never show
    // their first page under the requested last-page number.
    if (parsed.directOffset !== options.directOffset) {
      throw new Error("DIRECT_PAGINATION_UNSUPPORTED");
    }
    return { ...parsed, items: parsed.items.slice(0, limit), cursorField: null };
  }

  if (isPriceSorted) {
    return fetchPriceSortedPage();
  }

  if (options.withPhotoOnly) {
    const skip = requestedCursor ? 0 : (page - 1) * limit;
    const accepted: CatalogProduct[] = [];
    let after = requestedCursor;
    let exhausted = false;
    for (let batch = 0; accepted.length <= skip + limit; batch++) {
      if (batch >= 200) throw new Error("Photo filter scan exceeded its page budget");
      const parsed = await requestAllgoodsPage({
        ...requestBodyBase, [ALLGOODS_LIMIT_FIELD]: Math.min(500, Math.max(64, sourceLimit)),
        ...(after ? { [ALLGOODS_CURSOR_FIELD]: after } : {}),
      });
      accepted.push(...filterPricedItems(parsed.items));
      const next = parsed.nextCursor || deriveAllgoodsFallbackCursor(parsed.items);
      if (!parsed.hasMore) { exhausted = true; break; }
      if (!next || next === after) throw new Error("CATALOG_PAGINATION_STALLED");
      after = next;
    }
    const items = accepted.slice(skip, skip + limit);
    const hasMore = accepted.length > skip + limit || !exhausted;
    // Resume after the last displayed product, not the end of an over-read
    // source batch. This also works when older 1C ignores ТолькоЗФото.
    return { items, hasMore, nextCursor: hasMore ? items.at(-1)?.code || "" : "",
      cursorField: null, totalCount: exhausted && !requestedCursor ? accepted.length : null };
  }

  if (requestedCursor) {
    let parsed = await requestAllgoodsPage({
      ...requestBodyBase,
      // 1C already performs its own one-row look-ahead (`Лимит + 1`) and
      // returns only `Лимит` items. Sending `limit + 1` here caused the API
      // cursor to advance past an item that was never returned to the client.
      [ALLGOODS_LIMIT_FIELD]: sourceLimit,
      [ALLGOODS_CURSOR_FIELD]: requestedCursor,
    });
    let items = filterPricedItems(parsed.items);
    let pageItems = items.slice(0, limit);

    // A transient empty 1C response for a "load more" cursor continuation
    // gets cached by oneCRequest under this exact request body (see
    // resolvedCacheKey in app/api/_lib/oneC.js) for the several-minute TTL
    // this route uses — so the naive "retry the same call" that used to
    // live here was retrying against its own just-cached empty result, not
    // against 1C. Force one real network attempt (cacheTtlMs: 0) before
    // trusting "zero items" as "reached the end of the catalog".
    if (pageItems.length === 0) {
      const freshParsed = await requestAllgoodsPage(
        {
          ...requestBodyBase,
          [ALLGOODS_LIMIT_FIELD]: sourceLimit,
          [ALLGOODS_CURSOR_FIELD]: requestedCursor,
        },
        0
      ).catch(() => null);
      if (freshParsed) {
        parsed = freshParsed;
        items = filterPricedItems(freshParsed.items);
        pageItems = items.slice(0, limit);
      }
    }

    // Some cursor values stay genuinely stuck even after a fresh, uncached
    // call — replaying the same listing from page 1 with 1C-derived cursors
    // (fetchAllgoodsPageByNumber below) reliably recovers the correct page
    // in that case, instead of the "Більше товарів" button just disappearing.
    if (pageItems.length === 0 && page > 1) {
      return fetchAllgoodsPageByNumber();
    }

    const resolvedCursor = parsed.nextCursor || deriveAllgoodsFallbackCursor(pageItems);
    const hasMore = parsed.hasMore || items.length > limit;
    return {
      items: pageItems,
      hasMore: pageItems.length === limit ? hasMore : false,
      nextCursor: pageItems.length === limit && hasMore ? resolvedCursor : "",
      cursorField: null,
      totalCount: parsed.totalCount,
    };
  }

  return fetchAllgoodsPageByNumber();

  // Price-sorted listing. 1C sorts by price itself but can't page that
  // order: in sorted mode it ignores both ПослеКода and Смещение and returns
  // no next_cursor, and ASC puts price-less items first. So:
  // - priced items: 1C-sorted windows bounded by ЦенаОт/ЦенаДо (inclusive)
  //   from the last emitted (price, code) — a keyset cursor built on price;
  // - then price-less items (unless the listing is priced-only or
  //   price-filtered), via the ordinary code-keyset scan.
  // Page N without a cursor walks forward in 500-row windows, not page by page.
  async function fetchPriceSortedPage(): Promise<CatalogQueryPageResult> {
    type SortState = { u: boolean; p: number | null; c: string };
    const CURSOR_PREFIX = "ps1:";
    const WINDOW = 500;
    const DIRECT_JUMP_MAX_REQUESTS = 8;
    const direction = requestBodyBase[ALLGOODS_SORT_PRICE_FIELD] === "DESC" ? "DESC" : "ASC";
    const userFrom = typeof requestBodyBase["ЦенаОт"] === "number" ? (requestBodyBase["ЦенаОт"] as number) : null;
    const userTo = typeof requestBodyBase["ЦенаДо"] === "number" ? (requestBodyBase["ЦенаДо"] as number) : null;
    const includeUnpriced = !options.pricedItemsOnly && userFrom === null && userTo === null;
    const priceOf = (item: CatalogProduct) =>
      typeof item.priceEuro === "number" && Number.isFinite(item.priceEuro) && item.priceEuro > 0
        ? item.priceEuro
        : null;
    const compareCodes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const isAfter = (item: CatalogProduct, state: SortState) => {
      if (state.p === null) return true;
      const price = priceOf(item) as number;
      if (price !== state.p) return direction === "ASC" ? price > state.p : price < state.p;
      return compareCodes(item.code || "", state.c) > 0;
    };
    const decode = (value: string): SortState | null => {
      if (!value.startsWith(CURSOR_PREFIX)) return null;
      try {
        const parsed = JSON.parse(value.slice(CURSOR_PREFIX.length)) as Partial<SortState>;
        return typeof parsed.u === "boolean" && typeof parsed.c === "string" &&
          (parsed.p === null || typeof parsed.p === "number")
          ? { u: parsed.u, p: parsed.p ?? null, c: parsed.c }
          : null;
      } catch {
        return null;
      }
    };
    const encode = (state: SortState) => CURSOR_PREFIX + JSON.stringify(state);

    const unsortedBody = () => {
      const body: Record<string, unknown> = { ...requestBodyBase };
      delete body[ALLGOODS_SORT_PRICE_FIELD];
      delete body[ALLGOODS_CURSOR_FIELD];
      return body;
    };
    // Counts come from cheap 1-row requests, cached like every other call.
    const [pricedTotal, allTotal] = await Promise.all([
      requestAllgoodsPage({ ...unsortedBody(), [ALLGOODS_ONLY_WITH_PRICE_FIELD]: true, [ALLGOODS_LIMIT_FIELD]: 1 })
        .then((parsed) => parsed.totalCount)
        .catch(() => null),
      includeUnpriced
        ? requestAllgoodsPage({ ...unsortedBody(), [ALLGOODS_LIMIT_FIELD]: 1 })
            .then((parsed) => parsed.totalCount)
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    const unpricedRemainExpected =
      includeUnpriced && (pricedTotal === null || allTotal === null || allTotal > pricedTotal);

    // Advances `count` items from `start`, keeping them only when `keep`.
    const advance = async (start: SortState, count: number, keep: boolean, maxRequests: number) => {
      const items: CatalogProduct[] = [];
      let state = start;
      let remaining = count;
      let requests = 0;
      let hasMore = true;

      while (remaining > 0 && !state.u && requests < maxRequests) {
        const body: Record<string, unknown> = {
          ...requestBodyBase,
          [ALLGOODS_ONLY_WITH_PRICE_FIELD]: true,
          [ALLGOODS_LIMIT_FIELD]: WINDOW,
        };
        delete body[ALLGOODS_CURSOR_FIELD];
        if (state.p !== null) {
          if (direction === "ASC") body["ЦенаОт"] = userFrom === null ? state.p : Math.max(userFrom, state.p);
          else body["ЦенаДо"] = userTo === null ? state.p : Math.min(userTo, state.p);
        }
        const parsed = await requestAllgoodsPage(body);
        requests += 1;
        const windowComplete = !parsed.hasMore;
        let ordered = sortPricedWindow(parsed.items.filter((item) => priceOf(item) !== null))
          .filter((item) => isAfter(item, state));
        if (!windowComplete && ordered.length) {
          // The window's last price level may continue past it; keep only
          // fully fetched levels (unless the window is a single level).
          const boundary = priceOf(ordered[ordered.length - 1]);
          const complete = ordered.filter((item) => priceOf(item) !== boundary);
          if (complete.length) ordered = complete;
        }
        if (!ordered.length) {
          if (!windowComplete) break;
          state = { u: true, p: null, c: "" };
          hasMore = unpricedRemainExpected;
          break;
        }
        const eligible = filterPricedItems(ordered);
        if (!eligible.length) {
          const last = ordered[ordered.length - 1];
          state = { u: false, p: priceOf(last), c: last.code || "" };
          if (windowComplete) { state = { u: true, p: null, c: "" }; hasMore = unpricedRemainExpected; }
          continue;
        }
        const taken = eligible.slice(0, remaining);
        if (keep) items.push(...taken);
        remaining -= taken.length;
        const last = taken[taken.length - 1];
        state = { u: false, p: priceOf(last), c: last.code || "" };
        if (taken.length === eligible.length && windowComplete) {
          state = { u: true, p: null, c: "" };
          hasMore = unpricedRemainExpected;
        }
      }

      while (remaining > 0 && state.u && includeUnpriced && requests < maxRequests) {
        const body: Record<string, unknown> = { ...unsortedBody(), [ALLGOODS_LIMIT_FIELD]: WINDOW };
        delete body[ALLGOODS_ONLY_WITH_PRICE_FIELD];
        if (state.c) body[ALLGOODS_CURSOR_FIELD] = state.c;
        const parsed = await requestAllgoodsPage(body);
        requests += 1;
        const unpriced = filterPricedItems(parsed.items).filter((item) => priceOf(item) === null);
        const taken = unpriced.slice(0, remaining);
        if (keep) items.push(...taken);
        remaining -= taken.length;
        if (taken.length < unpriced.length) {
          // Continue right after the last emitted code: later hits in this
          // batch must not be skipped.
          state = { u: true, p: null, c: taken[taken.length - 1].code || state.c };
          hasMore = true;
          break;
        }
        const batchEnd = parsed.nextCursor || deriveAllgoodsFallbackCursor(parsed.items);
        hasMore = parsed.hasMore && Boolean(batchEnd);
        if (!hasMore) break;
        state = { u: true, p: null, c: batchEnd };
      }

      if (state.u && !includeUnpriced) hasMore = false;
      return { items, state, remaining, hasMore: hasMore && (remaining === 0 || requests >= maxRequests) };
    };

    const totalCount = options.withPhotoOnly ? null : includeUnpriced ? allTotal : pricedTotal;
    const startState: SortState = { u: false, p: null, c: "" };
    let state = decode(requestedCursor) ?? startState;
    const targetPage =
      options.directOffset !== undefined ? Math.floor(options.directOffset / limit) + 1 : page;
    if (!decode(requestedCursor) && targetPage > 1) {
      // Skipping costs one 1C request per ~500 rows (this 1C has no working
      // offset paging). Past that budget a direct jump is reported as
      // unsupported, and the client falls back to cursor paging — the same
      // path every unsorted listing already uses.
      const skipped = await advance(startState, (targetPage - 1) * limit, false, DIRECT_JUMP_MAX_REQUESTS);
      if (skipped.remaining > 0 && skipped.hasMore) {
        throw new Error("DIRECT_PAGINATION_UNSUPPORTED");
      }
      if (!skipped.hasMore) {
        return { items: [], hasMore: false, nextCursor: "", cursorField: null, totalCount };
      }
      state = skipped.state;
    }

    const result = await advance(state, limit, true, 12);
    return {
      items: result.items,
      hasMore: result.hasMore,
      nextCursor: result.hasMore ? encode(result.state) : "",
      cursorField: null,
      totalCount,
      ...(options.directOffset !== undefined ? { directOffset: options.directOffset } : {}),
    };
  }

  // Default order: products with a sale price first, then the rest, each part
  // in 1C's own code order. 1C filters priced rows itself (ТолькоСЦеной; an
  // older module also counts a purchase-only price, so rows are re-checked
  // here). Without ТолькоБезЦены (price_filter "sale_v1") the second part
  // walks the unfiltered list and keeps the price-less rows. Cursor
  // "pf1:{u,c,s,w?,f?}": u — inside the price-less part, c — 1C's code cursor
  // of the current window, s — qualifying rows of that window already shown
  // (so consecutive pages reuse one cached window request), w — the window's
  // size (500 when absent), f — the price-less part is filtered by 1C,
  // a — the whole listing fits one plain window, which both parts split.
  async function fetchPricedFirstPage(): Promise<CatalogQueryPageResult> {
    type State = { u: boolean; c: string; s: number; w?: number; f?: boolean; a?: boolean };
    const WINDOW = 500;
    // The first window only has to fill the first page: 1C answers ~50 rows
    // in ~0.3s against ~0.7s for 500.
    const FIRST_WINDOW = Math.min(WINDOW, Math.max(48, limit * 2));
    const windowOf = (state: State) => state.w ?? WINDOW;
    const decode = (value: string): State | null => {
      if (!value.startsWith(PRICED_FIRST_CURSOR_PREFIX)) return null;
      try {
        const parsed = JSON.parse(value.slice(PRICED_FIRST_CURSOR_PREFIX.length)) as Partial<State>;
        const w = parsed.w === undefined ? WINDOW : parsed.w;
        return typeof parsed.u === "boolean" && typeof parsed.c === "string" &&
          typeof w === "number" && Number.isSafeInteger(w) && w >= 1 && w <= WINDOW &&
          typeof parsed.s === "number" && Number.isSafeInteger(parsed.s) && parsed.s >= 0 && parsed.s <= w
          ? {
              u: parsed.u, c: parsed.c, s: parsed.s,
              ...(w !== WINDOW ? { w } : {}),
              ...(parsed.u && parsed.f === true ? { f: true } : {}),
              ...(!parsed.u && parsed.a === true ? { a: true } : {}),
            }
          : null;
      } catch {
        return null;
      }
    };
    const encode = (state: State) => PRICED_FIRST_CURSOR_PREFIX + JSON.stringify(state);
    const baseBody = () => {
      const body: Record<string, unknown> = { ...requestBodyBase };
      delete body[ALLGOODS_CURSOR_FIELD];
      delete body[ALLGOODS_ONLY_WITH_PRICE_FIELD];
      delete body[ALLGOODS_ONLY_WITHOUT_PRICE_FIELD];
      return body;
    };
    const requestPageWithCursorRecovery = async (body: Record<string, unknown>) => {
      let parsed = await requestAllgoodsPage(body);
      if (parsed.items.length === 0 && parsed.hasMore) {
        parsed = await requestAllgoodsPage(body, 0);
      }

      const currentCursor =
        typeof body[ALLGOODS_CURSOR_FIELD] === "string"
          ? (body[ALLGOODS_CURSOR_FIELD] as string).trim()
          : "";
      const nextCursor = parsed.nextCursor || deriveAllgoodsFallbackCursor(parsed.items);
      if (parsed.hasMore && (!nextCursor || nextCursor === currentCursor)) {
        throw new Error("CATALOG_PAGINATION_STALLED");
      }
      if (parsed.priceFilterMode === ALLGOODS_SALE_PRICE_FILTER_MODE) {
        allgoodsSupportsSalePriceFilter = true;
      }

      return parsed;
    };
    const startOfUnpriced = (singleWindow = false): State =>
      allgoodsSupportsSalePriceFilter && !singleWindow ? { u: true, c: "", s: 0, f: true } : { u: true, c: "", s: 0 };

    // Advances `count` rows from `start`, keeping them only when `keep`.
    const advance = async (start: State, count: number, keep: boolean, maxRequests: number) => {
      const items: CatalogProduct[] = [];
      let state = start;
      let remaining = count;
      let requests = 0;
      let hasMore = true;

      while (remaining > 0 && !state.u && requests < maxRequests) {
        const parsed = await requestPageWithCursorRecovery({
          ...baseBody(),
          ...(state.a ? {} : { [ALLGOODS_ONLY_WITH_PRICE_FIELD]: true }),
          [ALLGOODS_LIMIT_FIELD]: windowOf(state),
          ...(state.c ? { [ALLGOODS_CURSOR_FIELD]: state.c } : {}),
        });
        requests += 1;
        const priced = parsed.items.filter(hasSalePrice).slice(state.s);
        const taken = priced.slice(0, remaining);
        if (keep) items.push(...taken);
        remaining -= taken.length;
        if (taken.length < priced.length) {
          state = { ...state, s: state.s + taken.length };
          break;
        }
        const end = parsed.nextCursor || deriveAllgoodsFallbackCursor(parsed.items);
        state = !parsed.hasMore || !end || end === state.c
          ? startOfUnpriced(state.a)
          : { u: false, c: end, s: 0 };
      }

      while (remaining > 0 && state.u && requests < maxRequests) {
        const parsed = await requestPageWithCursorRecovery({
          ...baseBody(),
          ...(state.f ? { [ALLGOODS_ONLY_WITHOUT_PRICE_FIELD]: true } : {}),
          [ALLGOODS_LIMIT_FIELD]: windowOf(state),
          ...(state.c ? { [ALLGOODS_CURSOR_FIELD]: state.c } : {}),
        });
        requests += 1;
        const unpriced = parsed.items.filter((item) => !hasSalePrice(item)).slice(state.s);
        const taken = unpriced.slice(0, remaining);
        if (keep) items.push(...taken);
        remaining -= taken.length;
        if (taken.length < unpriced.length) {
          state = { ...state, s: state.s + taken.length };
          break;
        }
        const end = parsed.nextCursor || deriveAllgoodsFallbackCursor(parsed.items);
        if (!parsed.hasMore || !end || end === state.c) {
          hasMore = false;
          break;
        }
        state = { u: true, c: end, s: 0, ...(state.f ? { f: true } : {}) };
      }

      return { items, state, remaining, hasMore: hasMore && (remaining === 0 || requests >= maxRequests) };
    };

    // A 1C module with ТолькоБезЦены opens any page of either part directly:
    // one ПрямаяСтраница request (two on the boundary page). Null when 1C
    // does not acknowledge the offset — the caller then skips windows.
    const fetchDirectPage = async (offset: number) => {
      const directRequest = async (filterField: string, directOffset: number, count: number) => {
        const parsed = await requestAllgoodsPage({
          ...baseBody(),
          [filterField]: true,
          ПрямаяСтраница: true,
          Смещение: directOffset,
          [ALLGOODS_LIMIT_FIELD]: count,
        });
        return parsed.directOffset === directOffset &&
          parsed.priceFilterMode === ALLGOODS_SALE_PRICE_FILTER_MODE &&
          typeof parsed.totalCount === "number"
          ? { ...parsed, totalCount: parsed.totalCount }
          : null;
      };
      if (pricedFirstDirectUnsupportedUntil > Date.now()) return null;
      const priced = await directRequest(ALLGOODS_ONLY_WITH_PRICE_FIELD, offset, limit);
      if (!priced) {
        pricedFirstDirectUnsupportedUntil = Date.now() + PRICED_FIRST_DIRECT_RECHECK_MS;
        return null;
      }
      allgoodsSupportsSalePriceFilter = true;
      const pricedItems = priced.items.filter(hasSalePrice).slice(0, limit);
      if (offset + pricedItems.length < priced.totalCount) {
        const last = deriveAllgoodsFallbackCursor(pricedItems);
        if (!last || pricedItems.length < limit) return null;
        return { items: pricedItems, hasMore: true, state: { u: false, c: last, s: 0 } as State };
      }

      const unpricedOffset = Math.max(0, offset - priced.totalCount);
      const missing = limit - pricedItems.length;
      // The page ends exactly on the last priced row.
      if (missing === 0) return { items: pricedItems, hasMore: true, state: startOfUnpriced() };
      const unpriced = await directRequest(ALLGOODS_ONLY_WITHOUT_PRICE_FIELD, unpricedOffset, missing);
      if (!unpriced) return null;
      const unpricedItems = unpriced.items.filter((item) => !hasSalePrice(item)).slice(0, missing);
      const hasMore = unpricedOffset + unpricedItems.length < unpriced.totalCount;
      const last = deriveAllgoodsFallbackCursor(unpricedItems);
      if (hasMore && !last) return null;
      return {
        items: [...pricedItems, ...unpricedItems],
        hasMore,
        state: last ? { u: true, c: last, s: 0, f: true } as State : startOfUnpriced(),
      };
    };

    const cursorState = decode(requestedCursor);
    let state: State = cursorState ?? { u: false, c: "", s: 0, w: FIRST_WINDOW };
    const targetPage =
      options.directOffset !== undefined ? Math.floor(options.directOffset / limit) + 1 : page;
    // The grand total, for the first page and direct jumps: a cheap 1-row
    // request, cached like every other call.
    const totalCountPromise = cursorState
      ? Promise.resolve<number | null | undefined>(undefined)
      : requestAllgoodsPage({ ...baseBody(), [ALLGOODS_LIMIT_FIELD]: 1 })
          .then((parsed) => parsed.totalCount)
          .catch(() => null);
    // A filtered listing (producer, group, search) is usually small, and the
    // current 1C answers ТолькоСЦеной with a filter in ~4.7s against ~1s for
    // the plain filtered list. When the whole listing fits one window, read it
    // once and split it here.
    const isFilteredListing = Object.keys(baseBody()).some(
      (key) => !PRICED_FIRST_NEUTRAL_FIELDS.has(key)
    );
    let singleWindow = false;
    if (!cursorState && isFilteredListing) {
      const total = await totalCountPromise;
      if (typeof total === "number" && total <= WINDOW) {
        singleWindow = true;
        state = { u: false, c: "", s: 0, a: true };
      }
    }
    const directOffsetField = options.directOffset !== undefined ? { directOffset: options.directOffset } : {};
    if (!cursorState && targetPage > 1) {
      const skipCount = (targetPage - 1) * limit;
      const direct = singleWindow ? null : await fetchDirectPage(skipCount).catch(() => null);
      if (direct) {
        return {
          items: direct.items,
          hasMore: direct.hasMore,
          nextCursor: direct.hasMore ? encode(direct.state) : "",
          cursorField: null,
          totalCount: await totalCountPromise,
          ...directOffsetField,
        };
      }
      // Skipping costs one 1C request per ~500 rows; past that budget the
      // client falls back to cursor paging, as for price-sorted listings.
      const skipped = await advance(singleWindow ? state : { u: false, c: "", s: 0 }, skipCount, false, 8);
      if (skipped.remaining > 0 && skipped.hasMore) {
        throw new Error("DIRECT_PAGINATION_UNSUPPORTED");
      }
      if (!skipped.hasMore) {
        return { items: [], hasMore: false, nextCursor: "", cursorField: null, totalCount: await totalCountPromise };
      }
      state = skipped.state;
    }

    const result = await advance(state, limit, true, 12);
    return {
      items: result.items,
      hasMore: result.hasMore,
      nextCursor: result.hasMore ? encode(result.state) : "",
      cursorField: null,
      totalCount: await totalCountPromise,
      ...directOffsetField,
    };
  }

  // Alphabetical order while 1C ignores СортировкаПоНазве (no sort_mode in
  // its answer): collect the whole filtered set, order it here and page it
  // with our own "nl1:<offset>" cursor. Returns null when 1C sorts itself.
  async function fetchLocallyNameSortedPage(): Promise<CatalogQueryPageResult | null> {
    const localCursor = requestedCursor.startsWith(LOCAL_NAME_CURSOR_PREFIX)
      ? Number(requestedCursor.slice(LOCAL_NAME_CURSOR_PREFIX.length))
      : null;
    // A cursor 1C issued means 1C already sorts this listing.
    if (requestedCursor && localCursor === null) return null;

    const unsortedBody = { ...requestBodyBase };
    delete unsortedBody[ALLGOODS_SORT_NAME_FIELD];
    const cacheKey = `${nameSortDirection}:${JSON.stringify(unsortedBody)}`;

    let sorted = localNameSortCache.get(cacheKey);
    if (!sorted || sorted.expiresAt <= Date.now()) {
      if (localCursor === null) {
        // The probe is the request this page needs anyway, so a 1C that
        // sorts by name costs no extra round trip.
        const direct = options.directOffset !== undefined;
        const probe = await requestAllgoodsPage(
          direct
            ? { ...requestBodyBase, ПрямаяСтраница: true, Смещение: options.directOffset, [ALLGOODS_LIMIT_FIELD]: limit }
            : { ...requestBodyBase, [ALLGOODS_LIMIT_FIELD]: limit },
          direct ? 0 : undefined
        );
        if (probe.sortMode === "name_v1" && !options.withPhotoOnly) {
          if (direct) {
            if (probe.directOffset !== options.directOffset) throw new Error("DIRECT_PAGINATION_UNSUPPORTED");
            return { ...probe, items: probe.items.slice(0, limit), cursorField: null };
          }
          if (page === 1) {
            return {
              items: filterPricedItems(probe.items).slice(0, limit),
              hasMore: probe.hasMore,
              nextCursor: probe.nextCursor,
              cursorField: null,
              totalCount: probe.totalCount,
            };
          }
          return null;
        }
      }
      const items = await collectForLocalNameSort(unsortedBody);
      items.sort((left, right) => compareProductNames(left, right, nameSortDirection === "DESC" ? -1 : 1));
      sorted = { items, expiresAt: Date.now() + LOCAL_NAME_SORT_TTL_MS };
      localNameSortCache.set(cacheKey, sorted);
      if (localNameSortCache.size > LOCAL_NAME_SORT_MAX_ENTRIES) {
        localNameSortCache.delete(localNameSortCache.keys().next().value as string);
      }
    }

    const offset = Math.max(
      0,
      options.directOffset ?? (localCursor !== null && Number.isFinite(localCursor) ? localCursor : (page - 1) * limit)
    );
    const pageItems = sorted.items.slice(offset, offset + limit);
    const hasMore = offset + limit < sorted.items.length;
    return {
      items: pageItems,
      hasMore,
      nextCursor: hasMore ? `${LOCAL_NAME_CURSOR_PREFIX}${offset + limit}` : "",
      cursorField: null,
      totalCount: sorted.items.length,
      ...(options.directOffset !== undefined ? { directOffset: options.directOffset } : {}),
    };
  }

  // The whole filtered set for local ordering. Without facets or search the
  // warm full-catalog snapshot already holds it; otherwise walk 1C in
  // 500-row pages (facet listings are a few hundred items).
  async function collectForLocalNameSort(body: Record<string, unknown>): Promise<CatalogProduct[]> {
    const facetKeys = Object.keys(body).filter((key) => !LOCAL_NAME_SORT_NON_FACET_KEYS.has(key));
    const hasFacet = facetKeys.some((key) => {
      const value = body[key];
      return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== "" && value !== false;
    });
    if (!hasFacet) {
      const { snapshot } = await getFullCatalogSnapshot();
      return snapshot.products.filter((item) => {
        if (body[ALLGOODS_ONLY_IN_STOCK_FIELD] === true && !(item.inStock || (item.quantity ?? 0) > 0)) return false;
        if (options.pricedItemsOnly && !hasUsablePrice(item)) return false;
        if (options.withPhotoOnly && item.hasPhoto !== true) return false;
        const price = typeof item.priceEuro === "number" && item.priceEuro > 0 ? item.priceEuro : null;
        if (typeof options.priceFrom === "number" && (price === null || price < options.priceFrom)) return false;
        if (typeof options.priceTo === "number" && (price === null || price > options.priceTo)) return false;
        return true;
      });
    }

    const collected: CatalogProduct[] = [];
    let cursor = "";
    for (let batch = 0; batch < LOCAL_NAME_SORT_MAX_BATCHES; batch += 1) {
      const parsed = await requestAllgoodsPage({
        ...body,
        [ALLGOODS_LIMIT_FIELD]: 500,
        ...(cursor ? { [ALLGOODS_CURSOR_FIELD]: cursor } : {}),
      });
      collected.push(...filterPricedItems(parsed.items));
      const next = parsed.nextCursor || deriveAllgoodsFallbackCursor(parsed.items);
      if (!parsed.hasMore || !next || next === cursor) break;
      cursor = next;
    }
    return collected;
  }

  async function fetchAllgoodsPageByNumber(): Promise<CatalogQueryPageResult> {
    let cursor = "";
    for (let currentPage = 1; currentPage <= page; currentPage += 1) {
      const body: Record<string, unknown> = {
        ...requestBodyBase,
        [ALLGOODS_LIMIT_FIELD]: sourceLimit,
      };
      if (cursor) {
        body[ALLGOODS_CURSOR_FIELD] = cursor;
      }

      const parsed = await requestAllgoodsPage(body);
      const items = filterPricedItems(parsed.items);
      const resolvedCursor = parsed.nextCursor || deriveAllgoodsFallbackCursor(parsed.items);
      if (currentPage === page) {
        const hasMoreFromWindow =
          isPriceSorted && !parsed.nextCursor && parsed.items.length >= limit;
        return {
          items: items.slice(0, limit),
          hasMore:
            parsed.hasMore || hasMoreFromWindow,
          nextCursor: resolvedCursor,
          totalCount: parsed.totalCount,
        };
      }

      if (!parsed.hasMore || !resolvedCursor) {
        return {
          items: [] as CatalogProduct[],
          hasMore: false,
          nextCursor: "",
          totalCount: parsed.totalCount,
        };
      }

      cursor = resolvedCursor;
    }

    return {
      items: [] as CatalogProduct[],
      hasMore: false,
      nextCursor: "",
      totalCount: null,
    };
  }
};

const fetchAllgoodsProductsPage = async (options: {
  page?: number;
  limit?: number;
  body?: Record<string, unknown>;
  cursor?: string | null;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
}) => (await fetchAllgoodsProductsPageDetailed(options)).items;

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
};

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const normalizeFacetValue = (value: string | null | undefined) =>
  maybeFixMojibake((value || "").replace(/\s+/g, " ").trim()).toLowerCase();

type CatalogHierarchyBranch = {
  group: string;
  subcategory?: string;
};

const productDedupeKey = (item: CatalogProduct) => {
  const code = normalizeFacetValue(item.code);
  const article = normalizeFacetValue(item.article);
  const producer = normalizeFacetValue(item.producer);
  const name = normalizeFacetValue(item.name);

  if (code) return producer ? `code:${code}|producer:${producer}` : `code:${code}`;
  if (article) return producer ? `article:${article}|producer:${producer}` : `article:${article}`;
  if (name) return producer ? `name:${name}|producer:${producer}` : `name:${name}`;
  return "";
};

const sameCatalogFacet = (left: string | null | undefined, right: string | null | undefined) =>
  normalizeFacetValue(left) === normalizeFacetValue(right);

const resolveHierarchyBranches = async (
  group: string,
  subcategory: string
): Promise<CatalogHierarchyBranch[]> => {
  const normalizedGroup = group.replace(/\s+/g, " ").trim();
  const normalizedSubcategory = subcategory.replace(/\s+/g, " ").trim();
  if (!normalizedGroup && !normalizedSubcategory) return [];

  const dataset = await getProductTreeDataset().catch(() => null);
  if (!dataset?.groups?.length) return [];

  const pushUnique = (branches: CatalogHierarchyBranch[], branch: CatalogHierarchyBranch) => {
    const key = `${normalizeFacetValue(branch.group)}|${normalizeFacetValue(branch.subcategory)}`;
    if (!branch.group || branches.some((entry) => `${normalizeFacetValue(entry.group)}|${normalizeFacetValue(entry.subcategory)}` === key)) {
      return;
    }
    branches.push(branch);
  };

  for (const root of dataset.groups) {
    if (normalizedGroup && sameCatalogFacet(root.label, normalizedGroup)) {
      if (!normalizedSubcategory) {
        const branches: CatalogHierarchyBranch[] = [];
        pushUnique(branches, { group: root.label });
        for (const subgroup of root.subgroups) {
          if (subgroup.children.length > 0) {
            for (const child of subgroup.children) {
              pushUnique(branches, { group: subgroup.label, subcategory: child.label });
            }
          } else {
            pushUnique(branches, { group: root.label, subcategory: subgroup.label });
          }
        }
        return branches;
      }

      const subgroup = root.subgroups.find((entry) =>
        sameCatalogFacet(entry.label, normalizedSubcategory)
      );
      if (subgroup) {
        // A promoted group can contain products both directly at the
        // category+group pair and in its child subgroups. Keep both branches:
        // omitting the direct pair made count-backed links empty for producers
        // whose products live at the two-level tier.
        const branches: CatalogHierarchyBranch[] = [];
        pushUnique(branches, {
          group: root.label,
          subcategory: subgroup.label,
        });
        // Some 1C trees collapse a child whose label repeats its parent and
        // therefore expose no `children` here, while allgoods still stores
        // real products under group=subgroup (for example a mix of direct
        // category→group items and group→same-named-subgroup items). Include
        // the group-level branch as well so hierarchy links return the same
        // combined set represented by their facet counters.
        pushUnique(branches, { group: subgroup.label });
        for (const child of subgroup.children) {
          pushUnique(branches, {
            group: subgroup.label,
            subcategory: child.label,
          });
        }
        return branches;
      }
    }

    const parentSubgroup = root.subgroups.find((entry) =>
      sameCatalogFacet(entry.label, normalizedGroup)
    );
    if (parentSubgroup && normalizedSubcategory) {
      const child = parentSubgroup.children.find((entry) =>
        sameCatalogFacet(entry.label, normalizedSubcategory)
      );
      if (child) return [{ group: parentSubgroup.label, subcategory: child.label }];
    }
  }

  return [];
};

const normalizeDescriptionText = (value: string) => {
  const normalized = maybeFixMojibake(value).replace(/\r\n?/g, "\n").trim();
  return normalized || null;
};

const readDescriptionFromRecord = (record: Record<string, unknown>, depth = 0): string | null => {
  if (depth > 4) return null;

  for (const key of ALLGOODS_DESC_FIELDS) {
    const value = record[key];
    if (typeof value !== "string") continue;
    const normalized = normalizeDescriptionText(value);
    if (normalized) return normalized;
  }

  for (const [key, value] of Object.entries(record)) {
    const normalizedKey = key.trim().toLowerCase();
    if (
      typeof value === "string" &&
      (normalizedKey.includes("\u043e\u043f\u0438\u0441") || normalizedKey.includes("desc"))
    ) {
      const normalized = normalizeDescriptionText(value);
      if (normalized) return normalized;
    }

    if (Array.isArray(value)) {
      for (const entry of value) {
        const nestedRecord = asRecord(entry);
        if (!nestedRecord) continue;
        const nestedDescription = readDescriptionFromRecord(nestedRecord, depth + 1);
        if (nestedDescription) return nestedDescription;
      }
      continue;
    }

    const nestedRecord = asRecord(value);
    if (!nestedRecord) continue;
    const nestedDescription = readDescriptionFromRecord(nestedRecord, depth + 1);
    if (nestedDescription) return nestedDescription;
  }

  return null;
};

const parseLoosePayloadText = (input: string): unknown => {
  let current: unknown = (input || "").trim();
  if (!current || current === '""') return null;

  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof current !== "string") return current;
    const trimmed = current.trim();
    if (!trimmed || trimmed === '""') return null;

    try {
      current = JSON.parse(trimmed) as unknown;
    } catch {
      return depth === 0 ? null : current;
    }
  }

  return current;
};

const buildCatalogPriceLookupMaps = (
  payload: unknown,
  lookupKeys?: readonly string[]
) => {
  const requested =
    Array.isArray(lookupKeys) && lookupKeys.length > 0
      ? new Set(
          lookupKeys
            .map((key) => normalizeFacetValue(key))
            .filter(Boolean)
        )
      : null;
  const prices = new Map<string, number>();
  const costPrices = new Map<string, number>();
  const promoPrices = new Map<string, number>();
  const matchedKeys = new Set<string>();
  const seenRecords = new WeakSet<Record<string, unknown>>();

  const addCandidate = (
    target: Map<string, number>,
    rawKey: string,
    price: number
  ) => {
    const normalizedKey = normalizeFacetValue(rawKey);
    if (!normalizedKey) return;
    if (requested && !requested.has(normalizedKey)) return;
    if (!target.has(normalizedKey)) {
      target.set(normalizedKey, price);
    }
  };

  const addProductCandidates = (record: Record<string, unknown>, product: CatalogProduct) => {
    const candidateKeys = [
      product.code,
      product.article,
      readFirstString(record, [PRICE_CODE_FIELD, ...CODE_FIELDS]),
      readFirstString(record, ARTICLE_FIELDS),
    ];
    for (const rawKey of candidateKeys) {
      const normalizedKey = normalizeFacetValue(rawKey);
      if (!normalizedKey) continue;
      if (!requested || requested.has(normalizedKey)) matchedKeys.add(normalizedKey);
    }

    if (
      typeof product.priceEuro === "number" &&
      Number.isFinite(product.priceEuro) &&
      product.priceEuro > 0
    ) {
      for (const key of candidateKeys) {
        addCandidate(prices, key, product.priceEuro);
      }
    }

    if (
      typeof product.costPriceEuro === "number" &&
      Number.isFinite(product.costPriceEuro) &&
      product.costPriceEuro > 0
    ) {
      for (const key of candidateKeys) {
        addCandidate(costPrices, key, product.costPriceEuro);
      }
    }

    const promoPriceEuro = readFirstNumber(record, PROMO_PRICE_FIELDS, Number.NaN);
    if (
      Number.isFinite(promoPriceEuro) &&
      promoPriceEuro > 0
    ) {
      for (const key of candidateKeys) {
        addCandidate(promoPrices, key, promoPriceEuro);
      }
    }
  };

  const visit = (value: unknown, depth = 0) => {
    if (depth > 6 || value == null) return;

    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    const record = asRecord(value);
    if (!record || seenRecords.has(record)) return;
    seenRecords.add(record);

    const product = normalizeProduct(record);
    addProductCandidates(record, product);

    for (const nested of Object.values(record)) {
      visit(nested, depth + 1);
    }
  };

  visit(payload);
  return { prices, costPrices, promoPrices, matchedKeys };
};

export const toPriceUah = (priceEuro: number | null, euroRate: number) => {
  if (typeof priceEuro !== "number" || !Number.isFinite(priceEuro) || priceEuro <= 0) {
    return null;
  }
  return Math.round(priceEuro * euroRate);
};

const enrichProductsWithAllgoodsPrices = async (
  items: CatalogProduct[],
  options?: {
    timeoutMs?: number;
    cacheTtlMs?: number;
    maxKeys?: number;
  }
) => {
  if (!Array.isArray(items) || items.length === 0) return items;

  const lookupKeys = Array.from(
    new Set(
      items
        .flatMap((item) => [item.article, item.code])
        .map((value) => normalizeFacetValue(value))
        .filter(Boolean)
    )
  ).slice(0, options?.maxKeys && options.maxKeys > 0 ? options.maxKeys : 120);

  if (lookupKeys.length === 0) return items;

  const lookupPrices = await fetchPriceEuroMapByLookupKeys(lookupKeys, {
    sourceTimeoutMs: options?.timeoutMs,
    sourceCacheTtlMs: options?.cacheTtlMs,
    timeoutMs: options?.timeoutMs,
    retries: 0,
    retryDelayMs: 120,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 5,
    includeDirectLookup: true,
    includePricesPost: false,
    directConcurrency: 6,
    maxKeys: lookupKeys.length,
  }).catch(() => ({} as Record<string, number>));

  if (Object.keys(lookupPrices).length === 0) return items;

  return items.map((item) => {
    if (
      typeof item.priceEuro === "number" &&
      Number.isFinite(item.priceEuro) &&
      item.priceEuro > 0
    ) {
      return item;
    }

    const articleKey = normalizeFacetValue(item.article);
    const codeKey = normalizeFacetValue(item.code);
    const resolvedPrice =
      (articleKey ? lookupPrices[articleKey] : undefined) ??
      (codeKey ? lookupPrices[codeKey] : undefined);

    if (typeof resolvedPrice !== "number" || !Number.isFinite(resolvedPrice) || resolvedPrice <= 0) {
      return item;
    }

    return {
      ...item,
      priceEuro: resolvedPrice,
    };
  });
};

export const fetchCatalogProductsPage = async (options: {
  page: number;
  limit?: number;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
  includePriceEnrichment?: boolean;
}) => {
  const page = Number.isFinite(options.page) && options.page > 0 ? options.page : 1;
  const limit = Number.isFinite(options.limit) && options.limit && options.limit > 0
    ? options.limit
    : 50;

  const body: Record<string, unknown> = {
    [PAGE_FIELD]: page,
    page,
    [OFFSET_FIELD]: (page - 1) * limit,
    [LIMIT_FIELD]: limit,
  };

  const response = await oneCRequest("getdata", {
    method: "POST",
    body,
    timeoutMs: options.timeoutMs,
    retries: options.retries ?? 1,
    retryDelayMs: options.retryDelayMs ?? 250,
    cacheTtlMs:
      options.cacheTtlMs ??
      (page === 1 ? 1000 * 20 : 1000 * 15),
  });

  if (response.status < 200 || response.status >= 300) return [];
  const parsedItems = parseItemsFromText(response.text);
  if (options.includePriceEnrichment === false) {
    return parsedItems;
  }

  return await enrichProductsWithAllgoodsPrices(parsedItems, {
    timeoutMs: options.timeoutMs,
    cacheTtlMs: options.cacheTtlMs,
    maxKeys: limit * 2,
  });
};

const fetchCatalogProductsByQueryInner = async (options: {
  vehicle?: VehicleSelection | null;
  directOffset?: number;
  page?: number;
  limit?: number;
  selectedCars?: string[];
  selectedCategories?: string[];
  searchQuery?: string;
  /** Preserve the user's slash choice through corrections and cursor paging. */
  articleQuery?: string;
  searchFilter?: CatalogSearchFilter;
  group?: string | null;
  subcategory?: string | null;
  producer?: string | null;
  sortOrder?: "none" | "asc" | "desc";
  // Alphabetical order (А→Я / Я→А). Ignored when sortOrder (price) is set.
  nameSort?: "none" | "asc" | "desc";
  cursor?: string | null;
  cursorField?: string | null;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
  includePriceEnrichment?: boolean;
  preferLegacySource?: boolean;
  forceAllgoodsSource?: boolean;
  includeDescription?: boolean;
  pricedItemsOnly?: boolean;
  withPhotoOnly?: boolean;
  priceFrom?: number | null;
  priceTo?: number | null;
  onlyInStock?: boolean;
  expandHierarchy?: boolean;
}): Promise<CatalogQueryPageResult> => {
  const page =
    Number.isFinite(options.page) && (options.page || 0) > 0
      ? Math.floor(options.page as number)
      : 1;
  const limit =
    Number.isFinite(options.limit) && (options.limit || 0) > 0
      ? Math.floor(options.limit as number)
      : 10;
  const selectedCars = Array.isArray(options.selectedCars)
    ? options.selectedCars.filter((value) => typeof value === "string")
    : [];
  const selectedCategories = Array.isArray(options.selectedCategories)
    ? options.selectedCategories.filter((value) => typeof value === "string")
    : [];
  const searchFilter = options.searchFilter || "all";
  const rawSearchQuery = (options.searchQuery || "").replace(/\s+/g, " ").trim();
  const searchQuery = rawSearchQuery.toLocaleLowerCase("uk-UA");
  const articleQuery = options.articleQuery ?? rawSearchQuery;
  const group = (options.group || "").trim();
  const subcategory = (options.subcategory || "").trim();
  const producer = (options.producer || "").trim();
  const sortOrder = options.sortOrder || "none";
  const nameSort = sortOrder === "none" ? options.nameSort || "none" : "none";
  // searchProductFields orders merged search hits itself, by price or name.
  const searchSort: SearchSortOrder =
    nameSort !== "none" ? (nameSort === "asc" ? "name_asc" : "name_desc") : sortOrder;
  const cursor = typeof options.cursor === "string" ? options.cursor.trim() : "";
  const forceAllgoodsSource = options.forceAllgoodsSource === true;
  const expandHierarchy = options.expandHierarchy === true;
  const compactSearchQuery = searchQuery.replace(/\s+/g, "");
  // A space inside a part number (e.g.
  // "AD 330248" typed or pasted with a space) must not disqualify this from
  // being recognized as an identifier search — only the digit/separator shape
  // of the compact form matters. A genuine multi-word name query like "трос
  // гальма" still correctly falls through: its compact form has no digits or
  // separators, so the regex below stays false regardless of the space.
  const looksLikeIdentifierSearch =
    Boolean(compactSearchQuery) && /\d|[-_/\\.]/.test(compactSearchQuery);
  const hasPriceRangeFilter =
    (typeof options.priceFrom === "number" && Number.isFinite(options.priceFrom) && options.priceFrom > 0) ||
    (typeof options.priceTo === "number" && Number.isFinite(options.priceTo) && options.priceTo > 0);
  const shouldPreferLegacyGetdata =
    sortOrder === "none" &&
    nameSort === "none" &&
    !cursor &&
    !forceAllgoodsSource &&
    !searchQuery &&
    !hasPriceRangeFilter &&
    (options.preferLegacySource === true || options.includePriceEnrichment !== true);
  const shouldEnrichInlinePrices = options.includePriceEnrichment === true;
  // allgoods is noticeably heavier on 1C. Use it only when cursor-based
  // continuation, explicit sorting, or price range filtering actually needs it.
  // selectedCars itself is never read inside the allgoods branch below (it's
  // a client-side facet, not a 1C query param here) — but the katalog car
  // picker always populates it alongside a description search in the same
  // click (see CarModifications.tsx's handleConfirm calling both onSelectCar
  // and onSelectDetails), so without the forceAllgoodsSource escape hatch,
  // car-driven description search silently fell through to legacy getdata,
  // which ignores the description field entirely and returns the whole
  // unfiltered catalog.
  const canUseAllgoods =
    (selectedCars.length === 0 || forceAllgoodsSource) && !shouldPreferLegacyGetdata;

  if (
    expandHierarchy &&
    selectedCategories.length === 0 &&
    (group || subcategory)
  ) {
    const branches = await resolveHierarchyBranches(group, subcategory);
    if (branches.length > 1 || (branches.length === 1 && (
      !sameCatalogFacet(branches[0].group, group) ||
      !sameCatalogFacet(branches[0].subcategory, subcategory)
    ))) {
      const start = (page - 1) * limit;
      const targetCount = start + limit + 1;
      // Each branch is read from its start up to the requested window,
      // following 1C's cursor past one page (allgoods caps a page at 500).
      // A fixed 240-per-branch cap used to end every branch there: a 710-
      // product subgroup listed and counted only 240.
      const BRANCH_PAGE = 500;
      const BRANCH_MAX_ITEMS = 3000;
      const wanted = Math.min(targetCount, BRANCH_MAX_ITEMS);
      const readBranch = async (branch: { group: string; subcategory?: string | null }) => {
        const items: CatalogProduct[] = [];
        let nextCursor: string | null = null;
        let cursorField: string | null = null;
        let totalCount: number | null = null;
        let hasMore = false;
        for (let step = 0; step < Math.ceil(BRANCH_MAX_ITEMS / BRANCH_PAGE); step += 1) {
          const result = await fetchCatalogProductsByQueryInner({
            ...options,
            page: 1,
            limit: Math.min(BRANCH_PAGE, Math.max(wanted - items.length, limit)),
            group: branch.group,
            subcategory: branch.subcategory || null,
            cursor: nextCursor,
            cursorField,
            expandHierarchy: false,
            forceAllgoodsSource: true,
            preferLegacySource: false,
          });
          if (step === 0 && typeof result.totalCount === "number") totalCount = result.totalCount;
          items.push(...result.items);
          hasMore = result.hasMore;
          if (!result.hasMore || !result.nextCursor || items.length >= wanted) break;
          nextCursor = result.nextCursor;
          cursorField = result.cursorField ?? null;
        }
        return { items, hasMore, nextCursor: "", cursorField: null, totalCount };
      };
      const branchResults = await Promise.all(
        branches.slice(0, 48).map((branch) =>
          readBranch(branch).catch(() => ({
            items: [] as CatalogProduct[],
            hasMore: false,
            nextCursor: "",
            cursorField: null,
            totalCount: null as number | null,
          }))
        )
      );
      // Exact total from 1C's per-branch totals. A group-only branch
      // ({group: G}) already holds the products of its G+subgroup branches,
      // so those are left out of the sum (they are deduplicated in the list).
      const usedBranches = branches.slice(0, 48);
      const coveredGroups = new Set(
        usedBranches.filter((branch) => !branch.subcategory).map((branch) => normalizeFacetValue(branch.group))
      );
      const countedResults = branchResults.filter((_, index) => {
        const branch = usedBranches[index];
        return !branch.subcategory || !coveredGroups.has(normalizeFacetValue(branch.group));
      });
      const branchTotal = countedResults.every((result) => typeof result.totalCount === "number")
        ? countedResults.reduce((sum, result) => sum + (result.totalCount as number), 0)
        : null;

      const seen = new Set<string>();
      const merged: CatalogProduct[] = [];
      let hasMoreSource = false;

      for (const result of branchResults) {
        hasMoreSource ||= result.hasMore;
        for (const item of result.items) {
          const key = productDedupeKey(item);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
        }
      }

      if (sortOrder === "asc" || sortOrder === "desc") {
        const direction = sortOrder === "asc" ? 1 : -1;
        merged.sort((left, right) => {
          const leftHasPrice =
            typeof left.priceEuro === "number" && Number.isFinite(left.priceEuro);
          const rightHasPrice =
            typeof right.priceEuro === "number" && Number.isFinite(right.priceEuro);
          // Items with no price must sort last regardless of direction — see
          // the matching fix in sortPricedWindow above for why +Infinity broke
          // this for DESC sorts.
          if (leftHasPrice !== rightHasPrice) {
            return leftHasPrice ? -1 : 1;
          }
          if (!leftHasPrice || !rightHasPrice) return 0;
          return ((left.priceEuro as number) - (right.priceEuro as number)) * direction;
        });
      } else if (nameSort !== "none") {
        merged.sort((left, right) => compareProductNames(left, right, nameSort === "asc" ? 1 : -1));
      }

      return {
        items: merged.slice(start, start + limit),
        hasMore: merged.length > start + limit || (merged.length >= start + limit && hasMoreSource),
        nextCursor: "",
        cursorField: null,
        totalCount: branchTotal,
      };
    }
  }

  const baseBody: Record<string, unknown> = {
    selectedCars,
    selectedCategories,
    [PAGE_FIELD]: page,
    page,
    [OFFSET_FIELD]: (page - 1) * limit,
    [LIMIT_FIELD]: limit,
  };

  const normalizeForFilter = (value: string) => value.replace(/\s+/g, " ").trim();
  const producerName = normalizeForFilter(
    producer || (searchFilter === "producer" ? searchQuery : "")
  );

  if (producerName) {
    for (const key of PRODUCER_FIELDS) baseBody[key] = producerName;
  }

  let primaryKeys: string[] | null = null;
  let fallbackKeys: string[] | null = null;
  // Most lookups use the compact spelling of the identifier. Keep the
  // punctuation intact so 1C can distinguish variants.
  let primaryQuery = searchQuery;
  let fallbackQuery = searchQuery;

  if (searchQuery) {
    if (searchFilter === "article" || (searchFilter === "all" && hasArticleSlash(articleQuery))) {
      primaryKeys = [...ARTICLE_FIELDS];
      primaryQuery = compactSearchQuery;
      if (hasArticleSlash(articleQuery) && searchQuery !== compactSearchQuery) {
        fallbackKeys = primaryKeys;
        fallbackQuery = searchQuery;
      }
    } else if (searchFilter === "name") {
      primaryKeys = [...NAME_FIELDS];
    } else if (searchFilter === "code") {
      primaryKeys = [...CODE_FIELDS];
      primaryQuery = compactSearchQuery;
    } else if (searchFilter === "producer") {
      primaryKeys = [...PRODUCER_FIELDS];
    } else if (searchFilter === "description") {
      primaryKeys = [...ALLGOODS_DESC_FIELDS];
    } else {
      primaryKeys = looksLikeIdentifierSearch
        ? [...ARTICLE_FIELDS, ...CODE_FIELDS]
        : [...NAME_FIELDS];
      fallbackKeys = looksLikeIdentifierSearch
        ? [...NAME_FIELDS]
        : [...ARTICLE_FIELDS, ...CODE_FIELDS];
      primaryQuery = looksLikeIdentifierSearch ? compactSearchQuery : searchQuery;
      // The name-field fallback isn't a genuine "search by product name"
      // attempt — names commonly embed cross-reference codes verbatim in
      // parentheses (e.g. "...(LIN321011/AD330143)"), so this is really
      // still an identifier lookup, just against a field that happens to
      // hold it as a substring. Those embedded codes never contain spaces
      // either, so this must stay compact in both directions: whether
      // fallback is the name field (identifier search primary) or the
      // article/code fields (name search primary), a spaced query would
      // fail to match the space-free text 1C actually stores.
      fallbackQuery = compactSearchQuery;
    }
  }

  const applySearchKeys = (
    body: Record<string, unknown>,
    keys: string[],
    value: string
  ) => {
    for (const key of keys) body[key] = value;
  };

  if (group && !subcategory) {
    for (const key of GROUP_FIELDS) baseBody[key] = group;
  } else if (subcategory) {
    for (const key of GROUP_FIELDS) baseBody[key] = group;
    for (const key of SUBGROUP_FIELDS) baseBody[key] = subcategory;
  } else if (selectedCategories.length > 0) {
    const picked = selectedCategories[0];
    for (const key of SUBGROUP_FIELDS) baseBody[key] = picked;
  }

  if (canUseAllgoods) {
    const allgoodsBaseBody: Record<string, unknown> = {};
    allgoodsBaseBody[ALLGOODS_INCLUDE_DESCRIPTION_FIELD] = options.includeDescription === true || searchFilter === "description" || searchFilter === "all";

    if (producerName) {
      allgoodsBaseBody[ALLGOODS_PRODUCER_FIELD] = producerName;
      // A selected producer is an exact facet; free-text producer search is
      // prefix-based. Old 1C versions ignore this marker and retain their
      // previous prefix behavior, so the rollout stays backward-compatible.
      if (!producer && searchFilter === "producer") {
        allgoodsBaseBody[ALLGOODS_PRODUCER_PREFIX_SEARCH_FIELD] = true;
      }
    }

    if (sortOrder === "asc") {
      allgoodsBaseBody[ALLGOODS_SORT_PRICE_FIELD] = "ASC";
    } else if (sortOrder === "desc") {
      allgoodsBaseBody[ALLGOODS_SORT_PRICE_FIELD] = "DESC";
    } else if (nameSort !== "none") {
      // 1C pages this order itself: next_cursor is {"name","code"} JSON.
      allgoodsBaseBody[ALLGOODS_SORT_NAME_FIELD] = nameSort === "asc" ? "ASC" : "DESC";
    }

    if (options.pricedItemsOnly) {
      allgoodsBaseBody[ALLGOODS_ONLY_WITH_PRICE_FIELD] = true;
    }
    if (typeof options.priceFrom === "number" && Number.isFinite(options.priceFrom)) {
      allgoodsBaseBody["ЦенаОт"] = options.priceFrom;
    }
    if (typeof options.priceTo === "number" && Number.isFinite(options.priceTo)) {
      allgoodsBaseBody["ЦенаДо"] = options.priceTo;
    }

    if (options.onlyInStock) {
      allgoodsBaseBody[ALLGOODS_ONLY_IN_STOCK_FIELD] = true;
    }

    if (options.withPhotoOnly) {
      allgoodsBaseBody[ALLGOODS_ONLY_WITH_PHOTO_FIELD] = true;
    }

    if (group && !subcategory) {
      allgoodsBaseBody[ALLGOODS_GROUP_FIELD] = group;
    } else if (subcategory) {
      if (group) allgoodsBaseBody[ALLGOODS_GROUP_FIELD] = group;
      allgoodsBaseBody[ALLGOODS_SUBGROUP_FIELD] = subcategory;
    } else if (selectedCategories.length > 0) {
      allgoodsBaseBody[ALLGOODS_SUBGROUP_FIELD] = selectedCategories[0];
    }

    const runAllgoods = async (searchKey?: string, queryOverride?: string) => {
      const body: Record<string, unknown> = { ...allgoodsBaseBody };
      const q = queryOverride ?? searchQuery;
      if (q && searchKey) {
        body[searchKey] = q;
      }
      return fetchAllgoodsProductsPageDetailed({
        page,
        limit,
        body,
        cursor,
        timeoutMs: options.timeoutMs,
        retries: options.retries,
        retryDelayMs: options.retryDelayMs,
        cacheTtlMs:
          options.cacheTtlMs ??
          (page === 1 ? 1000 * 20 : 1000 * 15),
        pricedItemsOnly: options.pricedItemsOnly,
        withPhotoOnly: options.withPhotoOnly,
        priceFrom: options.priceFrom,
        priceTo: options.priceTo,
        pricedFirst: !q,
      });
    };

    if (options.directOffset !== undefined) {
      // Search results need local matching and article filtering before
      // paging. Upstream offsets/counts describe the unfiltered set, so the
      // client must use the cursor-paged searchProductFields path instead.
      if (searchQuery) {
        throw new Error("DIRECT_PAGINATION_UNSUPPORTED");
      }
      const body = { ...allgoodsBaseBody };
      return fetchAllgoodsProductsPageDetailed({
        page, limit, body, directOffset: options.directOffset,
        timeoutMs: options.timeoutMs, retries: 0, cacheTtlMs: options.cacheTtlMs,
        pricedItemsOnly: options.pricedItemsOnly, withPhotoOnly: options.withPhotoOnly,
        priceFrom: options.priceFrom, priceTo: options.priceTo,
        pricedFirst: !searchQuery,
      });
    }

    try {
      if (searchQuery) {
        const fieldKeys: Record<SearchField, string> = {
          name: ALLGOODS_NAME_FIELD, article: ALLGOODS_ARTICLE_FIELD,
          code: ALLGOODS_CODE_FIELD, producer: ALLGOODS_PRODUCER_FIELD,
          description: ALLGOODS_DESC_FIELDS[0],
        };
        const fields = searchFieldsForQuery(searchFilter, articleQuery);
        const runSearchPage = (after: string) => searchProductFields<CatalogProduct>({
          query: searchQuery, articleQuery, fields, limit, cursor: after, sort: searchSort,
          matches: options.vehicle ? item => matchesVehicleFitment(item.description, options.vehicle!) : undefined,
          fetchPage: (field, sourceCursor, batchLimit, lookup) => {
            const body = { ...allgoodsBaseBody, [fieldKeys[field]]: lookup };
            // 1C can't page a price-sorted search (no next_cursor, cursor
            // ignored); searchProductFields sorts the unsorted matches itself.
            delete body[ALLGOODS_SORT_PRICE_FIELD];
            delete body[ALLGOODS_SORT_NAME_FIELD];
            if (field === "producer") {
              if (producer) {
                if (!producer.toLowerCase().includes(searchQuery.toLowerCase())) {
                  return Promise.resolve({ items: [], hasMore: false, nextCursor: "" });
                }
                body[ALLGOODS_PRODUCER_FIELD] = producer;
              } else body[ALLGOODS_PRODUCER_PREFIX_SEARCH_FIELD] = true;
            }
            return fetchAllgoodsProductsPageDetailed({
              page: 1, limit: batchLimit, body, cursor: sourceCursor,
              timeoutMs: options.timeoutMs, retries: options.retries,
              retryDelayMs: options.retryDelayMs, cacheTtlMs: options.cacheTtlMs,
              pricedItemsOnly: options.pricedItemsOnly, withPhotoOnly: options.withPhotoOnly,
        priceFrom: options.priceFrom, priceTo: options.priceTo,
            });
          },
        });
        let result = await runSearchPage(cursor);
        if (!cursor) {
          for (let currentPage = 1; currentPage < page; currentPage++) {
            if (!result.hasMore) return { items: [], hasMore: false, nextCursor: "", cursorField: "search" };
            result = await runSearchPage(result.nextCursor);
          }
        }
        return { ...result, cursorField: "search" };
      }

      const pageResult = await runAllgoods();
      if (sortOrder !== "none" && page > 1 && !cursor && !pageResult.items.length) {
        throw new Error("allgoods empty sorted page fallback");
      }
      return { ...pageResult, cursorField: null };
    } catch (err) {
      // Price constraints and ordering are implemented only by allgoods.
      // Falling through to legacy getdata after a transient allgoods failure
      // returns a fast-looking but unsorted/unfiltered page, which is worse than
      // retrying the correct source (and previously broke ASC intermittently).
      if (
        err instanceof Error &&
        err.message === "CATALOG_PAGINATION_STALLED"
      ) {
        throw err;
      }
      if (
        forceAllgoodsSource ||
        options.includeDescription === true ||
        sortOrder !== "none" ||
        nameSort !== "none" ||
        options.pricedItemsOnly === true ||
        options.priceFrom != null ||
        options.priceTo != null
      ) {
        throw err;
      }
      if (searchQuery) {
        // For text searches, never fall through to legacy getdata.
        // getdata ignores unknown search fields and returns the full catalog.
        throw err;
      }
      // No search query — safe to fall back to legacy getdata for browsing.
      void err;
    }
  }

  const makeBody = (keys: string[] | null, queryOverride?: string) => {
    const body = { ...baseBody };
    const q = queryOverride ?? searchQuery;
    if (q && keys) {
      applySearchKeys(body, keys, q);
    }
    if (
      options.onlyInStock &&
      !Object.prototype.hasOwnProperty.call(body, ALLGOODS_ONLY_IN_STOCK_FIELD)
    ) {
      body[ALLGOODS_ONLY_IN_STOCK_FIELD] = true;
    }
    return body;
  };

  // getdata (legacy car-filtered / no-search browse source) does not support
  // real pagination: neither НомерСтраницы (page) nor Смещение (offset)
  // affect its response — confirmed empirically that requesting offset=8 or
  // offset=16 returns byte-identical results to offset=0. Лимит (limit) IS
  // respected, though. Work around the missing offset support the same way
  // price-sorted allgoods pagination already does: always fetch one large,
  // page-independent batch (dropping the page/offset fields so every page's
  // request body — and therefore its oneCRequest cache key — is identical)
  // and slice the requested page's window out of it locally. Page 2+ then
  // comes from cache instead of a wasted repeat round-trip to 1C.
  // getdata has no price support at all — neither ЦенаОт/ЦенаДо nor
  // ТолькоСЦеной do anything (unlike allgoods), so a car-filtered query
  // with a price constraint silently returned unfiltered results. Apply the
  // same constraints locally against the batch instead.
  const matchesPriceOptions = (item: CatalogProduct) => {
    const hasUsablePrice =
      (typeof item.priceEuro === "number" && Number.isFinite(item.priceEuro) && item.priceEuro > 0) ||
      item.hasPrice === true;
    if (options.pricedItemsOnly && !hasUsablePrice) return false;
    if (options.withPhotoOnly && item.hasPhoto !== true) return false;

    const hasPriceBound =
      (typeof options.priceFrom === "number" && Number.isFinite(options.priceFrom)) ||
      (typeof options.priceTo === "number" && Number.isFinite(options.priceTo));
    if (!hasPriceBound) return true;

    const price =
      typeof item.priceEuro === "number" && Number.isFinite(item.priceEuro) ? item.priceEuro : null;
    if (price === null) return false;
    if (typeof options.priceFrom === "number" && Number.isFinite(options.priceFrom) && price < options.priceFrom) {
      return false;
    }
    if (typeof options.priceTo === "number" && Number.isFinite(options.priceTo) && price > options.priceTo) {
      return false;
    }
    return true;
  };

  const GETDATA_BATCH_LIMIT = 240; // up to 20 pages of ITEMS_PER_PAGE=12
  const windowStart = (page - 1) * limit;
  const loadBatch = async (keys: string[] | null, queryOverride?: string) => {
    const batchLimit = Math.max(GETDATA_BATCH_LIMIT, windowStart + limit);
    const body = makeBody(keys, queryOverride);
    delete body[PAGE_FIELD];
    delete body[OFFSET_FIELD];
    body[LIMIT_FIELD] = batchLimit;

    const response = await oneCRequest("getdata", {
      method: "POST",
      body,
      timeoutMs: options.timeoutMs,
      retries: options.retries ?? 1,
      retryDelayMs: options.retryDelayMs ?? 250,
      cacheTtlMs:
        options.cacheTtlMs ??
        (page === 1 ? 1000 * 20 : 1000 * 15),
    });

    if (response.status < 200 || response.status >= 300) {
      let details = "";
      try {
        const parsed = JSON.parse(response.text) as { details?: unknown; error?: unknown };
        details =
          typeof parsed?.details === "string"
            ? parsed.details
            : typeof parsed?.error === "string"
              ? parsed.error
              : "";
      } catch {}

      throw new Error(
        details
          ? `Catalog getdata failed: ${response.status} ${details}`
          : `Catalog getdata failed: ${response.status}`
      );
    }
    return parseItemsFromText(response.text);
  };

  const pageBatch = async (matchedItems: CatalogProduct[]) => {
    const pageItems = matchedItems.slice(windowStart, windowStart + limit);
    const items = shouldEnrichInlinePrices
      ? await enrichProductsWithAllgoodsPrices(pageItems, {
          timeoutMs: options.timeoutMs,
          cacheTtlMs:
            options.cacheTtlMs ??
            (page === 1 ? 1000 * 20 : 1000 * 15),
          maxKeys: limit,
        })
      : pageItems;
    return {
      items,
      hasMore: matchedItems.length > windowStart + limit,
      nextCursor: "",
      cursorField: null,
    };
  };

  if (hasArticleSlash(articleQuery) && canExpandSearchAnalogs(searchFilter, articleQuery)) {
    const batches = await Promise.all([
      loadBatch(primaryKeys, primaryQuery),
      loadBatch([...NAME_FIELDS], compactSearchQuery),
      ...(fallbackKeys ? [loadBatch(fallbackKeys, fallbackQuery)] : []),
    ]);
    const unique = new Map(batches.flat().map(item => [item.code, item]));
    const matches = await matchSlashArticles([...unique.values()], articleQuery, lookup => loadBatch([...ARTICLE_FIELDS], lookup));
    return pageBatch(matches.filter(matchesPriceOptions));
  }

  const runRequest = async (keys: string[] | null, queryOverride?: string) => {
    const batchItems = await loadBatch(keys, queryOverride);
    const fields = searchFieldsForQuery(searchFilter, articleQuery);
    return pageBatch(batchItems.filter((item) =>
      (!searchQuery || fields.some(field => matchesSearchField(item, searchQuery, field, articleQuery))) &&
      matchesPriceOptions(item)
    ));
  };

  // Run primary and fallback in parallel to eliminate sequential latency
  const [primaryResult, fallbackResult] = await Promise.allSettled([
    runRequest(primaryKeys, primaryQuery),
    fallbackKeys ? runRequest(fallbackKeys, fallbackQuery) : Promise.resolve(null),
  ]);

  const primary =
    primaryResult.status === "fulfilled" ? primaryResult.value : null;
  if (primary && primary.items.length > 0) return primary;

  const fallback =
    fallbackResult.status === "fulfilled" ? fallbackResult.value : null;
  if (fallback && fallback.items.length > 0) return fallback;

  return (
    primary ?? fallback ?? { items: [], hasMore: false, nextCursor: "", cursorField: null }
  );
};

export const fetchCatalogProductsByQuery: typeof fetchCatalogProductsByQueryInner = async (
  options
) => {
  if (options.withPhotoOnly) options = { ...options, forceAllgoodsSource: true };
  const vehicle = readVehicleSelection(options.vehicle);
  if (vehicle) {
    if (options.directOffset !== undefined) throw new Error("DIRECT_PAGINATION_UNSUPPORTED");
    const typed = options.searchQuery?.trim() || "";
    const query = typed || vehicleModelQuery(vehicle);
    if (!query) return { items: [], hasMore: false, nextCursor: "", totalCount: 0 };
    const continuation = decodeSearchCursor(options.cursor || "");
    const result = await fetchCatalogProductsByQueryInner({
      ...options, vehicle, selectedCars: [], searchQuery: query,
      searchFilter: typed ? options.searchFilter : "description",
      articleQuery: options.articleQuery ?? options.searchQuery ?? "",
      cursor: continuation?.cursor ?? options.cursor,
      forceAllgoodsSource: true, includeDescription: true, preferLegacySource: false,
    });
    return { ...result, nextCursor: encodeSearchCursor(query, result.nextCursor) };
  }
  if (options.directOffset !== undefined) {
    // Multi-car / expanded hierarchy are assembled from multiple independent
    // streams and cannot share a single offset without an upstream union.
    if (options.withPhotoOnly || (options.selectedCars?.length || 0) > 0 || options.expandHierarchy || (options.selectedCategories?.length || 0) > 1) {
      throw new Error("DIRECT_PAGINATION_UNSUPPORTED");
    }
    return fetchCatalogProductsByQueryInner({ ...options, forceAllgoodsSource: true });
  }
  const originalQuery = (options.searchQuery || "").replace(/\s+/g, " ").trim();
  const articleQuery = options.articleQuery ?? originalQuery;
  const continuation = decodeSearchCursor(options.cursor || "");
  const resolvedOptions = continuation
    ? { ...options, articleQuery, searchQuery: hasArticleSlash(articleQuery) ? articleQuery : continuation.query, cursor: continuation.cursor }
    : { ...options, articleQuery };
  const result = await fetchCatalogProductsByQueryInner(resolvedOptions);
  const wrapSearchResult = (value: CatalogQueryPageResult, query: string): CatalogQueryPageResult => ({
    ...value,
    nextCursor: encodeSearchCursor(query, value.nextCursor),
    ...(query !== originalQuery ? { correctedQuery: query } : {}),
  });
  if (originalQuery) {
    if (hasArticleSlash(articleQuery)) return wrapSearchResult(result, originalQuery);
    if (continuation) return wrapSearchResult(result, continuation.query);
    const firstPage = !options.cursor && (!options.page || options.page === 1);
    // A couple of accidental hits ("ask" inside "MASTER" while typing "філ" in
    // the English layout) used to block the layout correction entirely.
    const weakLiteral =
      firstPage && !result.hasMore && result.items.length > 0 && result.items.length <= WEAK_LITERAL_HITS;
    const layoutCandidates = weakLiteral ? layoutAlternatives(originalQuery) : [];
    if (layoutCandidates.length) {
      const corrected = await fetchCatalogProductsByQueryInner({ ...options, articleQuery, searchQuery: layoutCandidates[0] })
        .catch(() => null);
      if (corrected && corrected.items.length > result.items.length) {
        return wrapSearchResult(corrected, layoutCandidates[0]);
      }
    }
    if (!result.items.length && firstPage) {
      // Recover misspelled words, but never drop a part-number suffix.
      const vocabulary = getSearchVocabulary();
      const spelling = vocabulary ? correctSearchSpelling(originalQuery, vocabulary) : null;
      const alternatives = [
        ...stemVariants(originalQuery).slice(0, 1),
        ...searchAlternatives(originalQuery),
        ...(spelling ? [spelling] : []),
      ];
      // Start alternatives together, but return the preferred correction as
      // soon as it succeeds instead of waiting for unrelated slower variants.
      const pendingAttempts = alternatives.map((searchQuery) =>
        fetchCatalogProductsByQueryInner({ ...options, articleQuery, searchQuery }).then(
          (value) => ({ status: "fulfilled" as const, value }),
          (reason: unknown) => ({ status: "rejected" as const, reason })
        )
      );
      const attempts: Awaited<(typeof pendingAttempts)[number]>[] = [];
      for (let i = 0; i < pendingAttempts.length; i++) {
        const attempt = await pendingAttempts[i];
        attempts.push(attempt);
        if (attempt.status === "fulfilled" && attempt.value.items.length) {
          return wrapSearchResult(attempt.value, alternatives[i]);
        }
      }
      // The literal query itself answered (with nothing). One failed or
      // timed-out alternative must not turn that into an error; only report
      // 1C trouble when every alternative failed.
      const failed = attempts.find((attempt) => attempt.status === "rejected");
      if (failed?.status === "rejected" && attempts.every((attempt) => attempt.status === "rejected")) {
        throw failed.reason;
      }
    }
    return wrapSearchResult(result, originalQuery);
  }

  // An empty leaf is a valid result. Dropping the subcategory would show
  // other parts while the active filter still names the selected leaf.
  return result;
};

export const fetchCatalogProductsByFacet = async (options: {
  group?: string;
  subGroup?: string;
  producer?: string;
  page?: number;
  limit?: number;
}) => {
  const page = Number.isFinite(options.page) && options.page && options.page > 0
    ? options.page
    : 1;
  const limit = Number.isFinite(options.limit) && options.limit && options.limit > 0
    ? options.limit
    : 24;
  const group = (options.group || "").trim();
  const subGroup = (options.subGroup || "").trim();
  const producer = (options.producer || "").trim();

  const body: Record<string, unknown> = {
    [PAGE_FIELD]: page,
    page,
    [OFFSET_FIELD]: (page - 1) * limit,
    [LIMIT_FIELD]: limit,
  };

  if (producer) {
    for (const key of PRODUCER_FIELDS) body[key] = producer;
  }

  if (group && !subGroup) {
    for (const key of GROUP_FIELDS) body[key] = group;
  } else if (subGroup) {
    for (const key of GROUP_FIELDS) body[key] = group;
    for (const key of SUBGROUP_FIELDS) body[key] = subGroup;
  }

  const allgoodsBody: Record<string, unknown> = {};
  if (producer) {
    allgoodsBody[ALLGOODS_PRODUCER_FIELD] = producer;
  }
  if (group && !subGroup) {
    allgoodsBody[ALLGOODS_GROUP_FIELD] = group;
  } else if (subGroup) {
    if (group) allgoodsBody[ALLGOODS_GROUP_FIELD] = group;
    allgoodsBody[ALLGOODS_SUBGROUP_FIELD] = subGroup;
  }

  try {
    return await fetchAllgoodsProductsPage({
      page,
      limit,
      body: allgoodsBody,
      retries: 1,
      retryDelayMs: 200,
      cacheTtlMs: 1000 * 60 * 3,
    });
  } catch {
    // Fall back to the legacy getdata source below.
  }

  const response = await oneCRequest("getdata", {
    method: "POST",
    body,
    retries: 1,
    retryDelayMs: 200,
    cacheTtlMs: 1000 * 60 * 3,
  });

  if (response.status < 200 || response.status >= 300) return [];
  return parseItemsFromText(response.text);
};

export const findCatalogProductByCode = async (
  inputCode: string,
  options?: {
    lookupLimit?: number;
    fallbackPages?: number;
    pageSize?: number;
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
    cacheTtlMs?: number;
    exactOnly?: boolean;
  }
) => {
  const normalizedInput = safeDecode(inputCode || "").trim();
  const targetCode = normalizedInput.toLowerCase();
  if (!normalizedInput) return null;
  const lookupLimit =
    Number.isFinite(options?.lookupLimit) && (options?.lookupLimit || 0) > 0
      ? Math.floor(options?.lookupLimit as number)
      : 50;
  const fallbackPages =
    Number.isFinite(options?.fallbackPages) && (options?.fallbackPages || 0) > 0
      ? Math.floor(options?.fallbackPages as number)
      : 8;
  const pageSize =
    Number.isFinite(options?.pageSize) && (options?.pageSize || 0) > 0
      ? Math.floor(options?.pageSize as number)
      : 80;

  const enrichLookupCandidate = async (candidate: CatalogProduct | null) => {
    if (!candidate) return null;
    if (
      typeof candidate.priceEuro === "number" &&
      Number.isFinite(candidate.priceEuro) &&
      candidate.priceEuro > 0
    ) {
      return candidate;
    }

    // This enrichment is a best-effort bonus, not required for a valid
    // result (falls back to the unenriched candidate below either way) — so
    // it must never consume the caller's full lookup budget. Passing
    // options.timeoutMs straight through used to let it run up to 820ms,
    // on top of whatever the initial candidate search already took. Callers
    // with a tighter outer timeout (e.g. the product page's 480ms) would
    // then time out the whole lookup specifically for priceless products,
    // which never hit this branch's fast-path return above and always paid
    // this cost — surfacing as "product not found" only when there's no
    // price. Capping it short keeps that cost bounded regardless of what
    // timeout budget the caller passed in for the outer search.
    const enriched = await enrichProductsWithAllgoodsPrices([candidate], {
      timeoutMs: Math.min(options?.timeoutMs ?? 250, 250),
      cacheTtlMs: options?.cacheTtlMs ?? 1000 * 30,
      maxKeys: 2,
    }).catch(() => [candidate]);

    return enriched[0] || candidate;
  };

  const allgoodsExact = await fetchAllgoodsProductsByExactLookup(normalizedInput, {
    limit: Math.min(lookupLimit, 8),
    timeoutMs: options?.timeoutMs,
    retries: 0,
    retryDelayMs: options?.retryDelayMs ?? 100,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 30,
  }).catch(() => []);

  if (allgoodsExact.length > 0) {
    const exact = allgoodsExact.find((item) => item.code.trim().toLowerCase() === targetCode);
    if (exact) return exact;
    const byArticle = allgoodsExact.find(
      (item) => item.article.trim().toLowerCase() === targetCode
    );
    if (byArticle) return byArticle;
    // Never fall back to allgoodsExact[0]: a near match is another product,
    // and its photo/code then showed under the requested one.
    if (options?.exactOnly) return null;
  }

  // Fast path: query getdata by code aliases.
  const lookupBody: Record<string, unknown> = {
    [PAGE_FIELD]: 1,
    page: 1,
    [OFFSET_FIELD]: 0,
    [LIMIT_FIELD]: lookupLimit,
  };
  for (const key of CODE_FIELDS) lookupBody[key] = normalizedInput;

  const lookupResponse = await oneCRequest("getdata", {
    method: "POST",
    body: lookupBody,
    timeoutMs: options?.timeoutMs,
    retries: options?.retries ?? 1,
    retryDelayMs: options?.retryDelayMs ?? 250,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 30,
  });

  if (lookupResponse.status >= 200 && lookupResponse.status < 300) {
    const candidates = parseItemsFromText(lookupResponse.text);
    const exact = candidates.find((item) => item.code.trim().toLowerCase() === targetCode);
    if (exact) return enrichLookupCandidate(exact);

    const byArticle = candidates.find(
      (item) => item.article.trim().toLowerCase() === targetCode
    );
    if (byArticle) return enrichLookupCandidate(byArticle);
    // No candidates[0] fallback: when 1C ignores the search key it answers
    // with the first catalog page, and its first product (the Adriauto
    // AD030213 cable) replaced edited/new products on their product page.
  }

  if (options?.exactOnly) {
    return null;
  }

  // Fallback: scan first pages in case backend ignores search fields.
  for (let page = 1; page <= fallbackPages; page += 1) {
    const batch = await fetchCatalogProductsPage({
      page,
      limit: pageSize,
      timeoutMs: options?.timeoutMs,
      retries: options?.retries ?? 1,
      retryDelayMs: options?.retryDelayMs ?? 200,
      cacheTtlMs: options?.cacheTtlMs ?? 1000 * 20,
      includePriceEnrichment: false,
    });
    if (batch.length === 0) break;

    const exact = batch.find((item) => item.code.trim().toLowerCase() === targetCode);
    if (exact) return exact;

    const byArticle = batch.find((item) => item.article.trim().toLowerCase() === targetCode);
    if (byArticle) return byArticle;
  }

  return null;
};

interface OneCLookupOptions {
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
}

// 1C's `prices` answers {"Коды": [...]} with every price in one query (module
// loaded after 31.10.2026). An older module replies "Не передан Код"; that is
// remembered and the per-key path below is used, as before.
let pricesBatchSupported: boolean | null = null;

const fetchPriceEuroBatch = async (
  keys: string[],
  options?: OneCLookupOptions
): Promise<Map<string, number> | null> => {
  if (pricesBatchSupported === false || keys.length === 0) return null;
  const sortedKeys = [...keys].sort();
  const response = await oneCRequest("prices", {
    method: "POST",
    body: { Коды: sortedKeys },
    timeoutMs: options?.timeoutMs,
    retries: 0,
    retryDelayMs: options?.retryDelayMs ?? 200,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 3,
    cacheKey: JSON.stringify({ endpoint: "prices-batch", keys: sortedKeys }),
  });
  if (response.status < 200 || response.status >= 300) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(response.text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!Array.isArray(parsed.items)) {
    if (typeof parsed.error === "string" && /Код/i.test(parsed.error)) pricesBatchSupported = false;
    return null;
  }

  pricesBatchSupported = true;
  const prices = new Map<string, number>();
  for (const entry of parsed.items) {
    const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const key = typeof record?.["Код"] === "string" ? normalizeFacetValue(record["Код"] as string) : "";
    const price = record ? readFirstNumber(record, PRICE_FIELDS, Number.NaN) : Number.NaN;
    if (key && Number.isFinite(price) && price > 0) prices.set(key, price);
  }
  return prices;
};

export const fetchPriceEuro = async (
  codeOrArticle: string,
  options?: OneCLookupOptions & { skipPricesPost?: boolean }
) => {
  const normalized = (codeOrArticle || "").trim();
  if (!normalized) return null;
  const timeoutMs = options?.timeoutMs;
  const retries = options?.retries ?? 1;
  const retryDelayMs = options?.retryDelayMs ?? 200;
  const cacheTtlMs = options?.cacheTtlMs ?? 1000 * 60 * 3;

  const exactProduct = await fetchExactCatalogProductByLookup(normalized, {
    limit: 2,
    timeoutMs,
    retries,
    retryDelayMs,
    cacheTtlMs,
  }).catch(() => null);
  const exactPrice =
    exactProduct &&
    typeof exactProduct.priceEuro === "number" &&
    Number.isFinite(exactProduct.priceEuro) &&
    exactProduct.priceEuro > 0
      ? exactProduct.priceEuro
      : null;

  if (exactPrice != null) {
    return exactPrice;
  }
  if (options?.skipPricesPost) return null;

  const response = await oneCRequest("prices", {
    method: "POST",
    body: { [PRICE_CODE_FIELD]: normalized },
    timeoutMs,
    retries,
    retryDelayMs,
    cacheTtlMs,
    cacheKey: JSON.stringify({
      endpoint: "prices",
      code: normalized,
      timeoutMs: timeoutMs ?? null,
      retries,
      retryDelayMs,
    }),
  });

  if (response.status < 200 || response.status >= 300) return null;

  try {
    const parsed = JSON.parse(response.text) as Record<string, unknown>;
    const price = readFirstNumber(parsed, PRICE_FIELDS, Number.NaN);
    if (!Number.isFinite(price) || price <= 0) return null;
    return price;
  } catch {
    return null;
  }
};

export const fetchPriceEuroMapByLookupKeys = async (
  lookupKeys: string[],
  options?: OneCLookupOptions & {
    sourceTimeoutMs?: number;
    sourceCacheTtlMs?: number;
    includeDirectLookup?: boolean;
    includePricesPost?: boolean;
    directConcurrency?: number;
    maxKeys?: number;
  }
) => {
  const maxKeys =
    Number.isFinite(options?.maxKeys) && (options?.maxKeys || 0) > 0
      ? Math.floor(options?.maxKeys as number)
      : 96;
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((key) => normalizeFacetValue(key)).filter(Boolean))
  ).slice(0, maxKeys);

  if (normalizedKeys.length === 0) {
    return {} as Record<string, number>;
  }

  const resolved = new Map<string, number>();
  const preloaded = await fetchCatalogPricesByLookupKeys(normalizedKeys, {
    timeoutMs: options?.sourceTimeoutMs,
    cacheTtlMs: options?.sourceCacheTtlMs,
    includePricesPost: options?.includePricesPost,
  }).catch(() => ({} as Record<string, number>));

  for (const [key, value] of Object.entries(preloaded)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
    resolved.set(key.trim().toLowerCase(), value);
  }

  if (options?.includeDirectLookup === false) {
    return Object.fromEntries(resolved);
  }

  // One batch request for the remaining keys instead of a `prices` call per
  // key (6 at a time). Keys it answers skip the per-key path; the rest (codes
  // rather than catalog numbers) still get their exact product lookup, minus
  // the `prices` call the batch already made for them.
  const batchPrices = await fetchPriceEuroBatch(
    normalizedKeys.filter((key) => !resolved.has(key)),
    { timeoutMs: options?.timeoutMs, retryDelayMs: options?.retryDelayMs, cacheTtlMs: options?.cacheTtlMs }
  ).catch(() => null);
  for (const [key, value] of batchPrices ?? []) resolved.set(key, value);

  const unresolvedKeys = normalizedKeys.filter((key) => !resolved.has(key));
  if (unresolvedKeys.length === 0) {
    return Object.fromEntries(resolved);
  }

  let cursor = 0;
  const workerCount = Math.min(
    Number.isFinite(options?.directConcurrency) && (options?.directConcurrency || 0) > 0
      ? Math.floor(options?.directConcurrency as number)
      : 6,
    unresolvedKeys.length
  );
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < unresolvedKeys.length) {
      const currentIndex = cursor;
      cursor += 1;

      const key = unresolvedKeys[currentIndex];
      const price = await fetchPriceEuro(key, {
        timeoutMs: options?.timeoutMs,
        retries: options?.retries,
        retryDelayMs: options?.retryDelayMs,
        cacheTtlMs: options?.cacheTtlMs,
        skipPricesPost: batchPrices !== null,
      }).catch(() => null);

      if (typeof price === "number" && Number.isFinite(price) && price > 0) {
        resolved.set(key, price);
      }
    }
  });

  await Promise.allSettled(workers);
  return Object.fromEntries(resolved);
};

export const fetchCatalogPricesByLookupKeys = async (
  lookupKeys: string[],
  options?: {
    timeoutMs?: number;
    cacheTtlMs?: number;
    includePricesPost?: boolean;
    concurrency?: number;
  }
) => {
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((key) => normalizeFacetValue(key)).filter(Boolean))
  );
  if (normalizedKeys.length === 0) {
    return {} as Record<string, number>;
  }

  const timeoutMs =
    Number.isFinite(options?.timeoutMs) && (options?.timeoutMs || 0) > 0
      ? Math.floor(options?.timeoutMs as number)
      : 1800;
  const cacheTtlMs =
    Number.isFinite(options?.cacheTtlMs) && (options?.cacheTtlMs || 0) > 0
      ? Math.floor(options?.cacheTtlMs as number)
      : 1000 * 60 * 3;
  const concurrency = Math.min(
    Number.isFinite(options?.concurrency) && (options?.concurrency || 0) > 0
      ? Math.floor(options?.concurrency as number)
      : 8,
    normalizedKeys.length
  );

  const resolved = new Map<string, number>();
  let keyCursor = 0;

  const lookupPriceForKey = async (key: string): Promise<void> => {
    for (const field of [ALLGOODS_CODE_FIELD, ALLGOODS_ARTICLE_FIELD]) {
      const body: Record<string, unknown> = {
        [ALLGOODS_LIMIT_FIELD]: 1,
        [field]: key,
        [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: false,
        [ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD]: false,
      };

      const response = await oneCRequest("allgoods", {
        method: "POST",
        body,
        timeoutMs,
        retries: 0,
        cacheTtlMs,
        cacheKey: JSON.stringify({ endpoint: "allgoods", body }),
      }).catch(() => null);

      if (!response || response.status < 200 || response.status >= 300) continue;

      const items = parseAllgoodsPayload(response.text).items;
      const match = items.find((item) => {
        const codeKey = normalizeFacetValue(item.code);
        const articleKey = normalizeFacetValue(item.article);
        return codeKey === key || articleKey === key;
      });

      if (
        match &&
        typeof match.priceEuro === "number" &&
        Number.isFinite(match.priceEuro) &&
        match.priceEuro > 0
      ) {
        resolved.set(key, match.priceEuro);
        return;
      }
    }
  };

  const workers = Array.from({ length: concurrency }, async () => {
    while (keyCursor < normalizedKeys.length) {
      const idx = keyCursor++;
      const key = normalizedKeys[idx];
      await lookupPriceForKey(key).catch(() => undefined);
    }
  });

  await Promise.allSettled(workers);
  return Object.fromEntries(resolved);
};

// Public-safe signal for anonymous/non-partner visitors: does this item have
// an active partner promo at all — never the discounted price itself, which
// stays behind the partner-authenticated endpoints (see PROMO_PRICE_FIELDS'
// own comment). Mirrors fetchCatalogPricesByLookupKeys's exact per-key
// allgoods request (same endpoint, body shape, cache key) so calling both for
// the same keys in the same request cycle resolves the second one from
// oneCRequest's in-flight dedupe/cache — this never costs a second real 1C
// round trip, it just reads one more field off a request already being made.
export type PromoAvailability = {
  hasPromo: boolean;
  // Public-safe teaser: the discount size, rounded to a whole percent — never
  // the discounted amount itself (that stays gated behind isPartner). Safe
  // to show anyone because the regular price is already public; a percent
  // alone still requires knowing the regular price to reconstruct the promo
  // price, which keeps the exact partner price a small step away rather than
  // handed over outright.
  promoPercent: number | null;
};

// PromoAvailability plus the promo amount itself. The same allgoods row that
// answers "is there a promo" (~0.2 s) already carries Акція, so partner
// pricing reads it here instead of a separate 1.8 s price-detail call.
// Server-side only: callers must reveal promoPriceEuro to verified partners
// alone (see /api/product-price).
export type PromoOffer = PromoAvailability & { promoPriceEuro: number | null };

type PromoLookupOptions = {
  // Skip the snapshot shortcut: the snapshot can trail 1C by up to its fresh
  // window (30 min), fine for a teaser badge but not for a price a partner pays.
  live?: boolean;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
  concurrency?: number;
};

export const fetchPromoAvailabilityByLookupKeys = async (
  lookupKeys: string[],
  options?: PromoLookupOptions
): Promise<Record<string, PromoAvailability>> => {
  const offers = await fetchPromoOffersByLookupKeys(lookupKeys, options);
  return Object.fromEntries(
    Object.entries(offers).map(([key, { hasPromo, promoPercent }]) => [key, { hasPromo, promoPercent }])
  );
};

export const fetchPromoOffersByLookupKeys = async (
  lookupKeys: string[],
  options?: PromoLookupOptions
): Promise<Record<string, PromoOffer>> => {
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((key) => normalizeFacetValue(key)).filter(Boolean))
  );
  if (normalizedKeys.length === 0) return {};

  // Once the shared full-catalog snapshot is warm (see scanFullCatalogSnapshot
  // above — it already records promoKeys/promoPercents while walking the
  // catalog for the search index), it holds every product, so it can answer
  // this definitively for every requested key without a single live 1C call —
  // the actual fix for "the promo badge takes a while to show up": this used
  // to always cost up to two live allgoods round trips per product (code,
  // then article) before the badge could render. Only a cold snapshot (right
  // after a restart, before instrumentation.ts's warm-up finishes) falls
  // through to that live per-key lookup below.
  if (fullCatalogState.cache && !options?.live) {
    // Reading the cache directly (not awaiting getFullCatalogSnapshot) means
    // this never blocks on a refresh — a stale-but-present snapshot still
    // answers instantly. Still nudge it to revalidate in the background if
    // it's aged past its fresh window, same as every other reader of it.
    void getFullCatalogSnapshot().catch(() => undefined);

    const snapshotResult: Record<string, PromoOffer> = {};
    for (const key of normalizedKeys) {
      snapshotResult[key] = readSnapshotPromoOffer(key, fullCatalogState.cache, getSnapshotProductIndex()?.get(key)?.priceEuro);
    }
    return snapshotResult;
  }

  const timeoutMs =
    Number.isFinite(options?.timeoutMs) && (options?.timeoutMs || 0) > 0
      ? Math.floor(options?.timeoutMs as number)
      : 1800;
  const cacheTtlMs = options?.live ? 0 :
    Number.isFinite(options?.cacheTtlMs) && (options?.cacheTtlMs || 0) > 0
      ? Math.floor(options?.cacheTtlMs as number)
      : 1000 * 60 * 3;
  const concurrency = Math.min(
    Number.isFinite(options?.concurrency) && (options?.concurrency || 0) > 0
      ? Math.floor(options?.concurrency as number)
      : 8,
    normalizedKeys.length
  );

  const resolved = new Map<string, PromoOffer>();
  let keyCursor = 0;

  const lookupPromoForKey = async (key: string): Promise<void> => {
    for (const field of [ALLGOODS_CODE_FIELD, ALLGOODS_ARTICLE_FIELD]) {
      const body: Record<string, unknown> = {
        [ALLGOODS_LIMIT_FIELD]: 1,
        [field]: key,
        [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: false,
        [ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD]: false,
      };

      const response = await oneCRequest("allgoods", {
        method: "POST",
        body,
        timeoutMs,
        retries: options?.retries ?? 0,
        retryDelayMs: options?.retryDelayMs,
        cacheTtlMs,
        cacheKey: JSON.stringify({ endpoint: "allgoods", body }),
      }).catch(() => null);

      if (!response || response.status < 200 || response.status >= 300) continue;

      let records: Record<string, unknown>[] = [];
      try {
        const parsed = JSON.parse(response.text) as { items?: unknown };
        records = Array.isArray(parsed?.items)
          ? (parsed.items.filter((item) => asRecord(item)) as Record<string, unknown>[])
          : [];
      } catch {
        continue;
      }

      const match = records.find((record) => {
        const codeKey = normalizeFacetValue(readFirstString(record, CODE_FIELDS));
        const articleKey = normalizeFacetValue(readFirstString(record, ARTICLE_FIELDS));
        return codeKey === key || articleKey === key;
      });

      if (match) {
        const promoPriceEuro = readFirstNumber(match, PROMO_PRICE_FIELDS, Number.NaN);
        const hasPromo = Number.isFinite(promoPriceEuro) && promoPriceEuro > 0;
        let promoPercent: number | null = null;
        if (hasPromo) {
          const regularPriceEuro = readFirstNumber(match, PRICE_FIELDS, Number.NaN);
          if (
            Number.isFinite(regularPriceEuro) &&
            regularPriceEuro > 0 &&
            promoPriceEuro < regularPriceEuro
          ) {
            const percent = Math.round((1 - promoPriceEuro / regularPriceEuro) * 100);
            promoPercent = percent > 0 ? percent : null;
          }
        }
        resolved.set(key, { hasPromo, promoPercent, promoPriceEuro: hasPromo ? promoPriceEuro : null });
        return;
      }
    }
  };

  const workers = Array.from({ length: concurrency }, async () => {
    while (keyCursor < normalizedKeys.length) {
      const idx = keyCursor++;
      const key = normalizedKeys[idx];
      await lookupPromoForKey(key).catch(() => undefined);
    }
  });

  await Promise.allSettled(workers);
  return Object.fromEntries(resolved);
};

// 1C has no server-side filter for "only promo items" — verified directly
// against the live allgoods endpoint: passing "Акція"/"ТолькоАкція" in the
// request body (any value) is silently ignored, total_count and the returned
// items stay identical to an unfiltered call. The "Акція" price field is,
// however, present on every record of the normal paginated allgoods
// response, so the only way to know which items are currently on promo is to
// walk the whole catalog once and remember which ones qualified. That same
// full walk also builds the in-memory search index below (searchCatalogIndex)
// — one scan answers both "which items are on promo" and "what's in the
// catalog for text search", instead of walking 1C twice for two different
// questions about the same data.
const FULL_CATALOG_PAGE_LIMIT = 500;
const FULL_CATALOG_MAX_PAGES = 40; // ceiling ~20 000 items; catalog is ~10 100
const FULL_CATALOG_FRESH_TTL_MS = 1000 * 60 * 30;
const FULL_CATALOG_STALE_TTL_MS = 1000 * 60 * 60 * 6;

type FullCatalogSnapshot = {
  products: CatalogProduct[];
  promoKeys: Set<string>;
  // Same percent lookupPromoForKey computes per key on a live call — keeping
  // it here too means the public "fast" hasPromo/promoPercent check (see
  // getPromoAvailabilityFromSnapshot below) never needs that live call at all
  // once this snapshot is warm.
  promoPercents: Map<string, number>;
  // The exact discounted EUR price — unlike promoPercents above, this never
  // leaves the server for an unauthenticated caller (see PromoAvailability's
  // own comment on why the public path only ever gets the percent). It's
  // only read from fetchCatalogPriceDetailsByLookupKeys below, which itself
  // is only ever called for the already partner/admin-verified "partner"/
  // "full" catalog-prices modes — caching the value here doesn't loosen that
  // boundary, it just answers the same already-gated question instantly
  // instead of with a fresh live 1C round trip per key.
  promoPrices: Map<string, number>;
  // 1C's own Группа/Подгруппа per product (before normalizeProduct promotes a
  // missing category), keyed like catalogItemKey — what allgoods filters on,
  // so listCatalogFromSnapshot matches exactly the same products.
  rawFacets?: Map<string, { group: string; subGroup: string }>;
};

const catalogItemKey = (item: Pick<CatalogProduct, "code" | "article">) =>
  normalizeFacetValue(item.code) || normalizeFacetValue(item.article);

// The production build bundles this module into several chunks (the pages'
// SSR graph and the route handlers' graph each get their own copies), and
// every copy used to keep its own snapshot. An admin create/edit updated the
// route handlers' copy only, so the catalog search found a new product while
// its product page, reading a different copy, answered 404 until its own
// rescan ~30 min later. Anchored on globalThis, as product-edit-overrides.ts
// does, every copy shares one snapshot, one rescan and one edit log.
type FullCatalogState = {
  cache: (FullCatalogSnapshot & { fetchedAt: number }) | null;
  refreshPromise: Promise<FullCatalogSnapshot> | null;
  refreshStartedAt: number;
  refreshFailedAt: number;
  // Bumped on every invalidation: a rescan that was already running when an
  // edit landed read pre-edit 1C data, so its result must not be stored as
  // fresh (see getFullCatalogSnapshot's refresh).
  generation: number;
  patches: Map<string, { patch: SnapshotProductPatch; at: number }>;
  inserts: Map<string, { product: CatalogProduct; at: number }>;
};

declare global {
  var __partsonFullCatalogState: FullCatalogState | undefined;
}

const fullCatalogState: FullCatalogState =
  globalThis.__partsonFullCatalogState ??
  (globalThis.__partsonFullCatalogState = {
    cache: null,
    refreshPromise: null,
    refreshStartedAt: 0,
    refreshFailedAt: 0,
    generation: 0,
    patches: new Map(),
    inserts: new Map(),
  });
const FULL_CATALOG_SCAN_HUNG_MS = 1000 * 60 * 10;

// True while the warm snapshot is within its fresh window and no admin edit
// has rewound it — what the catalog page needs to trust a snapshot miss.
export const isFullCatalogSnapshotFresh = () => {
  const cache = fullCatalogState.cache;
  return Boolean(cache && Date.now() - cache.fetchedAt < FULL_CATALOG_FRESH_TTL_MS);
};
const FULL_CATALOG_RETRY_AFTER_FAILURE_MS = 1000 * 60;
const FULL_CATALOG_COLD_RETRY_AFTER_FAILURE_MS = 1000 * 20;

// Called after an admin product edit (see app/api/product-update/route.ts).
// This snapshot backs several fast, cache-only reads added this session
// (promo price/percent for the catalog and product pages) that
// clearAllOneCCache() in oneC.js knows nothing about — that function only
// evicts the raw per-request response cache, not this derived, batched
// snapshot. Without this, an edited product's promo price kept reading back
// as its pre-edit value for up to FULL_CATALOG_FRESH_TTL_MS (30 minutes)
// after a successful save, which is indistinguishable from "the edit didn't
// take" to whoever made it. Rewinding fetchedAt (rather than clearing the
// cache outright) puts it just past the fresh window so the very next read
// still gets an instant answer while a real rescan runs in the background —
// nulling it out instead would force that next read to block on a full
// ~20-sequential-1C-call scan.
//
//
// { patched: true }: the edit is already in the snapshot
// (patchFullCatalogSnapshotProduct, addFullCatalogSnapshotProduct), so the
// snapshot turns stale FULL_CATALOG_EDIT_RESCAN_DELAY_MS later, not at once.
// An admin session saves product after product, and each save used to start
// its own ~30-page rescan: five in a quarter of an hour on 2026-12-30, the
// heap OOM at 12:33 among them. One rescan after the burst confirms them all.
const FULL_CATALOG_EDIT_RESCAN_DELAY_MS = 45_000;
export function invalidateFullCatalogSnapshot(options: { patched?: boolean } = {}) {
  fullCatalogState.generation += 1;
  if (!fullCatalogState.cache) return;
  const staleAt = options.patched
    ? Date.now() - FULL_CATALOG_FRESH_TTL_MS + FULL_CATALOG_EDIT_RESCAN_DELAY_MS
    : Date.now() - FULL_CATALOG_FRESH_TTL_MS - 1000;
  if (fullCatalogState.cache.fetchedAt <= staleAt) return;
  fullCatalogState.cache = { ...fullCatalogState.cache, fetchedAt: staleAt };
}

type SnapshotProductPatch = Partial<Omit<CatalogProduct, "code">>;

// Edits confirmed by 1C, keyed by lowercased product code. Applied to the
// live snapshot at once and re-applied to any rescan that started before the
// edit, so readers of the snapshot — above all the header's quick search
// (searchCatalogIndex) — show the edited product immediately instead of its
// pre-edit copy until a background rescan finishes.
const snapshotPatches = fullCatalogState.patches;

const applySnapshotPatch = (product: CatalogProduct, patch: SnapshotProductPatch): CatalogProduct => {
  const next: CatalogProduct = { ...product, ...patch };
  if ("priceEuro" in patch) {
    next.hasPrice = typeof next.priceEuro === "number" && next.priceEuro > 0;
  }
  if ("quantity" in patch) next.inStock = next.quantity > 0;
  return next;
};

// Products created through the admin panel, keyed like snapshotPatches. A
// rescan already running when the product was created would not contain it,
// so it is appended to that rescan's result too.
const snapshotInserts = fullCatalogState.inserts;

const applySnapshotPatches = <T extends FullCatalogSnapshot>(snapshot: T, scanStartedAt: number): T => {
  for (const [code, { at }] of snapshotPatches) {
    // A scan that started after the edit already read the new data from 1C.
    if (at <= scanStartedAt) snapshotPatches.delete(code);
  }
  for (const [code, { at }] of snapshotInserts) {
    if (at <= scanStartedAt) snapshotInserts.delete(code);
  }
  if (snapshotPatches.size === 0 && snapshotInserts.size === 0) return snapshot;
  const products = snapshot.products.map((product) => {
    const entry = snapshotPatches.get(normalizeFacetValue(product.code));
    return entry ? applySnapshotPatch(product, entry.patch) : product;
  });
  const present = new Set(products.map((product) => normalizeFacetValue(product.code)));
  for (const [code, { product }] of snapshotInserts) {
    if (!present.has(code)) products.push(product);
  }
  return { ...snapshot, products };
};

export function addFullCatalogSnapshotProduct(product: CatalogProduct) {
  const key = normalizeFacetValue(product.code);
  if (!key) return;
  snapshotInserts.set(key, { product, at: Date.now() });

  if (!fullCatalogState.cache) return;
  const exists = fullCatalogState.cache.products.some((item) => normalizeFacetValue(item.code) === key);
  fullCatalogState.cache = {
    ...fullCatalogState.cache,
    products: exists
      ? fullCatalogState.cache.products.map((item) => (normalizeFacetValue(item.code) === key ? product : item))
      : [...fullCatalogState.cache.products, product],
  };
}

/** True while the in-memory full catalog is loaded and not past its stale TTL,
 * i.e. a miss in it is a real "no such product" rather than "not loaded yet". */
export const isFullCatalogSnapshotWarm = () =>
  Boolean(fullCatalogState.cache) && Date.now() - (fullCatalogState.cache?.fetchedAt ?? 0) < FULL_CATALOG_STALE_TTL_MS;

// Cache-only lookup by exact code or article in the warm snapshot: lets the
// product page open a product missing from the build-time sitemap snapshot
// (created after the deploy) without waiting on a slow 1C search.
export const findFullCatalogSnapshotProduct = (token: string): CatalogProduct | null => {
  if (!fullCatalogState.cache) {
    // Nothing may have loaded the snapshot yet (right after a restart), and
    // every product missing from the sitemap snapshot would then go to slow
    // 1C searches on each visit. Start the (deduplicated, backed-off) scan
    // so later visits answer from memory.
    void getFullCatalogSnapshot().catch(() => undefined);
    return null;
  }
  if (Date.now() - fullCatalogState.cache.fetchedAt >= FULL_CATALOG_FRESH_TTL_MS) {
    void getFullCatalogSnapshot().catch(() => undefined);
  }
  const compact = (value: string) => value.trim().toLowerCase().replace(/[\s./_-]+/g, "");
  const wanted = compact(token || "");
  if (wanted.length < 4) return null;

  let articleMatch: CatalogProduct | null = null;
  for (const product of fullCatalogState.cache.products) {
    if (compact(product.code || "") === wanted) return product;
    if (!articleMatch && compact(product.article || "") === wanted) articleMatch = product;
  }
  return articleMatch;
};

export function patchFullCatalogSnapshotProduct(code: string, patch: SnapshotProductPatch) {
  const key = normalizeFacetValue(code);
  const fields = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined)
  ) as SnapshotProductPatch;
  if (!key || Object.keys(fields).length === 0) return;

  const previous = snapshotPatches.get(key)?.patch;
  snapshotPatches.set(key, { patch: { ...previous, ...fields }, at: Date.now() });

  if (!fullCatalogState.cache) return;
  fullCatalogState.cache = {
    ...fullCatalogState.cache,
    products: fullCatalogState.cache.products.map((product) =>
      normalizeFacetValue(product.code) === key ? applySnapshotPatch(product, fields) : product
    ),
  };
}

// A product 1C returned unchanged since the last scan. Its object is kept:
// the search, analog and fitment caches are keyed by product objects, so a
// rescan that replaced all ~16k objects rebuilt every one of them while the
// previous set stayed alive, and the heap peaked past its limit.
const sameCatalogProduct = (a: CatalogProduct, b: CatalogProduct) => {
  const keys = Object.keys(b) as Array<keyof CatalogProduct>;
  if (Object.keys(a).length !== keys.length) return false;
  return keys.every((key) => a[key] === b[key]);
};

const scanFullCatalogSnapshot = async (): Promise<FullCatalogSnapshot> => {
  const products: CatalogProduct[] = [];
  const previousByKey = new Map<string, CatalogProduct>();
  for (const product of fullCatalogState.cache?.products ?? []) {
    const key = catalogItemKey(product);
    if (key && !previousByKey.has(key)) previousByKey.set(key, product);
  }
  const promoKeys = new Set<string>();
  const promoPercents = new Map<string, number>();
  const promoPrices = new Map<string, number>();
  const rawFacets = new Map<string, { group: string; subGroup: string }>();
  const seen = new Set<string>();
  let cursor = "";
  const seenCursors = new Set([cursor]);

  for (let pageIndex = 0; pageIndex < FULL_CATALOG_MAX_PAGES; pageIndex += 1) {
    const body: Record<string, unknown> = {
      [ALLGOODS_LIMIT_FIELD]: FULL_CATALOG_PAGE_LIMIT,
      [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: true,
      [ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD]: false,
    };
    if (cursor) body[ALLGOODS_CURSOR_FIELD] = cursor;

    const response = await oneCRequest("allgoods", {
      method: "POST",
      body,
      retries: 1,
      retryDelayMs: 300,
      // Not cached: the snapshot built from these pages is the cache. Kept in
      // oneC.js's response cache (64 MB cap) the ~30 pages of a scan took
      // ~20 MB per module copy and evicted the small entries that do get
      // reused (category tree, prices, lookups).
      cacheTtlMs: 0,
    }).catch(() => null);

    if (!response || response.status < 200 || response.status >= 300) {
      throw new Error("Full catalog snapshot request failed");
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(response.text) as Record<string, unknown>;
    } catch {
      throw new Error("Full catalog snapshot returned invalid JSON");
    }
    if (parsed.success === false || !Array.isArray(parsed.items)) {
      throw new Error("Full catalog snapshot returned no item list");
    }

    const records = Array.isArray(parsed?.items)
      ? (parsed.items.filter((item) => item && typeof item === "object") as Record<string, unknown>[])
      : [];

    for (const record of records) {
      const scanned = normalizeProduct(record);
      const key = catalogItemKey(scanned);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const previous = previousByKey.get(key);
      products.push(previous && sameCatalogProduct(previous, scanned) ? previous : scanned);
      rawFacets.set(key, {
        group: readFirstString(record, GROUP_FIELDS),
        subGroup: readFirstString(record, SUBGROUP_FIELDS),
      });

      const promoPriceEuro = readFirstNumber(record, PROMO_PRICE_FIELDS, Number.NaN);
      if (Number.isFinite(promoPriceEuro) && promoPriceEuro > 0) {
        promoKeys.add(key);
        promoPrices.set(key, promoPriceEuro);

        // Same formula as lookupPromoForKey's own live per-key computation
        // below — never the discounted amount itself, just the public-safe
        // percent (see PromoAvailability's own comment on why that's fine).
        const regularPriceEuro = readFirstNumber(record, PRICE_FIELDS, Number.NaN);
        if (
          Number.isFinite(regularPriceEuro) &&
          regularPriceEuro > 0 &&
          promoPriceEuro < regularPriceEuro
        ) {
          const percent = Math.round((1 - promoPriceEuro / regularPriceEuro) * 100);
          if (percent > 0) promoPercents.set(key, percent);
        }
      }
    }

    const nextCursor = [parsed?.next_cursor, parsed?.nextCursor].find(
      (value) => typeof value === "string" && value.trim()
    ) as string | undefined;
    const hasMore = Boolean(
      parsed?.has_more === true ||
        parsed?.hasMore === true ||
        (nextCursor && records.length > 0)
    );

    if (!hasMore) return { products, promoKeys, promoPercents, promoPrices, rawFacets };
    if (!nextCursor || records.length === 0 || seenCursors.has(nextCursor)) {
      throw new Error("Full catalog snapshot returned a non-advancing cursor");
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  throw new Error("Full catalog snapshot exceeded its page limit");
};

/**
 * Every product with its purchase price, for the admin catalog export: the
 * same cursor walk as the snapshot scan (~30 pages of 500) without
 * descriptions. Admin-only — never cache or serve the result publicly.
 * Without the purchase price the export reads the warm snapshot instead and
 * costs 1C nothing.
 */
export const scanCatalogWithCostPrices = async (): Promise<Array<CatalogProduct & { promoPriceEuro?: number }>> => {
  const products: Array<CatalogProduct & { promoPriceEuro?: number }> = [];
  const seen = new Set<string>();
  let cursor = "";
  const seenCursors = new Set([cursor]);
  for (let pageIndex = 0; pageIndex < FULL_CATALOG_MAX_PAGES; pageIndex += 1) {
    const body: Record<string, unknown> = {
      [ALLGOODS_LIMIT_FIELD]: FULL_CATALOG_PAGE_LIMIT,
      [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: false,
      [ALLGOODS_INCLUDE_PHOTO_BASE64_FIELD]: false,
      [ALLGOODS_INCLUDE_COST_PRICE_FIELD]: true,
    };
    if (cursor) body[ALLGOODS_CURSOR_FIELD] = cursor;
    const response = await oneCRequest("allgoods", { method: "POST", body, retries: 0, cacheTtlMs: 0, timeoutMs: 20_000 });
    if (response.status < 200 || response.status >= 300) throw new Error("Catalog export: 1C did not answer");
    const parsed = JSON.parse(response.text) as Record<string, unknown>;
    if (parsed.success === false || !Array.isArray(parsed.items)) throw new Error("Catalog export: no item list");
    const records = parsed.items.filter((item) => item && typeof item === "object") as Record<string, unknown>[];
    for (const record of records) {
      const product = normalizeProduct(record);
      const key = catalogItemKey(product);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const promoPriceEuro = readFirstNumber(record, PROMO_PRICE_FIELDS, Number.NaN);
      products.push(Number.isFinite(promoPriceEuro) && promoPriceEuro > 0 ? { ...product, promoPriceEuro } : product);
    }
    const nextCursor = [parsed.next_cursor, parsed.nextCursor].find(
      (value) => typeof value === "string" && value.trim()
    ) as string | undefined;
    const hasMore = Boolean(parsed.has_more === true || parsed.hasMore === true || (nextCursor && records.length > 0));
    if (!hasMore) return products;
    if (!nextCursor || records.length === 0 || seenCursors.has(nextCursor)) {
      throw new Error("Catalog export: non-advancing cursor");
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  throw new Error("Catalog export: page limit exceeded");
};

/** The warm snapshot's products with their promo prices (no 1C call). */
export const getSnapshotProductsForExport = async (): Promise<Array<CatalogProduct & { promoPriceEuro?: number }>> => {
  const { snapshot } = await getFullCatalogSnapshot();
  return snapshot.products.map((product) => {
    const key = catalogItemKey(product);
    const promoPriceEuro = key ? snapshot.promoPrices.get(key) : undefined;
    return promoPriceEuro ? { ...product, promoPriceEuro } : product;
  });
};

// The 1C description of one product from the warm snapshot, or "" — never
// waits for a scan. Product-page metadata reads the fitment line from it
// without a separate 1C description call (that one streams in later).
const snapshotDescriptionIndex = processShared(
  "catalog-server:description-index",
  () => new WeakMap<CatalogProduct[], Map<string, string>>()
);
export const peekSnapshotProductDescription = (code: string) => {
  const snapshot = fullCatalogState.cache;
  const key = (code || "").trim().toLowerCase();
  if (!snapshot || !key) return "";
  let index = snapshotDescriptionIndex.get(snapshot.products);
  if (!index) {
    index = new Map();
    for (const product of snapshot.products) {
      if (product.code && product.description) index.set(product.code.trim().toLowerCase(), product.description);
    }
    snapshotDescriptionIndex.set(snapshot.products, index);
  }
  return index.get(key) || "";
};

// Stale-while-revalidate: a full catalog walk costs ~20 sequential 1C calls
// (see scanFullCatalogSnapshot), far too slow to run inline on every request
// behind the "Акційні товари" button or a search keystroke. Serve whatever
// snapshot is cached (even a stale one) immediately, and kick off a
// background refresh once it's past FULL_CATALOG_FRESH_TTL_MS. Only a
// genuinely empty cache (first hit after a server restart) blocks on the scan
// — instrumentation.ts's pre-warm call means that's rare in practice.
const getFullCatalogSnapshot = async (): Promise<{
  snapshot: FullCatalogSnapshot;
  stale: boolean;
}> => {
  const now = Date.now();

  if (fullCatalogState.cache && now - fullCatalogState.cache.fetchedAt < FULL_CATALOG_FRESH_TTL_MS) {
    return { snapshot: fullCatalogState.cache, stale: false };
  }

  const refresh = () => {
    // A scan stuck past its ceiling (a 1C call that never settled) would
    // otherwise pin every later reader to the old snapshot for good.
    if (fullCatalogState.refreshPromise && now - fullCatalogState.refreshStartedAt > FULL_CATALOG_SCAN_HUNG_MS) {
      fullCatalogState.refreshPromise = null;
    }
    if (!fullCatalogState.refreshPromise) {
      // After a failed scan, wait before the next one: each attempt is ~20
      // heavy 1C calls, and every search request would otherwise start one.
      if (fullCatalogState.cache && now - fullCatalogState.refreshFailedAt < FULL_CATALOG_RETRY_AFTER_FAILURE_MS) {
        return Promise.reject(new Error("Full catalog snapshot refresh is backing off"));
      }
      // Without any snapshot yet (right after a restart) readers do wait for a
      // scan, but not for one per request: while 1C answered 500s on
      // 2026-11-20 a new scan started every few seconds, each failing on its
      // first page. Callers already handle a failed scan by falling back.
      if (!fullCatalogState.cache && now - fullCatalogState.refreshFailedAt < FULL_CATALOG_COLD_RETRY_AFTER_FAILURE_MS) {
        return Promise.reject(new Error("Full catalog snapshot refresh is backing off"));
      }
      const scanStartedAt = Date.now();
      const scanGeneration = fullCatalogState.generation;
      fullCatalogState.refreshStartedAt = scanStartedAt;
      const ownPromise: Promise<FullCatalogSnapshot> = scanFullCatalogSnapshot()
        .then((scanned) => {
          const snapshot = applySnapshotPatches(scanned, scanStartedAt);
          // Invalidated mid-scan: keep it usable but stale, so the next read
          // starts a rescan that sees the edit.
          const fetchedAt =
            scanGeneration === fullCatalogState.generation
              ? scanStartedAt
              : scanStartedAt - FULL_CATALOG_FRESH_TTL_MS - 1000;
          fullCatalogState.cache = { ...snapshot, fetchedAt };
          return snapshot;
        })
        .catch((error: unknown) => {
          fullCatalogState.refreshFailedAt = Date.now();
          console.warn(
            `[catalog] full snapshot refresh failed: ${error instanceof Error ? error.message : String(error)}`
          );
          throw error;
        })
        .finally(() => {
          if (fullCatalogState.refreshPromise === ownPromise) fullCatalogState.refreshPromise = null;
        });
      fullCatalogState.refreshPromise = ownPromise;
    }
    return fullCatalogState.refreshPromise;
  };

  if (fullCatalogState.cache && now - fullCatalogState.cache.fetchedAt < FULL_CATALOG_STALE_TTL_MS) {
    void refresh().catch(() => undefined);
    return { snapshot: fullCatalogState.cache, stale: true };
  }

  const snapshot = await refresh();
  return { snapshot, stale: false };
};

export const fetchPromoCatalogProducts = async (): Promise<{
  products: CatalogProduct[];
  stale: boolean;
}> => {
  const { snapshot, stale } = await getFullCatalogSnapshot();
  const promoSnapshot = { ...snapshot, fetchedAt: fullCatalogState.cache?.fetchedAt ?? 0 };
  const products = snapshot.products.filter((product) => {
    const key = catalogItemKey(product);
    return key ? readSnapshotPromoOffer(key, promoSnapshot, product.priceEuro).hasPromo : false;
  });
  return { products, stale };
};

// The whole catalog with current stock, from the same snapshot (stale while
// it refreshes): marketplace price exports need every product at once.
export const fetchFullCatalogProducts = async (): Promise<CatalogProduct[]> =>
  (await getFullCatalogSnapshot()).snapshot.products;

// Instant, in-memory text search over the same full-catalog snapshot the
// promo filter already maintains — this is what makes typing in the header
// search box feel immediate instead of waiting on a live 1C round trip
// (searchProductFields below) for every distinct keystroke. Only covers the
// plain "search everything, first page, no other filters" shape that the
// quick-search box and a fresh /katalog search actually need (see its one
// caller in /api/catalog-page); anything more specific — car binding, a
// facet filter, sorting, a price range, or pagination past page 1 — still
// goes through the live path unchanged. Returns null when the snapshot isn't
// warm yet (cold start right after a restart) so the caller falls back.
export type SearchFacet = { label: string; count: number; group: string; subGroup: string };
export type SearchFacets = { categories: SearchFacet[]; producers: Array<{ label: string; count: number }> };

// Words of the warm snapshot for spelling correction, rebuilt only when the
// snapshot object itself changes.
//
// This and the other snapshot-derived indexes below are WeakMaps keyed by the
// snapshot (or its products array), never module-level lets holding it: the
// build has several copies of this module, and a copy that went quiet after
// a rescan kept the previous ~25 MB catalog and its index alive until its
// next call. Two or three stale catalogs plus a rescan in flight pushed the
// heap past its 576 MB limit (V8 OOM abort, several times a day).
const searchVocabularies = processShared(
  "catalog-server:search-vocabulary",
  () => new WeakMap<CatalogProduct[], Map<string, number>>()
);
export const getSearchVocabulary = (): Map<string, number> | null => {
  const snapshot = fullCatalogState.cache;
  if (!snapshot) return null;
  let words = searchVocabularies.get(snapshot.products);
  if (!words) {
    words = buildSearchVocabulary(snapshot.products);
    searchVocabularies.set(snapshot.products, words);
  }
  return words;
};

// Analog and OE numbers from the 1C analog register (ор_ГруппыАналогов, via
// the НомериДляПошуку action): which numbers each product is listed under,
// so a search for any of them finds it. Loaded in the background and kept
// for 30 minutes; a search never waits for it.
type RegisterNumberGroup = { numbers: string[]; codes: string[] };
type RegisterNumbersState = {
  groups: RegisterNumberGroup[] | null;
  fetchedAt: number;
  loading: Promise<void> | null;
  failedAt: number;
};
declare global {
  var __partsonRegisterNumbers: RegisterNumbersState | undefined;
}
const registerNumbersState: RegisterNumbersState =
  globalThis.__partsonRegisterNumbers ??
  (globalThis.__partsonRegisterNumbers = { groups: null, fetchedAt: 0, loading: null, failedAt: 0 });
const REGISTER_NUMBERS_TTL_MS = 1000 * 60 * 30;
const REGISTER_NUMBERS_RETRY_MS = 1000 * 60 * 5;

const loadRegisterNumbers = async () => {
  const response = await oneCRequest((process.env.ONEC_PRODUCT_UPDATE_ENDPOINT || "edit").trim(), {
    method: "POST",
    body: { Дія: "НомериДляПошуку" },
    timeoutMs: 60_000,
    retries: 0,
    cacheTtlMs: 0,
  });
  if (response.status < 200 || response.status >= 300) throw new Error(`НомериДляПошуку: ${response.status}`);
  const payload = JSON.parse(response.text) as { success?: boolean; groups?: Array<{ n?: unknown; c?: unknown }> };
  // An older 1C module answers "Невідома дія": keep searching without it.
  if (payload.success !== true || !Array.isArray(payload.groups)) throw new Error("НомериДляПошуку unsupported");
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
  registerNumbersState.groups = payload.groups
    .map((group) => ({ numbers: strings(group.n), codes: strings(group.c).map((code) => code.trim()) }))
    .filter((group) => group.numbers.length > 1);
  registerNumbersState.fetchedAt = Date.now();
};

const getRegisterNumberGroups = (): RegisterNumberGroup[] | null => {
  const now = Date.now();
  const stale = now - registerNumbersState.fetchedAt > REGISTER_NUMBERS_TTL_MS;
  const mayRetry = now - registerNumbersState.failedAt > REGISTER_NUMBERS_RETRY_MS;
  if (stale && mayRetry && !registerNumbersState.loading && process.env.ONEC_BUILD_SNAPSHOT_ONLY !== "1") {
    registerNumbersState.loading = loadRegisterNumbers()
      .catch(() => {
        registerNumbersState.failedAt = Date.now();
      })
      .finally(() => {
        registerNumbersState.loading = null;
      });
  }
  return registerNumbersState.groups;
};

// 1C's РозібратиАртикулиАналогів has no FILTRON pair-suffix rule: it stores
// "(AP149/2-2X)" as the numbers AP149 and 2-2X. Neither is a part number of
// that group — AP149 would answer a search for AP149 with AP149/2-2X
// products. A group number is such a split when one of its products names
// it only as the base of a fractional article ("AP149/…") in its own list.
const PAIR_SUFFIX = /^\d{1,2}-?\dx$/i;
export const withoutSplitArticles = (numbers: string[], names: string[]) => {
  const listed = names.flatMap((name) => parseAnalogCodesFromName(name).map(compactSearchCode));
  const bases = new Set(listed.filter((code) => /[/\\]/.test(code)).map((code) => code.split(/[/\\]/, 1)[0]));
  const whole = new Set(listed);
  return numbers.filter((number) => !PAIR_SUFFIX.test(number) && !(bases.has(number) && !whole.has(number)));
};

// Product code → compacted register numbers, rebuilt when the snapshot or
// the register groups change. A group reaches a product through the codes
// 1C linked to it and through any product whose own article is in it.
const registerNumbersIndexes = processShared(
  "catalog-server:register-numbers-index",
  () => new WeakMap<CatalogProduct[], { groups: RegisterNumberGroup[]; byCode: Map<string, string[]> }>()
);
const getRegisterNumbersByCode = (snapshot: FullCatalogSnapshot): Map<string, string[]> | null => {
  const groups = getRegisterNumberGroups();
  if (!groups) return null;
  const cached = registerNumbersIndexes.get(snapshot.products);
  if (cached?.groups === groups) {
    return cached.byCode;
  }
  const codesByArticle = new Map<string, string[]>();
  for (const product of snapshot.products) {
    const key = compactSearchCode(product.article || "");
    if (key.length < 4 || !product.code) continue;
    const list = codesByArticle.get(key);
    if (list) list.push(product.code);
    else codesByArticle.set(key, [product.code]);
  }
  const byCode = new Map(snapshot.products.map((product) => [product.code, product]));
  const sets = new Map<string, Set<string>>();
  for (const group of groups) {
    let numbers = group.numbers.map(compactSearchCode).filter((number) => number.length >= 4);
    const owners = new Set(group.codes);
    for (const number of numbers) for (const code of codesByArticle.get(number) ?? []) owners.add(code);
    numbers = withoutSplitArticles(numbers, [...owners].map((code) => byCode.get(code)?.name || ""));
    for (const code of owners) {
      const set = sets.get(code) ?? new Set<string>();
      for (const number of numbers) set.add(number);
      sets.set(code, set);
    }
  }
  const numbersByCode = new Map([...sets].map(([code, set]) => [code, [...set]]));
  registerNumbersIndexes.set(snapshot.products, { groups, byCode: numbersByCode });
  return numbersByCode;
};

// Register number → the product codes listed under it: a search looks the
// typed number up once instead of testing every product's list.
const registerCodesByNumber = processShared(
  "catalog-server:register-codes-by-number",
  () => new WeakMap<Map<string, string[]>, Map<string, string[]>>()
);
const getRegisterCodesByNumber = (numbersByCode: Map<string, string[]>) => {
  let index = registerCodesByNumber.get(numbersByCode);
  if (!index) {
    index = new Map();
    for (const [code, numbers] of numbersByCode) {
      for (const number of numbers) {
        const codes = index.get(number);
        if (codes) codes.push(code);
        else index.set(number, [code]);
      }
    }
    registerCodesByNumber.set(numbersByCode, index);
  }
  return index;
};
const registerCodesNamedBy = (numbersByCode: Map<string, string[]>, query: string): Set<string> | null => {
  const index = getRegisterCodesByNumber(numbersByCode);
  const named = crossNumbersNamedBy(query, index);
  if (!named || named.length === 0) return null;
  return new Set(named.flatMap((number) => index.get(number) ?? []));
};

// Matches of one search pass, per snapshot products array: the quick-search
// suggestions, the catalog page, its next pages and crawlers repeat the same
// queries, and a query without hits runs up to eight passes (stems, layout,
// transliteration, spelling). Entries hold product references only.
const SEARCH_PASS_CACHE_LIMIT = 1500;
const searchPassCache = processShared(
  "catalog-server:search-passes",
  () => new WeakMap<CatalogProduct[], { registerNumbers: Map<string, string[]> | null; passes: Map<string, CatalogProduct[]> }>()
);
const cachedSearchPass = (
  products: CatalogProduct[],
  registerNumbers: Map<string, string[]> | null,
  key: string,
  run: () => CatalogProduct[]
) => {
  let entry = searchPassCache.get(products);
  // A newly loaded register changes what number searches find; a pass that
  // reads no register (slash and single-field searches) keeps its own key.
  if (!entry || (registerNumbers !== null && entry.registerNumbers !== registerNumbers)) {
    entry = { registerNumbers, passes: new Map() };
    searchPassCache.set(products, entry);
  }
  key = `${registerNumbers === null ? "-" : "r"}\u0000${key}`;
  const cached = entry.passes.get(key);
  if (cached) {
    // Least recently used first: a hit moves to the end.
    entry.passes.delete(key);
    entry.passes.set(key, cached);
    return cached;
  }
  const matches = run();
  if (entry.passes.size >= SEARCH_PASS_CACHE_LIMIT) entry.passes.delete(entry.passes.keys().next().value!);
  entry.passes.set(key, matches);
  return matches;
};

// Analog groups of the warm snapshot, rebuilt only when the snapshot changes.
const snapshotAnalogIndexes = processShared(
  "catalog-server:analog-index",
  () => new WeakMap<CatalogProduct[], AnalogIndex<CatalogProduct>>()
);
const getSnapshotAnalogIndex = (snapshot: FullCatalogSnapshot) => {
  let index = snapshotAnalogIndexes.get(snapshot.products);
  if (!index) {
    index = buildAnalogIndex(snapshot.products);
    snapshotAnalogIndexes.set(snapshot.products, index);
  }
  return index;
};

const searchAnalogs = (snapshot: FullCatalogSnapshot, matches: CatalogProduct[], query: string) =>
  hasArticleSlash(query)
    ? findSlashArticleAnalogs(snapshot.products, query, getRegisterNumberGroups()).analogs
    : findAnalogsOfMatches(matches, getSnapshotAnalogIndex(snapshot), query)
        .filter(product => isSearchArticleAllowed(product, query));

// The categories and producers most of the matches belong to — "Гальмівні
// колодки · 680" for "колодки" — shown above the product suggestions.
const buildSearchFacets = (matches: CatalogProduct[]): SearchFacets => {
  const categories = new Map<string, SearchFacet>();
  const producers = new Map<string, { label: string; count: number }>();
  for (const product of matches) {
    const subGroup = (product.subGroup || "").trim();
    const group = (product.group || product.category || "").trim();
    const label = subGroup || group;
    if (label) {
      const key = `${group}\u0000${subGroup}`.toLowerCase();
      const entry = categories.get(key) ?? { label, count: 0, group, subGroup };
      entry.count += 1;
      categories.set(key, entry);
    }
    const producer = (product.producer || "").trim();
    if (producer) {
      const entry = producers.get(producer.toLowerCase()) ?? { label: producer, count: 0 };
      entry.count += 1;
      producers.set(producer.toLowerCase(), entry);
    }
  }
  // Only groups that hold a real share of the matches (5% of the largest),
  // not one stray hit in a description.
  const top = <T extends { count: number }>(values: Iterable<T>, limit: number) => {
    const sorted = [...values].sort((a, b) => b.count - a.count);
    const floor = Math.max(2, (sorted[0]?.count ?? 0) * 0.05);
    return sorted.filter((value) => value.count >= floor).slice(0, limit);
  };
  return { categories: top(categories.values(), 3), producers: top(producers.values(), 2) };
};

export const searchCatalogIndex = async (
  query: string,
  options: {
    filter: SearchField | "all";
    limit: number;
    /** Quick-search suggestions: most relevant first, paged by position. */
    rank?: boolean;
    offset?: number;
    /** Catalog search page 2+: continue after this code (code order). */
    afterCode?: string;
    /** Original input when a cursor resumes a corrected matching query. */
    articleQuery?: string;
  }
): Promise<{
  items: CatalogProduct[];
  totalCount: number;
  hasMore?: boolean;
  correctedQuery?: string;
  facets?: SearchFacets;
} | null> => {
  const trimmedQuery = query.trim();
  const articleQuery = options.articleQuery ?? trimmedQuery;
  if (!trimmedQuery) return null;
  if (!fullCatalogState.cache) {
    // Cold start (no snapshot yet): don't block this request on a ~20-call
    // scan — kick it off in the background and answer this one query via the
    // live path instead. Only happens right after a restart in practice.
    void getFullCatalogSnapshot().catch(() => undefined);
    return null;
  }

  // Reuses the exact same fresh/stale bookkeeping fetchPromoCatalogProducts
  // relies on, so a search request also keeps the shared snapshot warm even
  // on a site where the promo filter itself is rarely clicked.
  const snapshotResult = await getFullCatalogSnapshot().catch(() => null);
  if (!snapshotResult) return null;
  const { snapshot, stale } = snapshotResult;

  const fields = searchFieldsForQuery(options.filter, articleQuery);
  const strictArticle = hasArticleSlash(articleQuery);

  // Analog and OE numbers from the 1C register count as the product's own
  // numbers for an article (or "all") search.
  const registerNumbers =
    !strictArticle && (options.filter === "all" || options.filter === "article") ? getRegisterNumbersByCode(snapshot) : null;
  const matchAgainst = (searchQuery: string) =>
    // A copy: callers sort and extend the list they get.
    [...cachedSearchPass(snapshot.products, registerNumbers, `${fields.join(",")}\u0000${articleQuery}\u0000${searchQuery}`, () => scanMatches(searchQuery))];
  const scanMatches = (searchQuery: string) => {
    // Every field and the register numbers need the same article check:
    // done once per product, not once per field.
    const registerCodes = registerNumbers ? registerCodesNamedBy(registerNumbers, searchQuery) : null;
    const possible = searchPrefilter(searchQuery, fields, articleQuery);
    const matches = snapshot.products.filter((product) =>
      isSearchArticleAllowed(product, articleQuery) &&
      (((possible === null || possible(product)) &&
        fields.some((field) => matchesSearchField(product, searchQuery, field, articleQuery, true))) ||
        (registerCodes !== null && registerCodes.has(product.code)))
    );
    // Same tie-break searchProductFields itself falls back to when sortOrder
    // is "none" (alphabetical by code) — keeps result order identical
    // regardless of whether a request was answered from this index or the
    // live path. Ranked suggestions reorder after this (stable).
    matches.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    return matches;
  };

  const offset = Math.max(0, Math.floor(options.offset || 0));
  const afterCode = options.afterCode || "";
  const respond = (matches: CatalogProduct[], usedQuery: string, correctedQuery?: string) => {
    // The analogs of what was found follow the matches themselves.
    const analogs = canExpandSearchAnalogs(options.filter, articleQuery)
      ? searchAnalogs(snapshot, matches, usedQuery).sort(compareCodes)
      : [];
    const ordered = [...(options.rank ? rankSearchMatches(matches, usedQuery) : matches), ...analogs];
    // Analogs break the plain code order, so continue right after the last
    // shown code when it is still in the list.
    const afterIndex = afterCode && !options.rank
      ? ordered.findIndex((product) => product.code === afterCode)
      : -1;
    const start = afterCode && !options.rank
      ? afterIndex >= 0 ? afterIndex + 1 : ordered.findIndex((product) => product.code > afterCode)
      : offset;
    const items = start < 0 ? [] : ordered.slice(start, start + options.limit);
    return {
      items,
      hasMore: start >= 0 && start + items.length < ordered.length,
      totalCount: ordered.length,
      ...(correctedQuery ? { correctedQuery } : {}),
      ...(options.rank && offset === 0 && matches.length > 3 ? { facets: buildSearchFacets(matches) } : {}),
    };
  };

  if (strictArticle) {
    const result = respond(matchAgainst(articleQuery), articleQuery);
    return stale && !result.totalCount ? null : result;
  }
  const literal = matchAgainst(trimmedQuery);
  // Few literal hits: add what the word stems find ("свічки" → "Свіча",
  // "ремен" → "Ремінь"), literal matches kept first in ranked order.
  const STEM_UNION_BELOW = 5;
  let matches = literal;
  if (literal.length < STEM_UNION_BELOW) {
    const byCode = new Map(literal.map((product) => [product.code, product]));
    for (const variant of stemVariants(trimmedQuery)) {
      for (const product of matchAgainst(variant)) byCode.set(product.code, product);
    }
    if (byCode.size > literal.length) {
      matches = [...byCode.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    }
  }
  if (matches.length > WEAK_LITERAL_HITS) return respond(matches, trimmedQuery);
  if (matches.length > 0) {
    // Same weak-hit check as the live path: prefer the wrong-layout reading
    // when it finds more than the couple of accidental literal matches.
    for (const alternative of layoutAlternatives(trimmedQuery)) {
      const altMatches = matchAgainst(alternative);
      if (altMatches.length > matches.length) return respond(altMatches, alternative, alternative);
    }
    return respond(matches, trimmedQuery);
  }

  // No hits on the literal query: the wrong layout / transliteration, then a
  // misspelt word ("калодки" → "колодки"). Never truncate a part number.
  const vocabulary = getSearchVocabulary();
  const spelling = vocabulary ? correctSearchSpelling(trimmedQuery, vocabulary) : null;
  const recoveries = [
    ...searchAlternatives(trimmedQuery),
    ...(spelling ? [spelling] : []),
  ];
  for (const alternative of recoveries) {
    const altMatches = matchAgainst(alternative);
    if (altMatches.length > 0) return respond(altMatches, alternative, alternative);
  }

  // Nothing in the snapshot. A stale one can predate the product — let the
  // live 1C path answer then. A fresh one already holds the products created
  // here (snapshot inserts) and rescans every 30 minutes, so its miss is the
  // answer: a live 1C text scan for an unknown article took 60 s or failed
  // ("AP1491", 29.12) and could only re-add the fuzzy matches rejected here.
  if (stale) return null;

  return { items: [], totalCount: 0 };
};

export type SnapshotListingQuery = {
  searchQuery: string;
  searchFilter: SearchField | "all";
  group: string;
  subcategory: string;
  producer: string;
  selectedCategories: string[];
  expandHierarchy: boolean;
  vehicle: VehicleSelection | null;
  sortOrder: "none" | "asc" | "desc";
  nameSort: "none" | "asc" | "desc";
  pricedOnly: boolean;
  withPhoto: boolean;
  inStock: boolean;
  priceFrom: number | null;
  priceTo: number | null;
  /** "Акційні товари": only products with an active promo offer. */
  promoOnly?: boolean;
  /** Keep the sort above, but list in-stock products before the rest. */
  stockFirst?: boolean;
  /** Only products whose group or subgroup is one of these (new arrivals). */
  anyOfGroups?: string[];
  /** Also count producers over the matches, ignoring the producer filter. */
  producerFacets?: boolean;
  offset: number;
  limit: number;
};

// 1C's raw Группа/Подгруппа for a product (see FullCatalogSnapshot.rawFacets);
// a product added after the scan falls back to undoing normalizeProduct's
// category promotion.
const readSnapshotRawFacets = (snapshot: FullCatalogSnapshot, product: CatalogProduct) => {
  const raw = snapshot.rawFacets?.get(catalogItemKey(product));
  if (raw) return raw;
  if (product.subGroup) return { group: product.group, subGroup: product.subGroup };
  if (product.category) return { group: product.category, subGroup: product.group };
  return { group: product.group, subGroup: "" };
};

const hasSnapshotSalePrice = (product: CatalogProduct) =>
  typeof product.priceEuro === "number" && Number.isFinite(product.priceEuro) && product.priceEuro > 0;

const compareCodes = (a: CatalogProduct, b: CatalogProduct) =>
  a.code < b.code ? -1 : a.code > b.code ? 1 : 0;

/**
 * Any catalog listing the warm snapshot can answer exactly — the same filters
 * allgoods applies (see ОбщегоНазначения: Группа = grandparent folder,
 * Подгруппа = parent folder, sale price in EUR, Код order with priced items
 * first) — with the full match count. Instant and immune to 1C load, so
 * paging never stalls and the catalog counter always has a real total.
 * Null when there is no snapshot yet; the caller then uses the live 1C path.
 */
export const listCatalogFromSnapshot = async (
  query: SnapshotListingQuery
): Promise<{
  items: CatalogProduct[];
  totalCount: number;
  hasMore: boolean;
  nextOffset: number;
  producerFacets?: Array<{ label: string; count: number }>;
} | null> => {
  // Promo requests must wait for this scan anyway, since the promo list
  // uses the same snapshot. Apply every active filter even on the first load.
  if (!fullCatalogState.cache && !query.promoOnly) {
    void getFullCatalogSnapshot().catch(() => undefined);
    return null;
  }
  const snapshotResult = await getFullCatalogSnapshot().catch(() => null);
  if (!snapshotResult) return null;
  const { snapshot } = snapshotResult;
  // Same snapshot shape fetchPromoCatalogProducts reads promo offers with.
  const promoSnapshot = query.promoOnly ? { ...snapshot, fetchedAt: fullCatalogState.cache?.fetchedAt ?? 0 } : null;

  let branches: CatalogHierarchyBranch[] = [];
  if (query.expandHierarchy && query.selectedCategories.length === 0 && (query.group || query.subcategory)) {
    branches = await resolveHierarchyBranches(query.group, query.subcategory).catch(() => []);
  }
  if (branches.length === 0) {
    if (query.group && !query.subcategory) branches = [{ group: query.group }];
    else if (query.subcategory) branches = [{ group: query.group, subcategory: query.subcategory }];
    else if (query.selectedCategories.length > 0) branches = [{ group: "", subcategory: query.selectedCategories[0] }];
  }

  const searchFields = query.searchQuery ? searchFieldsForQuery(query.searchFilter, query.searchQuery) : [];
  const producer = normalizeFacetValue(query.producer);
  const matchesSearch = (product: CatalogProduct) =>
    searchFields.some((field) => matchesSearchField(product, query.searchQuery, field));
  // Analogs of the products the search finds pass the search condition too
  // (the other filters still apply) and are listed after them.
  const analogCodes = new Set(
    canExpandSearchAnalogs(query.searchFilter, query.searchQuery)
      ? searchAnalogs(snapshot, snapshot.products.filter(matchesSearch), query.searchQuery)
          .map((product) => product.code)
      : []
  );

  const anyOfGroups = query.anyOfGroups?.length ? new Set(query.anyOfGroups.map(normalizeFacetValue)) : null;
  const passes = (product: CatalogProduct, ignoreProducer: boolean) => {
    if (!analogCodes.has(product.code) && !isSearchArticleAllowed(product, query.searchQuery)) return false;
    if (anyOfGroups && !anyOfGroups.has(normalizeFacetValue(product.group)) && !anyOfGroups.has(normalizeFacetValue(product.subGroup))) {
      return false;
    }
    if (branches.length > 0) {
      const raw = readSnapshotRawFacets(snapshot, product);
      const inBranch = branches.some(
        (branch) =>
          (!branch.group || sameCatalogFacet(raw.group, branch.group)) &&
          (!branch.subcategory || sameCatalogFacet(raw.subGroup, branch.subcategory))
      );
      if (!inBranch) return false;
    }
    if (!ignoreProducer && producer && normalizeFacetValue(product.producer) !== producer) return false;
    if (query.withPhoto && !product.hasPhoto) return false;
    if (query.inStock && !(product.quantity > 0)) return false;
    const priced = hasSnapshotSalePrice(product);
    if (query.pricedOnly && !priced) return false;
    if (query.priceFrom !== null && !((product.priceEuro ?? 0) >= query.priceFrom)) return false;
    if (query.priceTo !== null && !((product.priceEuro ?? 0) <= query.priceTo)) return false;
    if (searchFields.length > 0 && !analogCodes.has(product.code) && !matchesSearch(product)) {
      return false;
    }
    if (query.vehicle && !matchesVehicleFitment(product.description, query.vehicle)) return false;
    if (promoSnapshot) {
      const key = catalogItemKey(product);
      if (!key || !readSnapshotPromoOffer(key, promoSnapshot, product.priceEuro).hasPromo) return false;
    }
    return true;
  };
  const matches = snapshot.products.filter((product) => passes(product, false));

  if (query.sortOrder !== "none") {
    const direction = query.sortOrder === "asc" ? 1 : -1;
    matches.sort((a, b) => {
      const aPriced = hasSnapshotSalePrice(a);
      const bPriced = hasSnapshotSalePrice(b);
      if (aPriced !== bPriced) return aPriced ? -1 : 1;
      return ((a.priceEuro ?? 0) - (b.priceEuro ?? 0)) * direction || compareCodes(a, b);
    });
  } else if (query.nameSort !== "none") {
    const direction = query.nameSort === "asc" ? 1 : -1;
    matches.sort((a, b) => compareProductNames(a, b, direction));
  } else if (query.searchQuery) {
    // The part with exactly the typed article first, then the other matches,
    // then their analogs.
    const typed = compactAnalogKey(query.searchQuery);
    const rank = (product: CatalogProduct) =>
      analogCodes.has(product.code) ? 2 : typed && compactAnalogKey(product.article) === typed ? 0 : 1;
    matches.sort((a, b) => rank(a) - rank(b) || compareCodes(a, b));
  } else {
    matches.sort((a, b) => {
      const aPriced = hasSnapshotSalePrice(a);
      return aPriced !== hasSnapshotSalePrice(b) ? (aPriced ? -1 : 1) : compareCodes(a, b);
    });
  }

  // Array.prototype.sort is stable, so the order above survives inside the
  // in-stock and on-order halves.
  if (query.stockFirst) matches.sort((a, b) => Number(b.quantity > 0) - Number(a.quantity > 0));

  let producerFacets: Array<{ label: string; count: number }> | undefined;
  if (query.producerFacets) {
    const counts = new Map<string, { label: string; count: number }>();
    for (const product of producer ? snapshot.products.filter((item) => passes(item, true)) : matches) {
      const label = (product.producer || "").trim();
      if (!label || label === "-") continue;
      const key = normalizeFacetValue(label);
      const entry = counts.get(key) ?? { label, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
    producerFacets = [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }

  const offset = Math.max(0, Math.floor(query.offset));
  const items = matches.slice(offset, offset + query.limit);
  const nextOffset = offset + items.length;
  return {
    items,
    totalCount: matches.length,
    hasMore: nextOffset < matches.length,
    nextOffset,
    ...(producerFacets ? { producerFacets } : {}),
  };
};

// key -> product index over the warm full-catalog snapshot, rebuilt only
// when the snapshot object itself changes (a real rescan, not the fetchedAt
// rewind invalidateFullCatalogSnapshot does) — cheap to keep around since a
// price/promo batch for one visible page can call getSnapshotPriceLookup
// several times.
const snapshotProductIndexes = processShared(
  "catalog-server:product-index",
  () => new WeakMap<CatalogProduct[], Map<string, CatalogProduct>>()
);

const getSnapshotProductIndex = (): Map<string, CatalogProduct> | null => {
  const snapshot = fullCatalogState.cache;
  if (!snapshot) return null;
  const cached = snapshotProductIndexes.get(snapshot.products);
  if (cached) return cached;
  const byKey = new Map<string, CatalogProduct>();
  for (const product of snapshot.products) {
    const key = catalogItemKey(product);
    if (key && !byKey.has(key)) byKey.set(key, product);
  }
  snapshotProductIndexes.set(snapshot.products, byKey);
  return byKey;
};

// A product (with its description) from the snapshot while it is fresh: no
// older than the product page's own ISR window. Crawlers render thousands
// of distinct product pages a day and each one used to cost ~9 1C calls.
// Null when cold, unknown, or right after an admin edit (the rewind in
// invalidateFullCatalogSnapshot puts it past fresh) — callers then ask 1C.
export const getFreshSnapshotProduct = (codeOrArticle: string): CatalogProduct | null => {
  const snapshot = fullCatalogState.cache;
  if (!snapshot || Date.now() - snapshot.fetchedAt >= FULL_CATALOG_FRESH_TTL_MS) return null;
  const key = normalizeFacetValue(codeOrArticle);
  return key ? getSnapshotProductIndex()?.get(key) ?? null : null;
};

// Every active promo price (EUR) keyed by the snapshot's product key (code,
// lower-cased), with admin promo edits applied. Partner/admin-only: the only
// caller is /api/partner-promos, which checks the token first. Lets a partner
// see promo prices on product pages and recommendation cards at once instead
// of after a per-product live lookup.
export const listSnapshotPromoPrices = async (): Promise<Record<string, number>> => {
  await getFullCatalogSnapshot();
  const snapshot = fullCatalogState.cache;
  if (!snapshot) return {};
  const out: Record<string, number> = {};
  for (const key of snapshot.promoKeys) {
    const offer = readSnapshotPromoOffer(key, snapshot);
    if (offer.hasPromo && typeof offer.promoPriceEuro === "number" && offer.promoPriceEuro > 0) out[key] = offer.promoPriceEuro;
  }
  return out;
};

// Public promo teaser (flag + whole percent, never the amount) for a product
// already in the warm snapshot — e.g. header search suggestions. Null when the
// snapshot is cold.
export const peekSnapshotPromoTeaser = (
  product: Pick<CatalogProduct, "code" | "article" | "priceEuro">
): { hasPromo: boolean; promoPercent: number | null } | null => {
  const snapshot = fullCatalogState.cache;
  if (!snapshot) return null;
  const key = catalogItemKey(product);
  if (!key) return null;
  const offer = readSnapshotPromoOffer(key, snapshot, product.priceEuro);
  return { hasPromo: offer.hasPromo, promoPercent: offer.hasPromo ? offer.promoPercent : null };
};

function readSnapshotPromoOffer(key: string, snapshot: FullCatalogSnapshot & { fetchedAt: number }, regularPrice?: number | null): PromoOffer {
  const override = getProductPromoPriceOverride(key, snapshot.fetchedAt);
  if (override === undefined) {
    const hasPromo = snapshot.promoKeys.has(key);
    return { hasPromo, promoPriceEuro: hasPromo ? snapshot.promoPrices.get(key) ?? null : null, promoPercent: snapshot.promoPercents.get(key) ?? null };
  }
  const hasPromo = override > 0;
  const percent = hasPromo && typeof regularPrice === "number" && regularPrice > override
    ? Math.round((1 - override / regularPrice) * 100) : 0;
  return { hasPromo, promoPriceEuro: hasPromo ? override : null, promoPercent: percent > 0 ? percent : null };
}

export type SnapshotPriceEntry = {
  priceEuro: number | null;
  promoPriceEuro: number | null;
  promoPercent: number | null;
};

// Answers regular price (and, as a byproduct, promo price/percent) for any
// key the last full-catalog scan covered, entirely from memory — no live 1C
// round trip. This is the fix for "долго завантажується акційна ціна і
// бейдж акції" for every visitor, registered or not: fetchPriceEuroMapByLookupKeys
// never had a snapshot shortcut at all, so a catalog page's price batch
// always waited on a live per-key /allgoods lookup for nearly every visible
// card — and because that ran inside the same Promise.all as the promo
// signal (see fetchPromoAvailabilityByLookupKeys, which already was
// snapshot-fast), the promo badge sat blocked behind the slow price lookup
// too, for both anonymous and partner/admin requests.
export const getSnapshotPriceLookup = (
  lookupKeys: string[]
): Record<string, SnapshotPriceEntry> => {
  const byKey = getSnapshotProductIndex();
  if (!byKey) return {};
  const cache = fullCatalogState.cache as FullCatalogSnapshot & { fetchedAt: number };
  void getFullCatalogSnapshot().catch(() => undefined);

  const result: Record<string, SnapshotPriceEntry> = {};
  for (const rawKey of lookupKeys) {
    const key = normalizeFacetValue(rawKey);
    if (!key || result[key]) continue;
    const product = byKey.get(key);
    if (!product) continue;
    const priceEuro =
      typeof product.priceEuro === "number" && Number.isFinite(product.priceEuro) && product.priceEuro > 0
        ? product.priceEuro
        : null;
    const promo = readSnapshotPromoOffer(key, cache, priceEuro);
    result[key] = { priceEuro, promoPriceEuro: promo.promoPriceEuro, promoPercent: promo.promoPercent };
  }
  return result;
};

export const fetchCatalogPriceDetailsByLookupKeys = async (
  lookupKeys: string[],
  options?: {
    timeoutMs?: number;
    cacheTtlMs?: number;
    includePricesPost?: boolean;
    includeCostPrices?: boolean;
  }
) => {
  const normalizedKeys = Array.from(
    new Set(lookupKeys.map((key) => normalizeFacetValue(key)).filter(Boolean))
  );
  if (normalizedKeys.length === 0) {
    return {
      prices: {} as Record<string, number>,
      costPrices: {} as Record<string, number>,
      promoPrices: {} as Record<string, number>,
    };
  }

  const mergeFromResponse = (
    text: string,
    targetPrices: Map<string, number>,
    targetCostPrices: Map<string, number>,
    targetPromoPrices: Map<string, number>,
    targetMatchedKeys: Set<string>
  ) => {
    const payload = parseLoosePayloadText(text);
    if (payload == null) return;

    const nextMaps = buildCatalogPriceLookupMaps(payload, normalizedKeys);
    for (const [key, value] of nextMaps.prices.entries()) {
      if (!targetPrices.has(key)) {
        targetPrices.set(key, value);
      }
    }
    for (const [key, value] of nextMaps.costPrices.entries()) {
      if (!targetCostPrices.has(key)) {
        targetCostPrices.set(key, value);
      }
    }
    for (const [key, value] of nextMaps.promoPrices.entries()) {
      if (!targetPromoPrices.has(key)) {
        targetPromoPrices.set(key, value);
      }
    }
    for (const key of nextMaps.matchedKeys) targetMatchedKeys.add(key);
  };

  const resolvedPrices = new Map<string, number>();
  const resolvedCostPrices = new Map<string, number>();
  const resolvedPromoPrices = new Map<string, number>();
  const matchedKeys = new Set<string>();
  const includeCostPrices = options?.includeCostPrices !== false;

  // Fast path: once the shared full-catalog snapshot (see
  // scanFullCatalogSnapshot above) is warm, it already holds every active
  // promo's exact EUR price, keyed the same way as this function's own live
  // lookup below. This function is only ever called for the "partner"/"full"
  // catalog-prices modes, both already partner/admin-verified before this
  // runs — so answering from the snapshot doesn't expose anything a fresh 1C
  // call wouldn't have, it just skips a live round trip per key for a value
  // that hasn't changed since the last catalog scan. This was the actual
  // reason the promo price visibly lagged behind the rest of a /katalog
  // card. Cost price isn't captured in the snapshot, so a key still needs
  // the live lookup below whenever includeCostPrices is true.
  //
  // Marking a key "matched" here whether or not it turned out to have a
  // promo — not only the ones that did — matters just as much as the promo
  // price itself: the snapshot's last full scan is a definitive answer for
  // every key it covers, so a non-promo item (the overwhelming majority on
  // any given page) shouldn't still cost a live "confirm no promo" round
  // trip below. Before this, only promo hits were marked matched, so
  // liveLookupKeys below still ended up as ~every key on the page.
  if (fullCatalogState.cache) {
    const snapshotAnswers = getSnapshotPriceLookup(normalizedKeys);
    for (const key of normalizedKeys) {
      const answer = snapshotAnswers[key];
      if (!answer) continue;
      if (answer.priceEuro != null) resolvedPrices.set(key, answer.priceEuro);
      if (answer.promoPriceEuro != null) resolvedPromoPrices.set(key, answer.promoPriceEuro);
      matchedKeys.add(key);
    }
  }
  const liveLookupKeys = includeCostPrices
    ? normalizedKeys
    : normalizedKeys.filter((key) => !matchedKeys.has(key));

  if (liveLookupKeys.length === 0) {
    return {
      prices: Object.fromEntries(resolvedPrices),
      costPrices: Object.fromEntries(resolvedCostPrices),
      promoPrices: Object.fromEntries(resolvedPromoPrices),
    };
  }

  const timeoutMs =
    Number.isFinite(options?.timeoutMs) && (options?.timeoutMs || 0) > 0
      ? Math.floor(options?.timeoutMs as number)
      : 2200;
  const cacheTtlMs =
    Number.isFinite(options?.cacheTtlMs) && (options?.cacheTtlMs || 0) > 0
      ? Math.floor(options?.cacheTtlMs as number)
      : 1000 * 12;
  const lookupTimeoutMs = Math.min(3000, Math.max(300, timeoutMs));
  const fetchTargetedDetails = async (keys: string[], lookupFields: string[]) => {
    await Promise.allSettled(
      keys.map(async (key) => {
        const responses = await fetchAllgoodsResponsesByExactLookup(key, {
          limit: 2,
          timeoutMs: lookupTimeoutMs,
          retries: 0,
          retryDelayMs: 80,
          cacheTtlMs,
          includeCostPrice: includeCostPrices,
          lookupFields,
        }).catch(() => []);
        for (const response of responses) {
          mergeFromResponse(
            response.text,
            resolvedPrices,
            resolvedCostPrices,
            resolvedPromoPrices,
            matchedKeys
          );
        }
      })
    );
  };

  // Query the requested products only. An unrelated unfiltered catalog sweep
  // made every protected batch wait even after all exact codes had resolved.
  await fetchTargetedDetails(liveLookupKeys, [ALLGOODS_CODE_FIELD]);

  // Only genuine article-only keys (no match under Код from either source
  // above) fall through to this last-resort tier, kept sequential since it's
  // rare — the common path never reaches it.
  const unresolvedArticleKeys = normalizedKeys.filter(
    (key) =>
      !matchedKeys.has(key) ||
      (includeCostPrices && !resolvedCostPrices.has(key))
  );
  if (unresolvedArticleKeys.length > 0) {
    await fetchTargetedDetails(unresolvedArticleKeys, [
      ALLGOODS_ARTICLE_FIELD,
      ALLGOODS_ARTICLE_ALT_FIELD,
    ]);
  }

  return {
    prices: Object.fromEntries(resolvedPrices),
    costPrices: Object.fromEntries(resolvedCostPrices),
    promoPrices: Object.fromEntries(resolvedPromoPrices),
  };
};

const refreshEuroRate = async () => {
  if (euroRateRefreshPromise) return euroRateRefreshPromise;

  euroRateRefreshPromise = (async () => {
    const now = Date.now();

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1200);
      const response = await fetch(PRIVAT_URL, {
        next: { revalidate: EURO_RATE_REVALIDATE_SECONDS },
        signal: controller.signal,
      }).finally(() => clearTimeout(timeoutId));
      if (!response.ok) return cachedEuroRate;

      const payload = (await response.json()) as Array<{ ccy?: string; sale?: string }>;
      const euro = Array.isArray(payload)
        ? payload.find((item) => item?.ccy === "EUR")
        : null;

      const sale = euro?.sale ? Number(euro.sale) : Number.NaN;
      if (Number.isFinite(sale) && sale > 0) {
        cachedEuroRate = sale;
        lastEuroFetchAt = now;
      }
    } catch {
      // Keep previous cached value.
    }

    return cachedEuroRate;
  })().finally(() => {
    euroRateRefreshPromise = null;
  });

  return euroRateRefreshPromise;
};

export const fetchEuroRate = async () => {
  const now = Date.now();
  if (lastEuroFetchAt > 0 && now - lastEuroFetchAt < EURO_RATE_TTL_MS) {
    return cachedEuroRate;
  }

  if (lastEuroFetchAt > 0) {
    void refreshEuroRate();
    return cachedEuroRate;
  }

  return refreshEuroRate();
};

/** Search/checkout data must never advertise the initial guessed 50 UAH/EUR.
 * Reuse the same confirmed rate as the catalog; await a refresh when stale. */
export const fetchConfirmedEuroRate = async (): Promise<number | null> => {
  if (!lastEuroFetchAt || Date.now() - lastEuroFetchAt >= EURO_RATE_TTL_MS) {
    await refreshEuroRate();
  }
  return lastEuroFetchAt > 0 && Date.now() - lastEuroFetchAt < 24 * 60 * 60 * 1000
    ? cachedEuroRate : null;
};

// `answered` tells "1C responded, there is no description" (render the
// "уточнюється" note, cache it) apart from "1C did not respond" (keep
// loading/retry) — fetchProductDescription alone returns null for both.
export type ProductDescriptionLookupResult = {
  description: string | null;
  answered: boolean;
};

// Each identifier is only queried where it can match: the 1C code against
// allgoods' code field, the catalog number against allgoods' article field
// and getinfo (which is keyed by catalog number).
const lookupDescriptionByIdentifiers = async (
  identifiers: { code?: string; article?: string },
  options?: OneCLookupOptions
): Promise<ProductDescriptionLookupResult> => {
  const code = (identifiers.code || "").trim();
  const article = (identifiers.article || "").trim();
  if (!code && !article) return { description: null, answered: false };

  // Same allgoods text the first lookup below would return. A product without
  // one still asks 1C: getinfo can have a description allgoods lacks.
  const snapshotProduct = code ? getFreshSnapshotProduct(code) : null;
  const snapshotDescription = snapshotProduct?.description?.trim();
  if (snapshotDescription) return { description: snapshotDescription, answered: true };
  // The snapshot already holds this product's allgoods record without a
  // description: only getinfo, a separate source, is still worth asking.
  const allgoodsAnswered = Boolean(snapshotProduct);

  const timeoutMs = options?.timeoutMs;
  const retries = options?.retries ?? 1;
  const retryDelayMs = options?.retryDelayMs ?? 200;
  const cacheTtlMs = options?.cacheTtlMs ?? 1000 * 60 * 30;
  const extractAllgoodsDescription = (
    responseText: string,
    lookupValue: string
  ): string | null | undefined => {
    const normalizedLookup = normalizeFacetValue(lookupValue);
    try {
      const parsed = JSON.parse(responseText) as { items?: unknown[] } | unknown[];
      const records = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.items)
          ? parsed.items
          : [];
      const normalizedRecords = records
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Record<string, unknown> => entry != null);

      // No fallback to normalizedRecords[0]: this query searches one specific
      // field (code or article) with a value that may actually belong to the
      // other field (callers don't always know which), so 1C can return a
      // loosely-matched, unrelated record instead of nothing. Silently
      // showing that record's description was worse than showing none —
      // only an exact code/article match on the *returned* record is trusted.
      const matchedRecord =
        normalizedRecords.find((record) => {
          const recordCode = normalizeFacetValue(readFirstString(record, CODE_FIELDS));
          const recordArticle = normalizeFacetValue(readFirstString(record, ARTICLE_FIELDS));
          return recordCode === normalizedLookup || recordArticle === normalizedLookup;
        }) ?? null;

      return matchedRecord ? readDescriptionFromRecord(matchedRecord) : null;
    } catch {
      return undefined;
    }
  };

  const runAllgoodsLookup = async (body: Record<string, unknown>, lookupValue: string) => {
    const response = await oneCRequest("allgoods", {
      method: "POST",
      body,
      timeoutMs,
      retries,
      retryDelayMs,
      cacheTtlMs,
      cacheKey: JSON.stringify({
        endpoint: "allgoods",
        body,
        timeoutMs: timeoutMs ?? null,
        retries,
        retryDelayMs,
      }),
    }).catch(() => null);

    if (!response || response.status < 200 || response.status >= 300) return undefined;
    return extractAllgoodsDescription(response.text, lookupValue);
  };

  const runGetInfoLookup = async (): Promise<string | null | undefined> => {
    const response = await oneCRequest("getinfo", {
      method: "POST",
      body: { [INFO_ARTICLE_FIELD]: article },
      timeoutMs,
      retries,
      retryDelayMs,
      cacheTtlMs,
    }).catch(() => null);

    if (!response || response.status < 200 || response.status >= 300) return undefined;

    try {
      const payload = JSON.parse(response.text) as Record<string, unknown>;
      for (const key of INFO_DESC_FIELDS) {
        const value = payload?.[key];
        if (typeof value !== "string") continue;
        const normalizedDescription = normalizeDescriptionText(value);
        if (normalizedDescription) return normalizedDescription;
      }
    } catch {
      return undefined;
    }
    return null;
  };

  // Run all three candidate lookups concurrently instead of sequentially.
  // The client races this whole call against a single fixed timeout, so
  // waiting on each candidate one-at-a-time (up to 3 round-trips) routinely
  // blew past that timeout even when a later candidate would have answered
  // quickly on its own.
  const skipped = Promise.resolve<string | null | undefined>(undefined);
  const lookups = [
    code && !allgoodsAnswered
      ? runAllgoodsLookup(
          {
            [ALLGOODS_LIMIT_FIELD]: 1,
            [ALLGOODS_CODE_FIELD]: code,
            [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: true,
          },
          code
        )
      : skipped,
    article && !allgoodsAnswered
      ? runAllgoodsLookup(
          {
            [ALLGOODS_LIMIT_FIELD]: 1,
            [ALLGOODS_ARTICLE_FIELD]: article,
            [ALLGOODS_INCLUDE_DESCRIPTION_FIELD]: true,
          },
          article
        )
      : skipped,
    article ? runGetInfoLookup() : skipped,
  ];

  // Same priority as before (code, then catalog number, then getinfo), but
  // the answer no longer waits for lower-priority calls once a higher one
  // has text: under load one 1C call takes 2-4 s, and the page waited for
  // the slowest of all three.
  const results: Array<string | null | undefined> = [];
  for (const lookup of lookups) {
    const value = await lookup;
    if (value) return { description: value, answered: true };
    results.push(value);
  }
  return {
    description: null,
    answered: allgoodsAnswered || results.some((value) => value !== undefined),
  };
};

// One value whose role isn't known (the /api/product-description `lookup`
// keys): try it both as a code and as a catalog number, as before.
export const lookupProductDescription = (articleOrCode: string, options?: OneCLookupOptions) => {
  const value = (articleOrCode || "").trim();
  return lookupDescriptionByIdentifiers({ code: value, article: value }, options);
};

// A known product: 3 targeted 1C calls (allgoods by code, allgoods by
// catalog number, getinfo by catalog number) instead of 6 for two
// role-agnostic keys — those all compete for allgoods' 4 concurrency slots
// with the rest of the product page's 1C work.
export const lookupProductDescriptionForProduct = (
  code: string,
  article: string,
  options?: OneCLookupOptions
) => lookupDescriptionByIdentifiers({ code, article }, options);

export const fetchProductDescription = async (
  articleOrCode: string,
  options?: OneCLookupOptions
) => (await lookupProductDescription(articleOrCode, options)).description;

export const findSimilarProductsBySubgroup = async (
  product: CatalogProduct,
  options?: {
    limit?: number;
    maxPages?: number;
    pageSize?: number;
  }
) => {
  const limit = options?.limit && options.limit > 0 ? options.limit : 6;
  const maxPages = options?.maxPages && options.maxPages > 0 ? options.maxPages : 2;
  const pageSize = options?.pageSize && options.pageSize > 0 ? options.pageSize : 80;

  const targetCode = normalizeFacetValue(product.code);
  const targetArticle = normalizeFacetValue(product.article);
  const targetSubgroup = normalizeFacetValue(product.subGroup);
  const targetGroup = normalizeFacetValue(product.group || product.category);
  const targetProducer = normalizeFacetValue(product.producer);

  if (!targetSubgroup && !targetGroup) return [];

  const rankProducts = (items: CatalogProduct[]) => {
    const results: Array<{ item: CatalogProduct; score: number }> = [];
    const seen = new Set<string>();

    for (const item of items) {
      const itemCode = normalizeFacetValue(item.code);
      const itemArticle = normalizeFacetValue(item.article);
      if ((targetCode && itemCode === targetCode) || (targetArticle && itemArticle === targetArticle)) {
        continue;
      }

      const itemSubgroup = normalizeFacetValue(item.subGroup);
      const itemGroup = normalizeFacetValue(item.group || item.category);
      const matchesSubgroup = targetSubgroup ? itemSubgroup === targetSubgroup : false;
      const matchesGroup = !targetSubgroup && targetGroup ? itemGroup === targetGroup : false;
      if (!matchesSubgroup && !matchesGroup) continue;

      const dedupeKey = itemCode || itemArticle || `${item.name}:${itemGroup}:${itemSubgroup}`;
      if (!dedupeKey || seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      let score = 0;
      if (matchesSubgroup) score += 5;
      if (targetGroup && itemGroup === targetGroup) score += 2;
      if (targetProducer && normalizeFacetValue(item.producer) === targetProducer) score += 1;
      if (item.quantity > 0) score += 1;

      results.push({ item, score });
    }

    return results
      .sort((left, right) => right.score - left.score || right.item.quantity - left.item.quantity)
      .slice(0, limit)
      .map((entry) => entry.item);
  };

  // The warm snapshot holds the whole catalog: rank it in memory instead of
  // asking 1C for a group page (and two catalog pages when that misses).
  // Public products only, since the caller drops the rest after this cut.
  if (fullCatalogState.cache && isFullCatalogSnapshotWarm()) {
    return rankProducts(fullCatalogState.cache.products.filter(isPublicCatalogProduct));
  }

  const directBatch = await fetchCatalogProductsByFacet({
    group: product.group || product.category,
    subGroup: product.subGroup,
    page: 1,
    limit: Math.max(limit * 4, 24),
  });
  const directResults = rankProducts(directBatch);
  if (directResults.length > 0) return directResults;

  const fallbackBatch: CatalogProduct[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = await fetchCatalogProductsPage({
      page,
      limit: pageSize,
      includePriceEnrichment: false,
    });
    if (batch.length === 0) break;
    fallbackBatch.push(...batch);
  }

  return rankProducts(fallbackBatch);
};

export const fetchCatalogProductsByArticle = async (
  article: string,
  options?: {
    limit?: number;
    page?: number;
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
    cacheTtlMs?: number;
    exactOnly?: boolean;
  }
) => {
  const normalizedArticle = (article || "").trim();
  if (!normalizedArticle) return [];

  const page = Number.isFinite(options?.page) && (options?.page || 0) > 0
    ? Math.floor(options?.page as number)
    : 1;
  const limit = Number.isFinite(options?.limit) && (options?.limit || 0) > 0
    ? Math.floor(options?.limit as number)
    : 36;

  const allgoodsMatches = await fetchAllgoodsProductsByExactLookup(normalizedArticle, {
    limit,
    timeoutMs: options?.timeoutMs,
    retries: 0,
    retryDelayMs: options?.retryDelayMs ?? 100,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 3,
  }).catch(() => []);

  const target = normalizeFacetValue(normalizedArticle);
  const matchesExactArticleLookup = (item: CatalogProduct) => {
    const itemArticle = normalizeFacetValue(item.article);
    const itemCode = normalizeFacetValue(item.code);
    const itemName = normalizeFacetValue(item.name);

    return (
      (target && itemArticle === target) ||
      (target && itemArticle.includes(target)) ||
      (target && itemCode === target) ||
      (target && itemName.includes(target))
    );
  };

  const dedupeKeyForArticleLookup = (item: CatalogProduct) => {
    const itemArticle = normalizeFacetValue(item.article);
    const itemCode = normalizeFacetValue(item.code);
    return itemCode || itemArticle || `${item.name}:${item.producer}`;
  };

  const filteredExactMatches: CatalogProduct[] = [];
  const seenExactMatches = new Set<string>();
  const appendExactMatches = (items: CatalogProduct[]) => {
    for (const item of items) {
      if (!matchesExactArticleLookup(item)) continue;

      const dedupeKey = dedupeKeyForArticleLookup(item);
      if (!dedupeKey || seenExactMatches.has(dedupeKey)) continue;
      seenExactMatches.add(dedupeKey);
      filteredExactMatches.push(item);

      if (filteredExactMatches.length >= limit) {
        break;
      }
    }
  };

  appendExactMatches(allgoodsMatches);

  if (options?.exactOnly && filteredExactMatches.length > 0) {
    return filteredExactMatches.slice(0, limit);
  }

  const body: Record<string, unknown> = {
    [PAGE_FIELD]: page,
    page,
    [OFFSET_FIELD]: (page - 1) * limit,
    [LIMIT_FIELD]: limit,
    [INFO_ARTICLE_FIELD]: normalizedArticle,
  };

  for (const key of ARTICLE_FIELDS) {
    body[key] = normalizedArticle;
  }

  const response = await oneCRequest("getdata", {
    method: "POST",
    body,
    timeoutMs: options?.timeoutMs,
    retries: options?.retries ?? 1,
    retryDelayMs: options?.retryDelayMs ?? 200,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 3,
  });

  if (response.status < 200 || response.status >= 300) return [];

  const enriched = await enrichProductsWithAllgoodsPrices(parseItemsFromText(response.text), {
    timeoutMs: options?.timeoutMs,
    cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 3,
    maxKeys: limit * 2,
  });

  if (options?.exactOnly) {
    appendExactMatches(enriched);
    return filteredExactMatches.slice(0, limit);
  }

  const seen = new Set<string>();
  const filtered: CatalogProduct[] = [];

  for (const item of allgoodsMatches) {
    const itemArticle = normalizeFacetValue(item.article);
    const itemCode = normalizeFacetValue(item.code);
    const itemName = normalizeFacetValue(item.name);

    const matches =
      (target && itemArticle === target) ||
      (target && itemArticle.includes(target)) ||
      (target && itemCode === target) ||
      (target && itemName.includes(target));

    if (!matches) continue;

    const dedupeKey = itemCode || itemArticle || `${item.name}:${item.producer}`;
    if (!dedupeKey || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    filtered.push(item);
  }

  for (const item of enriched) {
    const itemArticle = normalizeFacetValue(item.article);
    const itemCode = normalizeFacetValue(item.code);
    const itemName = normalizeFacetValue(item.name);

    const matches =
      (target && itemArticle === target) ||
      (target && itemArticle.includes(target)) ||
      (target && itemCode === target) ||
      (target && itemName.includes(target));

    if (!matches) continue;

    const dedupeKey = itemCode || itemArticle || `${item.name}:${item.producer}`;
    if (!dedupeKey || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    filtered.push(item);
  }

  return filtered.slice(0, limit);
};

const normalizeArticleSearchToken = (value: string | null | undefined) =>
  normalizeFacetValue(value).replace(/[\s\-_.\\/]+/g, "");

const productNameContainsArticle = (productName: string, article: string) => {
  const normalizedName = normalizeFacetValue(productName);
  const normalizedArticle = normalizeFacetValue(article);
  const compactName = normalizeArticleSearchToken(productName);
  const compactArticle = normalizeArticleSearchToken(article);

  if (!normalizedName || !normalizedArticle) return false;
  if (normalizedName.includes(normalizedArticle)) return true;
  if (!compactName || !compactArticle) return false;

  return compactName.includes(compactArticle);
};

export const findAnalogProductsByArticleInName = async (
  product: CatalogProduct,
  options?: {
    limit?: number;
    maxPages?: number;
    pageSize?: number;
  }
) => {
  const limit = options?.limit && options.limit > 0 ? options.limit : 6;
  const maxPages =
    Number.isFinite(options?.maxPages) && (options?.maxPages as number) >= 0
      ? Math.floor(options?.maxPages as number)
      : 3;
  const pageSize = options?.pageSize && options.pageSize > 0 ? options.pageSize : 80;

  const targetCode = normalizeFacetValue(product.code);
  const targetArticle = normalizeFacetValue(product.article);
  const targetSubgroup = normalizeFacetValue(product.subGroup);
  const targetGroup = normalizeFacetValue(product.group || product.category);
  const targetProducer = normalizeFacetValue(product.producer);

  if (!targetArticle) return [];

  const rankProducts = (items: CatalogProduct[]) => {
    const results: Array<{ item: CatalogProduct; score: number }> = [];
    const seen = new Set<string>();

    for (const item of items) {
      const itemCode = normalizeFacetValue(item.code);
      const itemArticle = normalizeFacetValue(item.article);
      if ((targetCode && itemCode === targetCode) || (targetArticle && itemArticle === targetArticle)) {
        continue;
      }

      if (!productNameContainsArticle(item.name, targetArticle)) continue;

      const itemSubgroup = normalizeFacetValue(item.subGroup);
      const itemGroup = normalizeFacetValue(item.group || item.category);
      const itemProducer = normalizeFacetValue(item.producer);
      const dedupeKey = itemCode || itemArticle || `${item.name}:${itemGroup}:${itemSubgroup}`;
      if (!dedupeKey || seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      let score = 0;
      if (item.quantity > 0) score += 2;
      if (targetProducer && itemProducer === targetProducer) score += 3;
      if (targetSubgroup && itemSubgroup === targetSubgroup) score += 4;
      if (targetGroup && itemGroup === targetGroup) score += 2;
      if (normalizeFacetValue(item.name).includes(targetArticle)) score += 3;

      results.push({ item, score });
    }

    return results
      .sort((left, right) => right.score - left.score || right.item.quantity - left.item.quantity)
      .slice(0, limit)
      .map((entry) => entry.item);
  };

  const searchQueries = Array.from(
    new Set(
      [product.article, normalizeArticleSearchToken(product.article)]
        .map((value) => (value || "").replace(/\s+/g, " ").trim())
        .filter((value) => value.length >= 3)
    )
  );

  const candidates: CatalogProduct[] = [];
  for (const query of searchQueries) {
    for (let page = 1; page <= maxPages; page += 1) {
      const batch = await fetchAllgoodsProductsByNameQuery(query, {
        page,
        limit: pageSize,
        timeoutMs: 850,
        retries: 0,
        retryDelayMs: 80,
        cacheTtlMs: 1000 * 60 * 10,
      });
      if (batch.length === 0) break;

      candidates.push(...batch);
      if (rankProducts(candidates).length >= limit) {
        return rankProducts(candidates);
      }
    }
  }

  return rankProducts(candidates);
};

export const fetchCatalogProductsByHeaderSearchQuery = async (
  query: string,
  options?: {
    page?: number;
    limit?: number;
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
    cacheTtlMs?: number;
    preferLookupFields?: boolean;
  }
) => {
  const normalizedQuery = (query || "").replace(/\s+/g, " ").trim();
  if (!normalizedQuery) return [];

  const page =
    Number.isFinite(options?.page) && (options?.page || 0) > 0
      ? Math.floor(options?.page as number)
      : 1;
  const limit =
    Number.isFinite(options?.limit) && (options?.limit || 0) > 0
      ? Math.floor(options?.limit as number)
      : 48;

  const baseBody: Record<string, unknown> = {
    [PAGE_FIELD]: page,
    page,
    [OFFSET_FIELD]: (page - 1) * limit,
    [LIMIT_FIELD]: limit,
  };

  // Article/code values never contain spaces in 1C — searching those fields
  // with a stray space (e.g. "AD 330248") never matches, so lookup-field
  // queries always use the compact form. Name fields keep the spaced query
  // since multi-word product names are legitimate there.
  const compactQuery = normalizedQuery.replace(/\s+/g, "");

  const makeBody = (keys: string[], value: string) => {
    const body: Record<string, unknown> = { ...baseBody };
    for (const key of keys) body[key] = value;
    return body;
  };

  const run = async (keys: string[], value: string) => {
    const response = await oneCRequest("getdata", {
      method: "POST",
      body: makeBody(keys, value),
      timeoutMs: options?.timeoutMs,
      retries: options?.retries ?? 1,
      retryDelayMs: options?.retryDelayMs ?? 200,
      cacheTtlMs: options?.cacheTtlMs ?? 1000 * 60 * 2,
    });
    if (response.status < 200 || response.status >= 300) return [];
    return parseItemsFromText(response.text);
  };

  const lookupFields = [...ARTICLE_FIELDS, ...CODE_FIELDS];

  if (options?.preferLookupFields) {
    const primary = await run(lookupFields, compactQuery);
    if (primary.length > 0) return primary.slice(0, limit);

    const fallback = await run([...NAME_FIELDS], normalizedQuery);
    return fallback.slice(0, limit);
  }

  const primary = await run([...NAME_FIELDS], normalizedQuery);
  if (primary.length > 0) return primary.slice(0, limit);

  const fallback = await run(lookupFields, compactQuery);
  return fallback.slice(0, limit);
};

// ---------------------------------------------------------------------------
// Analog numbers that belong to this product only.
//
// 1C's analog register merges number lists into groups: the "auto-…" groups
// join the "(…)" lists of product names by any shared number, and supplier
// (BM) groups can lump a part with the assembly it belongs to. A clutch-cable
// end (03878) lists its bracket (212822), the bracket's name lists a cable
// (AD070168), and every cable number ended up among the cable end's
// "аналоги". Here a number is kept only when:
// - a statement naming this product carries it (its own "(…)" list, or the
//   list of a product that names this article — no chains, as in
//   catalog-analog-index.ts), or
// - it comes from a register group whose other catalog products are all the
//   same kind of part as this one (a filter group of filters only).
// ---------------------------------------------------------------------------

const ANALOG_KIND_SKIP = /^(комплект|к-т|к-кт|набір|ремкомплект|р\/к|рем\.?)$/u;
// Ukrainian adjectives ("масляний", "гальмівних", "задні") lead many 1C
// names; the part itself is the first noun.
const ANALOG_KIND_ADJECTIVE = /(ий|ій|ні|них|ного|ної|ові|ове|ька|ькі|ські|ська|дня|ая|ый|ой|ие|ые|ых)$/u;
const analogPartKind = (name: string | undefined) => {
  const words = (name || "")
    .toLocaleLowerCase("uk-UA")
    .replace(/\([^)]*\)?/gu, " ")
    .split(/[^\p{L}/-]+/u)
    .filter((word) => word.length >= 3 && /\p{L}/u.test(word));
  for (const word of words) {
    if (ANALOG_KIND_SKIP.test(word)) continue;
    if (ANALOG_KIND_ADJECTIVE.test(word) && word.length > 4) continue;
    return analogKindStem(word);
  }
  return words[0] ? analogKindStem(words[0]) : "";
};
// Russian and short spellings 1C names mix with the Ukrainian ones.
const ANALOG_KIND_SYNONYMS: Record<string, string> = {
  "стойк": "стійк", "шрус": "шарні", "с/бло": "сайле", "сайлн": "сайле", "опорн": "опора",
  "подшп": "підши", "подши": "підши", "тяга": "тяга", "амарт": "аморт", "пыльн": "пилов", "пильн": "пилов",
};
const analogKindStem = (word: string) => {
  const stem = word.slice(0, 5);
  return ANALOG_KIND_SYNONYMS[stem] ?? ANALOG_KIND_SYNONYMS[word.slice(0, 4)] ?? stem;
};

const MAX_DIRECT_ANALOG_STATEMENTS = 40;
let analogStatementIndex: {
  products: CatalogProduct[];
  statements: string[][];
  withKey: Map<string, number[]>;
  byArticle: Map<string, CatalogProduct[]>;
} | null = null;
const getAnalogStatementIndex = (snapshot: FullCatalogSnapshot) => {
  if (analogStatementIndex?.products === snapshot.products) return analogStatementIndex;
  const withKey = new Map<string, number[]>();
  const byArticle = new Map<string, CatalogProduct[]>();
  const statements = snapshot.products.map((product, index) => {
    const article = compactAnalogKey(product.article);
    if (article.length >= 4) {
      const list = byArticle.get(article);
      if (list) list.push(product);
      else byArticle.set(article, [product]);
    }
    const keys = [...new Set([article, ...parseAnalogCodesFromName(product.name || "").map(compactAnalogKey)])]
      .filter((key) => key.length >= 4 && /\d/.test(key));
    for (const key of keys) {
      const list = withKey.get(key);
      if (list) list.push(index);
      else withKey.set(key, [index]);
    }
    return keys;
  });
  analogStatementIndex = { products: snapshot.products, statements, withKey, byArticle };
  return analogStatementIndex;
};

const waitForRegisterNumberGroups = async (timeoutMs: number) => {
  const groups = getRegisterNumberGroups();
  if (groups || !registerNumbersState.loading) return groups;
  await Promise.race([registerNumbersState.loading, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  return registerNumbersState.groups;
};

export async function filterOwnRegisterAnalogs<T extends { article: string; code?: string }>(
  product: { code: string; article: string; name: string },
  analogs: T[]
): Promise<T[]> {
  if (analogs.length === 0) return analogs;
  const ownArticle = compactAnalogKey(product.article);
  const ownCode = product.code.trim();
  const ownKind = analogPartKind(product.name);
  const direct = new Set(
    [ownArticle, ...parseAnalogCodesFromName(product.name).map(compactAnalogKey)].filter(Boolean)
  );

  await getFullCatalogSnapshot().catch(() => null);
  const snapshot = fullCatalogState.cache;
  const groups = await waitForRegisterNumberGroups(1_000);
  if (snapshot) {
    const index = getAnalogStatementIndex(snapshot);
    const listing = ownArticle.length >= 4 ? index.withKey.get(ownArticle) ?? [] : [];
    if (listing.length <= MAX_DIRECT_ANALOG_STATEMENTS) {
      for (const source of listing) for (const key of index.statements[source]) direct.add(key);
    }
  }

  // Register groups holding this product whose other parts are all its kind.
  const pureGroupNumbers = new Set<string>();
  if (snapshot && groups && ownKind) {
    const index = getAnalogStatementIndex(snapshot);
    const byCode = getSnapshotProductIndex();
    for (const group of groups) {
      const numbers = group.numbers.map(compactAnalogKey);
      if (!group.codes.includes(ownCode) && !(ownArticle && numbers.includes(ownArticle))) continue;
      const members = new Map<string, CatalogProduct>();
      for (const code of group.codes) {
        const member = byCode?.get(normalizeFacetValue(code));
        if (member?.code) members.set(member.code, member);
      }
      for (const number of numbers) for (const member of index.byArticle.get(number) ?? []) if (member.code) members.set(member.code, member);
      members.delete(ownCode);
      // Mostly this kind of part: supplier lists mix in the odd kit or
      // spelling; a cable group around a cable end is not this part's.
      const others = [...members.values()];
      const sameKind = others.filter((member) => analogPartKind(member.name) === ownKind).length;
      if (others.length === 0 || sameKind * 2 >= others.length) {
        for (const number of numbers) pureGroupNumbers.add(number);
      }
    }
  }

  return analogs.filter((analog) => {
    // "4101705 (FTE (Valeo))" — the brand written into the number.
    const key = compactAnalogKey(analog.article.replace(/\s*\(.*$/u, ""));
    return direct.has(key) || pureGroupNumbers.has(key);
  });
}
