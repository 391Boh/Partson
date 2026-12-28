import "server-only";
import { productBrand, productGtin, productMpn } from "app/lib/product-identifiers";

import {
  fetchConfirmedEuroRate,
  fetchPriceEuroMapByLookupKeys,
  toPriceUah,
} from "app/lib/catalog-server";
import { buildProductPhotoPath } from "app/lib/product-image-variant-path";
import { resolveMerchantFeedImages } from "app/lib/merchant-feed-images";
import {
  getAllProductSitemapEntries,
  type ProductSitemapEntry,
} from "app/lib/product-sitemap";
import { fixCatalogSpelling, formatCatalogLabel } from "app/lib/catalog-label-format";
import { buildFitmentSummary } from "app/lib/product-seo-copy";
import { splitProductFitmentLine } from "app/lib/product-fitment-format";
import { buildProductPath, buildVisibleProductName } from "app/lib/product-url";
import { getFirebaseAdminDb } from "app/lib/firebase-admin";
import { getSiteUrl } from "app/lib/site-url";
import { resolvePublicProductPriceEuro } from "app/lib/public-product-price";
import { createMerchantFeedPricing } from "app/lib/merchant-feed-pricing";
import {
  SHIPPING_COUNTRY,
  SHIPPING_HANDLING_DAYS,
  SHIPPING_RATE_UAH,
  SHIPPING_SERVICE,
  SHIPPING_TRANSIT_DAYS,
  SUPPLIER_HANDLING_DAYS,
} from "app/lib/shipping-policy";
import { getSupplierAvailableCodes } from "app/lib/supplier-availability";
import {
  backorderAvailabilityDate,
  resolveOfferAvailability,
  VEHICLE_PART_SECTIONS,
  type OfferAvailability,
} from "app/lib/offer-availability";

// Google's taxonomy by catalog section, refined by subgroup where a section
// mixes kinds of goods. A group without a confident match gets no override
// (Google then classifies it itself): an absent category is preferable to a
// knowingly incorrect one.
export const GOOGLE_MOTOR_VEHICLE_PARTS_CATEGORY =
  "Vehicles & Parts > Vehicle Parts & Accessories > Motor Vehicle Parts";
const VEHICLE_PARTS_AND_ACCESSORIES = "Vehicles & Parts > Vehicle Parts & Accessories";
const VEHICLE_CARE = "Vehicles & Parts > Vehicle Maintenance, Care & Decor";
const VEHICLE_TOOLS = `${VEHICLE_CARE} > Vehicle Repair & Specialty Tools`;
const VEHICLE_ELECTRICAL = `${GOOGLE_MOTOR_VEHICLE_PARTS_CATEGORY} > Motor Vehicle Power & Electrical Systems`;
const VEHICLE_SENSORS = `${GOOGLE_MOTOR_VEHICLE_PARTS_CATEGORY} > Motor Vehicle Sensors & Gauges`;

const SECTION_CATEGORY: Record<string, string> = {
  "Освітлення": `${GOOGLE_MOTOR_VEHICLE_PARTS_CATEGORY} > Motor Vehicle Lighting`,
  "Електрика та електроніка": VEHICLE_ELECTRICAL,
  "Оливи, рідини та автохімія": VEHICLE_CARE,
};

const SUBGROUP_CATEGORY: Record<string, string> = {
  "Інструмент для ремонту авто": VEHICLE_TOOLS,
  "Компресори та шиноремонт": VEHICLE_TOOLS,
  "Домкрати": VEHICLE_TOOLS,
  "Ручний інструмент": "Hardware > Tools",
  "Будівельний інструмент": "Hardware > Tools",
  "Свердла, диски та абразив": "Hardware > Tool Accessories",
  "Садовий інструмент": "Home & Garden > Lawn & Garden > Gardening > Gardening Tools",
  "Освіжувачі повітря": `${VEHICLE_CARE} > Vehicle Decor > Vehicle Air Fresheners`,
  "Зовнішні аксесуари": VEHICLE_PARTS_AND_ACCESSORIES,
  "Чохли на кермо та сидіння": VEHICLE_PARTS_AND_ACCESSORIES,
  "Аксесуари для салону": VEHICLE_PARTS_AND_ACCESSORIES,
  "Аварійний набір водія": VEHICLE_PARTS_AND_ACCESSORIES,
  "Номерні рамки": VEHICLE_PARTS_AND_ACCESSORIES,
  "Багажник і подорож": VEHICLE_PARTS_AND_ACCESSORIES,
  "Антени": VEHICLE_PARTS_AND_ACCESSORIES,
  "Ланцюги протиковзання": VEHICLE_PARTS_AND_ACCESSORIES,
  "Датчик Стоп сигналу": VEHICLE_SENSORS,
  "Датчики": VEHICLE_SENSORS,
  "Троси спідометра": VEHICLE_SENSORS,
};

// For VITOL goods the second catalog level ("Домкрати", "Освіжувачі повітря")
// arrives as the group, with an empty subgroup; other goods use both levels.
export const getGoogleProductCategory = (category?: string, ...levels: Array<string | undefined>) => {
  const section = (category || "").trim();
  if (VEHICLE_PART_SECTIONS.has(section)) return GOOGLE_MOTOR_VEHICLE_PARTS_CATEGORY;
  for (const level of levels) {
    const match = SUBGROUP_CATEGORY[(level || "").trim()];
    if (match) return match;
  }
  return SECTION_CATEGORY[section];
};

type GoogleMerchantFeedItem = {
  id: string;
  title: string;
  description: string;
  link: string;
  imageLink: string;
  additionalImageLinks: string[];
  availability: OfferAvailability;
  condition: string;
  price: string;
  priceEuro: number;
  brand?: string;
  mpn?: string;
  gtin?: string;
  productType: string;
  googleProductCategory?: string;
  customLabel0?: string;
  customLabel1?: string;
  customLabel2?: string;
  customLabel3?: string;
  /** Ordered from the supplier for the buyer: longer handling time. */
  supplierOrder?: boolean;
};

export type GoogleMerchantFeedSnapshot = {
  xml: string;
  itemCount: number;
  skippedCount: number;
  sourceCount: number;
  pricing: ReturnType<typeof createMerchantFeedPricing>;
  catalogEntries: ProductSitemapEntry[];
};

const GOOGLE_BASE_NAMESPACE = "http://base.google.com/ns/1.0";

const parseOptionalPositiveInt = (value: string | undefined) => {
  if (!value) return null;

  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }

  return Math.floor(numeric);
};

const DEFAULT_SITE_URL = getSiteUrl();
const MERCHANT_FEED_MAX_ITEMS = parseOptionalPositiveInt(
  process.env.MERCHANT_FEED_MAX_ITEMS
);
const DEFAULT_MERCHANT_FEED_LOOKUP_LIMIT = 50000;
const MERCHANT_FEED_PRICE_LOOKUP_LIMIT =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_PRICE_LOOKUP_LIMIT) ??
  parseOptionalPositiveInt(process.env.PRODUCT_SITEMAP_MAX_ITEMS) ??
  MERCHANT_FEED_MAX_ITEMS ??
  DEFAULT_MERCHANT_FEED_LOOKUP_LIMIT;
const MERCHANT_FEED_PRICE_LOOKUP_CHUNK_SIZE =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_PRICE_LOOKUP_CHUNK_SIZE) ?? 40;
const MERCHANT_FEED_PRICE_LOOKUP_CONCURRENCY =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_PRICE_CONCURRENCY) ?? 2;
const MERCHANT_FEED_DIRECT_PRICE_LOOKUP_LIMIT =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_DIRECT_PRICE_LOOKUP_LIMIT) ??
  MERCHANT_FEED_PRICE_LOOKUP_LIMIT;
const MERCHANT_FEED_SOURCE_TIMEOUT_MS =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_SOURCE_TIMEOUT_MS) ?? 6000;
const MERCHANT_FEED_DIRECT_TIMEOUT_MS =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_DIRECT_TIMEOUT_MS) ?? 6000;
const MERCHANT_FEED_DIRECT_RETRIES =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_DIRECT_RETRIES) ?? 2;
const MERCHANT_FEED_DIRECT_RETRY_DELAY_MS =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_DIRECT_RETRY_DELAY_MS) ?? 250;
const MERCHANT_FEED_DIRECT_CONCURRENCY =
  parseOptionalPositiveInt(process.env.MERCHANT_FEED_DIRECT_CONCURRENCY) ?? 2;
const MERCHANT_FEED_ENABLE_PRICE_LOOKUP =
  process.env.MERCHANT_FEED_ENABLE_PRICE_LOOKUP === "1";

const getMerchantFeedSourceChunkSize = (maxItems: number | null) => {
  if (maxItems == null || !Number.isFinite(maxItems) || maxItems <= 0) {
    return 2000;
  }

  return Math.max(250, Math.min(Math.floor(maxItems), 2000));
};

const escapeXml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const normalizeSiteUrl = (value?: string | null) => {
  const normalized = (value || "").trim();
  return (normalized || DEFAULT_SITE_URL).replace(/\/+$/, "");
};

// Broad to narrow, as Google reads product_type ("Деталі для ТО > Масляний
// фільтр"): its first level is what Shopping product groups split on.
// 1C's Категория is the top catalog section, Группа and Подгруппа below it.
const buildProductType = (entry: ProductSitemapEntry) => {
  const seen = new Set<string>();

  return [entry.category, entry.group, entry.subGroup]
    .map((value) => (value || "").trim())
    .filter((value) => {
      if (!value) return false;

      const dedupeKey = value.toLocaleLowerCase("uk-UA");
      if (seen.has(dedupeKey)) return false;
      seen.add(dedupeKey);
      return true;
    })
    .join(" > ");
};

const buildProductDescription = (entry: ProductSitemapEntry, supplierOrder = false) => {
  // Spelling as on the site (catalog-label-format.ts); product_type below
  // keeps the raw 1C labels, which Ads campaign filters may rely on.
  const visibleName = fixCatalogSpelling(buildVisibleProductName(entry.name || entry.code));
  const categoryLabel = formatCatalogLabel(
    (entry.subGroup || "").trim() ||
    (entry.group || "").trim() ||
    (entry.category || "").trim() ||
    "автозапчастини"
  );
  const vehicles = buildFitmentSummary(entry.fitment, 400, visibleName);
  const availabilityLabel =
    entry.quantity > 0
      ? `В наявності ${entry.quantity} шт.`
      : supplierOrder
        ? "Під замовлення у постачальника, відправка за 1–3 дні."
        : VEHICLE_PART_SECTIONS.has((entry.category || "").trim())
          ? "Під замовлення, постачання 1–3 дні."
          : "Наявність і строк постачання уточнюйте в менеджера.";

  return [
    `${visibleName}${entry.producer ? ` від виробника ${entry.producer}` : ""}.`,
    `Категорія: ${categoryLabel}.`,
    vehicles ? `Підходить для: ${vehicles}.` : null,
    entry.article ? `Артикул: ${entry.article}.` : null,
    availabilityLabel,
    "Купити автозапчастини на PartsON з доставкою по Україні.",
  ]
    .filter(Boolean)
    .join(" ");
};

export const getMerchantGalleryImages = async () => {
  const imagesByCode = new Map<string, string[]>();
  try {
    const snapshot = await getFirebaseAdminDb().collectionGroup("images").get();
    const collected = new Map<string, Array<{ url: string; uploadedAt: number }>>();
    for (const document of snapshot.docs) {
      if (document.ref.parent.parent?.parent?.id !== "productGallery") continue;
      const code = document.ref.parent.parent?.id?.trim() || "";
      const data = document.data();
      const url = typeof data.url === "string" ? data.url.trim() : "";
      if (!code || !url) continue;
      const uploadedAt =
        typeof data.uploadedAt?.toMillis === "function"
          ? data.uploadedAt.toMillis()
          : Number(new Date(data.uploadedAt ?? 0)) || 0;
      collected.set(code, [...(collected.get(code) ?? []), { url, uploadedAt }]);
    }
    // Same order as the product page gallery (uploadedAt asc); Merchant
    // Center accepts up to 10 additional images.
    for (const [code, images] of collected) {
      const urls = images
        .sort((a, b) => a.uploadedAt - b.uploadedAt)
        .map((image) => image.url)
        .filter((url, index, list) => list.indexOf(url) === index)
        .slice(0, 10);
      imagesByCode.set(code, urls);
    }
  } catch {
    // The primary feed remains valid when Firestore is temporarily unavailable.
  }
  return imagesByCode;
};

const hasPositivePriceEuro = (entry: ProductSitemapEntry) =>
  typeof entry.priceEuro === "number" &&
  Number.isFinite(entry.priceEuro) &&
  entry.priceEuro > 0;

const hasResolvedPrice = (
  prices: Record<string, number>,
  entry: ProductSitemapEntry
) => {
  const articleKey = (entry.article || "").trim().toLowerCase();
  const codeKey = (entry.code || "").trim().toLowerCase();
  const price = (articleKey ? prices[articleKey] : undefined) ?? prices[codeKey];

  return typeof price === "number" && Number.isFinite(price) && price > 0;
};

const lookupMerchantFeedPrices = async (
  entries: ProductSitemapEntry[],
  getLookupKeys: (entry: ProductSitemapEntry) => Array<string | undefined>,
  options?: { includeDirectLookup?: boolean }
) => {
  const prices: Record<string, number> = {};
  const chunkSize = Math.max(1, MERCHANT_FEED_PRICE_LOOKUP_CHUNK_SIZE);
  const chunks: ProductSitemapEntry[][] = [];

  for (let start = 0; start < entries.length; start += chunkSize) {
    chunks.push(entries.slice(start, start + chunkSize));
  }

  let nextChunkIndex = 0;
  const workerCount = Math.min(
    Math.max(1, MERCHANT_FEED_PRICE_LOOKUP_CONCURRENCY),
    chunks.length
  );

  const runWorker = async () => {
    while (nextChunkIndex < chunks.length) {
      const chunkIndex = nextChunkIndex;
      nextChunkIndex += 1;
      const chunk = chunks[chunkIndex] ?? [];
      const lookupKeys = Array.from(
        new Set(
          chunk
            .flatMap(getLookupKeys)
            .map((value) => (value || "").trim())
            .filter(Boolean)
        )
      );
      if (lookupKeys.length === 0) continue;

      const chunkPrices = await fetchPriceEuroMapByLookupKeys(lookupKeys, {
        sourceTimeoutMs: MERCHANT_FEED_SOURCE_TIMEOUT_MS,
        sourceCacheTtlMs: 1000 * 60 * 5,
        timeoutMs: MERCHANT_FEED_DIRECT_TIMEOUT_MS,
        retries: MERCHANT_FEED_DIRECT_RETRIES,
        retryDelayMs: MERCHANT_FEED_DIRECT_RETRY_DELAY_MS,
        cacheTtlMs: 1000 * 60 * 10,
        includeDirectLookup: options?.includeDirectLookup === true,
        includePricesPost: true,
        directConcurrency: MERCHANT_FEED_DIRECT_CONCURRENCY,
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

const enrichMerchantFeedPrices = async (
  entries: ProductSitemapEntry[]
): Promise<ProductSitemapEntry[]> => {
  if (!MERCHANT_FEED_ENABLE_PRICE_LOOKUP) {
    return entries;
  }

  const allMissingPriceEntries = entries.filter((entry) => !hasPositivePriceEuro(entry));
  if (MERCHANT_FEED_PRICE_LOOKUP_LIMIT <= 0) return entries;

  const missingPriceEntries = allMissingPriceEntries.slice(
    0,
    MERCHANT_FEED_PRICE_LOOKUP_LIMIT
  );
  if (missingPriceEntries.length === 0) return entries;

  const codePrices = await lookupMerchantFeedPrices(
    missingPriceEntries,
    (entry) => [entry.code],
    { includeDirectLookup: false }
  );

  const articleLookupEntries = missingPriceEntries.filter(
    (entry) => entry.article && !hasResolvedPrice(codePrices, entry)
  );
  const articlePrices =
    articleLookupEntries.length > 0
      ? await lookupMerchantFeedPrices(
          articleLookupEntries,
          (entry) => [entry.article],
          { includeDirectLookup: false }
        )
      : {};

  let prices = {
    ...codePrices,
    ...articlePrices,
  };

  const directLookupEntries = missingPriceEntries
    .filter((entry) => !hasResolvedPrice(prices, entry))
    .slice(0, MERCHANT_FEED_DIRECT_PRICE_LOOKUP_LIMIT);

  if (directLookupEntries.length > 0) {
    const directPrices = await lookupMerchantFeedPrices(
      directLookupEntries,
      (entry) => [entry.article, entry.code],
      { includeDirectLookup: true }
    );

    prices = {
      ...prices,
      ...directPrices,
    };
  }

  if (Object.keys(prices).length === 0) return entries;

  return entries.map((entry) => {
    if (hasPositivePriceEuro(entry)) return entry;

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

// 1C names usually carry only the model ("Трос зчеплення Vectra A"), while
// buyers search make + model ("трос зчеплення opel vectra"): append the make
// of each fitment group whose model the name already mentions. Makes that
// only share the part (a VAG gasket listed for Porsche) stay out.
const MAX_TITLE_MAKES = 2;
const MAKE_SPELLINGS: Record<string, string[]> = {
  vw: ["vw", "volkswagen", "фольксваген"],
  volkswagen: ["vw", "volkswagen", "фольксваген"],
};
const titleWords = (value: string) =>
  new Set(value.toLocaleLowerCase("uk-UA").split(/[^\p{L}\p{N}]+/u).filter(Boolean));
const buildFitmentMakes = (fitmentLine: string | undefined, title: string) => {
  const fitment = fitmentLine ? splitProductFitmentLine(fitmentLine) : null;
  if (!fitment) return [];
  const words = titleWords(title);
  const makes: string[] = [];
  for (const group of fitment.groups) {
    const make = group.brand.trim();
    const key = make.toLocaleLowerCase("uk-UA");
    if (!make || makes.some((known) => known.toLocaleLowerCase("uk-UA") === key)) continue;
    if ((MAKE_SPELLINGS[key] ?? [key]).some((spelling) => words.has(spelling))) continue;
    const namesModel = group.models.some((model) => {
      const family = model.trim().split(/[\s/]+/)[0]?.toLocaleLowerCase("uk-UA") || "";
      return family.length >= 3 && !/^\d+$/.test(family) && words.has(family);
    });
    if (!namesModel) continue;
    makes.push(make);
    if (makes.length >= MAX_TITLE_MAKES) break;
  }
  return makes;
};

// Price bands for Shopping/Performance Max listing groups: cheap consumables
// and expensive assemblies convert at very different costs per click.
const buildPriceBandLabel = (priceUah: number) =>
  priceUah < 300
    ? "price_0_300"
    : priceUah < 1000
      ? "price_300_1000"
      : priceUah < 3000
        ? "price_1000_3000"
        : "price_3000_plus";

const toGoogleMerchantFeedItem = (
  entry: ProductSitemapEntry,
  siteUrl: string,
  euroRate: number,
  galleryImages: Map<string, string[]>,
  supplierCodes: Set<string>
): GoogleMerchantFeedItem | null => {
  const code = (entry.code || "").trim();
  if (!code) return null;

  const priceEuro = resolvePublicProductPriceEuro(entry);
  const priceUah = toPriceUah(priceEuro, euroRate);
  if (priceUah == null) return null;

  // Google Merchant Center policy requires the image to depict the actual
  // product. Photo-less items used to fall back to one shared generic photo
  // (/partson-mark-v3.webp) — hundreds of different SKUs pointing at the
  // exact same image, which reads as exactly the kind of generic/stock
  // image the policy prohibits and risks item- or account-level
  // disapprovals. Drop them from the ads feed instead; that same fallback
  // is still a reasonable on-site browsing compromise (used elsewhere via
  // getProductImagePath), just not fit for an ads feed. A product whose
  // only photos are its own gallery uploads stays in (see
  // resolveMerchantFeedImages).
  if (entry.hasPhoto !== true && !galleryImages.get(code)?.length) return null;

  const supplierOrder = !(entry.quantity > 0) && supplierCodes.has(code);

  const article = (entry.article || "").trim() || undefined;
  const productInput = {
    code,
    article,
    name: entry.name,
    producer: entry.producer,
    group: entry.group,
    subGroup: entry.subGroup,
    category: entry.category,
  };
  // Same stable URL as the product's JSON-LD, og:image and image sitemap, so
  // Merchant Center and Search see one URL per photo.
  const images = resolveMerchantFeedImages({
    siteUrl,
    hasCatalogPhoto: entry.hasPhoto === true,
    catalogPhotoPath: buildProductPhotoPath(productInput),
    gallery: galleryImages.get(code),
  });
  if (!images) return null;

  // Brand + article first: buyers on Shopping search by exactly that
  // ("bosch 0986424815"), and Google's own matching against its GTIN/MPN
  // catalog weighs the front of the title more heavily than the tail.
  const producer = productBrand(entry.producer);
  const visibleName = fixCatalogSpelling(buildVisibleProductName(entry.name || code));
  const baseTitle = [producer, article, visibleName].filter(Boolean).join(" ").trim() || visibleName;
  const titleMakes = buildFitmentMakes(entry.fitment, baseTitle);
  const title = (titleMakes.length ? `${baseTitle} — ${titleMakes.join(", ")}` : baseTitle).slice(0, 150);

  return {
    id: code,
    title,
    description: buildProductDescription({ ...entry, producer }, supplierOrder),
    link: `${siteUrl}${buildProductPath(productInput)}`,
    imageLink: images.imageLink,
    additionalImageLinks: images.additionalImageLinks,
    // Supplier stock ships within SUPPLIER_HANDLING_DAYS (declared in this
    // item's shipping); vehicle parts off the shelf are ordered from
    // distributors (backorder); see offer-availability.ts.
    availability: resolveOfferAvailability({ quantity: entry.quantity, supplierOrder, category: entry.category }),
    supplierOrder,
    condition: "new",
    price: `${priceUah.toFixed(2)} UAH`,
    priceEuro: priceEuro!,
    brand: producer,
    mpn: productMpn(article, code),
    gtin: productGtin(entry.gtin),
    productType: buildProductType(entry),
    googleProductCategory: getGoogleProductCategory(entry.category, entry.subGroup, entry.group),
    customLabel0: entry.producer?.trim() || undefined,
    customLabel1: entry.quantity > 0 ? "in_stock" : supplierOrder ? "supplier_1_3_days" : "backorder",
    customLabel2: buildPriceBandLabel(priceUah),
    // Top-level catalog section ("Гальмівна система", "Деталі для ТО"...).
    customLabel3: (entry.category || "").trim() || undefined,
  };
};

// Same terms as the product pages' OfferShippingDetails (shipping-policy.ts).
const buildShippingXml = (handling: { readonly min: number; readonly max: number }) => [
  "      <g:shipping>",
  `        <g:country>${SHIPPING_COUNTRY}</g:country>`,
  `        <g:service>${SHIPPING_SERVICE}</g:service>`,
  `        <g:price>${SHIPPING_RATE_UAH.toFixed(2)} UAH</g:price>`,
  `        <g:min_handling_time>${handling.min}</g:min_handling_time>`,
  `        <g:max_handling_time>${handling.max}</g:max_handling_time>`,
  `        <g:min_transit_time>${SHIPPING_TRANSIT_DAYS.min}</g:min_transit_time>`,
  `        <g:max_transit_time>${SHIPPING_TRANSIT_DAYS.max}</g:max_transit_time>`,
  "      </g:shipping>",
].join("\n");
const SHIPPING_XML = buildShippingXml(SHIPPING_HANDLING_DAYS);
const SUPPLIER_SHIPPING_XML = buildShippingXml(SUPPLIER_HANDLING_DAYS);

const buildGoogleMerchantFeedXml = (
  siteUrl: string,
  items: GoogleMerchantFeedItem[]
) => {
  const itemsXml = items
    .map((item) =>
      [
        "    <item>",
        `      <g:id>${escapeXml(item.id)}</g:id>`,
        `      <title>${escapeXml(item.title)}</title>`,
        `      <description>${escapeXml(item.description)}</description>`,
        `      <link>${escapeXml(item.link)}</link>`,
        `      <g:image_link>${escapeXml(item.imageLink)}</g:image_link>`,
        ...item.additionalImageLinks.map(
          (url) => `      <g:additional_image_link>${escapeXml(url)}</g:additional_image_link>`
        ),
        `      <g:availability>${escapeXml(item.availability)}</g:availability>`,
        item.availability === "backorder"
          ? `      <g:availability_date>${backorderAvailabilityDate()}</g:availability_date>`
          : null,
        `      <g:condition>${escapeXml(item.condition)}</g:condition>`,
        `      <g:price>${escapeXml(item.price)}</g:price>`,
        item.brand ? `      <g:brand>${escapeXml(item.brand)}</g:brand>` : null,
        item.mpn ? `      <g:mpn>${escapeXml(item.mpn)}</g:mpn>` : null,
        item.gtin ? `      <g:gtin>${item.gtin}</g:gtin>` : null,
        // Google identifies a product by its GTIN or by brand + MPN. A part
        // without a known maker (NO BRAND in 1C) has neither pair: say so
        // rather than leave Merchant Center to flag a missing identifier.
        item.gtin || (item.brand && item.mpn) ? null : "      <g:identifier_exists>no</g:identifier_exists>",
        item.productType
          ? `      <g:product_type>${escapeXml(item.productType)}</g:product_type>`
          : null,
        item.googleProductCategory
          ? `      <g:google_product_category>${escapeXml(item.googleProductCategory)}</g:google_product_category>`
          : null,
        item.supplierOrder ? SUPPLIER_SHIPPING_XML : SHIPPING_XML,
        item.customLabel0
          ? `      <g:custom_label_0>${escapeXml(item.customLabel0)}</g:custom_label_0>`
          : null,
        item.customLabel1
          ? `      <g:custom_label_1>${escapeXml(item.customLabel1)}</g:custom_label_1>`
          : null,
        item.customLabel2
          ? `      <g:custom_label_2>${escapeXml(item.customLabel2)}</g:custom_label_2>`
          : null,
        item.customLabel3
          ? `      <g:custom_label_3>${escapeXml(item.customLabel3)}</g:custom_label_3>`
          : null,
        "    </item>",
      ]
        .filter(Boolean)
        .join("\n")
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="${GOOGLE_BASE_NAMESPACE}">
  <channel>
    <title>PartsON Google Merchant Feed</title>
    <link>${escapeXml(siteUrl)}</link>
    <description>Товарний feed PartsON для Google Merchant Center.</description>
${itemsXml}
  </channel>
</rss>`;
};


export const getGoogleMerchantFeedSnapshot = async (options?: {
  siteUrl?: string;
  maxItems?: number | null;
}): Promise<GoogleMerchantFeedSnapshot> => {
  const siteUrl = normalizeSiteUrl(options?.siteUrl || process.env.NEXT_PUBLIC_SITE_URL);
  const requestedMaxItems =
    options?.maxItems === undefined ? MERCHANT_FEED_MAX_ITEMS : options.maxItems;
  const [euroRate, catalogEntries, galleryImages, supplierCodes] = await Promise.all([
    fetchConfirmedEuroRate(),
    getAllProductSitemapEntries({ includeSearchOnly: true }),
    getMerchantGalleryImages(),
    getSupplierAvailableCodes(),
  ]);
  if (euroRate == null) throw new Error("Cannot publish Merchant prices without a confirmed exchange rate");
  // The cron job also refreshes the organic sitemap. Only photographed
  // products (1C photo or own gallery uploads) can enter Merchant pricing,
  // XML and availability processing.
  const entries = catalogEntries.filter(
    entry => entry.hasPhoto === true || Boolean(galleryImages.get((entry.code || "").trim())?.length)
  );

  const maxItems =
    typeof requestedMaxItems === "number" &&
    Number.isFinite(requestedMaxItems) &&
    requestedMaxItems > 0
      ? Math.floor(requestedMaxItems)
      : null;
  const chunkSize = getMerchantFeedSourceChunkSize(maxItems);
  const items: GoogleMerchantFeedItem[] = [];
  const seenProductUrls = new Set<string>();
  let sourceCount = 0;

  for (let start = 0; start < entries.length; start += chunkSize) {
    if (maxItems != null && items.length >= maxItems) {
      break;
    }

    const sourceChunk = entries.slice(start, start + chunkSize);
    if (sourceChunk.length === 0) {
      continue;
    }

    sourceCount += sourceChunk.length;

    const pricedEntries = await enrichMerchantFeedPrices(sourceChunk);
    for (const entry of pricedEntries) {
      const item = toGoogleMerchantFeedItem(entry, siteUrl, euroRate, galleryImages, supplierCodes);
      if (!item || seenProductUrls.has(item.link)) {
        continue;
      }

      // Match the sitemap and route resolver: the first record owns a
      // canonical URL. Preserve all source records for exact-code lookups,
      // but never advertise a second price/stock state for that same page.
      seenProductUrls.add(item.link);
      items.push(item);
      if (maxItems != null && items.length >= maxItems) {
        break;
      }
    }
  }

  const xml = buildGoogleMerchantFeedXml(siteUrl, items);
  return {
    xml,
    pricing: createMerchantFeedPricing(xml, Object.fromEntries(items.map(item => [item.id, item.priceEuro]))),
    catalogEntries: catalogEntries.map(entry => ({ ...entry, priceEuro: resolvePublicProductPriceEuro(entry) })),
    itemCount: items.length,
    skippedCount: Math.max(0, sourceCount - items.length),
    sourceCount,
  };
};
