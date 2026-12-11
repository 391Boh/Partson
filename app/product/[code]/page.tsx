import { cache, Suspense } from "react";
import { firstAcceptedInOrder } from "app/lib/first-accepted";
import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import {
  BadgeCheck,
  ChevronRight,
  Hash,
  MapPin,
  MessageCircleQuestion,
  PackageSearch,
  ShieldCheck,
  Star,
  Truck,
} from "lucide-react";

import {
  type CatalogProduct,
  fetchCatalogProductsByArticle,
  fetchConfirmedEuroRate,
  fetchPromoAvailabilityByLookupKeys,
  findCatalogProductByCode,
  getFreshSnapshotProduct,
  findFullCatalogSnapshotProduct,
  confirmCatalogProductsMissing,
  fetchExactCatalogProductByLookup,
  isFullCatalogSnapshotWarm,
  toPriceUah,
  peekSnapshotProductDescription,
} from "app/lib/catalog-server";
import ProductImageWithFallback from "app/components/ProductImageWithFallback";
import ProductGallery from "app/components/ProductGallery";
import { fixCatalogSpelling } from "app/lib/catalog-label-format";
import { buildProductImageVariantPath, buildProductPhotoPath } from "app/lib/product-image-variant-path";
import { getProductSnapshotFitment } from "app/lib/product-sitemap";
import ProductIdentitySticky from "app/components/ProductIdentitySticky";
import ProductSectionNav from "app/components/ProductSectionNav";
import ProductNavBuyStrip from "app/components/ProductNavBuyStrip";
import ProductServiceLinks from "app/components/ProductServiceLinks";
import { informationSections } from "app/inform/section-config";
import ProductPageAdminEditGate from "app/components/ProductPageAdminEditGate";
import ProductRelatedItemsSection from "app/components/ProductRelatedItemsSection";
import ProductDescriptionServerCard, {
  startProductDescriptionLookup,
} from "app/components/ProductDescriptionServerCard";
import {
  buildCatalogCategoryPath,
  buildGroupItemPath,
  buildGroupPath,
  buildManufacturerPathFromLabel,
} from "app/lib/catalog-links";
import { PRODUCT_IMAGE_FALLBACK_PATH } from "app/lib/product-image-constants";
import { getGoogleProductCategory } from "app/lib/google-merchant-feed";
import {
  buildLegacyProductNameSlug,
  buildProductPath,
  buildProductNameSlug,
  buildVisibleCategoryLabel,
  buildVisibleProductName,
  extractProductCodeFromParam,
  extractProductRouteSlugsFromParam,
  parseAnalogCodesFromName,
  safeDecodeURIComponent,
} from "app/lib/product-url";
import {
  resolveProductCodeFromNameSlug,
  resolveProductCodeFromSeoRoute,
} from "app/lib/product-route-resolver";
import { CRITICAL_CSS_PRECEDENCE, resolveCriticalCssHref } from "app/lib/critical-css";
import { getSiteUrl } from "app/lib/site-url";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { buildProductFaqJsonLd } from "app/lib/product-faq";
import { buildPlainSeoSlug } from "app/lib/seo-slug";
import { normalizeProductDisplayName } from "app/lib/product-display-name";
import { buildProductMetaDescription, buildProductSeoTitle, buildProductImageAlt } from "app/lib/product-seo-copy";
import { getCatalogSelectionGuide } from "app/lib/catalog-selection-guide";
import { buildVisibleCatalogGroupName, isAccessoriesCatalogGroup } from "app/lib/catalog-group-label";
import { resolveWithTimeout } from "app/lib/resolve-with-timeout";
import { getProductEditOverride } from "app/lib/product-edit-overrides";
import { resolvePublicProductPriceEuro } from "app/lib/public-product-price";
import { buildProductSeoImages } from "app/lib/product-seo-images";
import { getProductFirestorePresence } from "app/lib/product-firestore-presence";
import { getProductPageGallery, getProductPageReviews } from "app/lib/product-page-extras";
import {
  getAllPricedProductSitemapEntries,
  getAllProductSitemapEntries,
  getAllProductSitemapSnapshotEntries,
  type ProductSitemapEntry,
} from "app/lib/product-sitemap";
import { getBrandLogoMap, resolveProducerLogo } from "app/lib/brand-logo";
import {
  type getProductReviewStats,
  type ProductReview,
} from "app/lib/reviews-server";
import { buildOfferShippingDetails, SHIPPING_HANDLING_DAYS, SUPPLIER_HANDLING_DAYS } from "app/lib/shipping-policy";
import { isSupplierAvailable } from "app/lib/supplier-availability";
import TelegramProductLink from "app/components/TelegramProductLink";

// 1C itself is documented (see ProductCard.tsx's DESCRIPTION_REQUEST_TIMEOUT_MS)
// to take 1.9-3.7s per call, even back-to-back, and oneC.js additionally
// queues requests past its per-endpoint concurrency limit (getEndpointConcurrencyLimit
// in app/api/_lib/oneC.js) — under real traffic a lookup can sit queued before
// it even starts. Every timeout below that gates whether a product is treated
// as "found" was previously tighter than that documented worst case, so any
// product could intermittently render as not-found under normal 1C latency —
// not just ones missing a price (which merely made it more likely by adding
// an extra round trip, see the enrichLookupCandidate fix in catalog-server.ts).
// ISR caches a successful render for an hour, so paying this cost occasionally
// is far cheaper than wrongly 404ing a real product.
// 1C internal product code: "00-00004175", or "РТ-00001873" for products
// created on the site.
const ONEC_PRODUCT_CODE_PATTERN = /^(?:\d{2,}|[А-ЯҐЄІЇ]{1,3})-\d{4,}$/u;
const PRODUCT_PAGE_ROUTE_DATA_TIMEOUT_MS = 4000;
const PRODUCT_PAGE_PRODUCT_LOOKUP_TIMEOUT_MS = 4000;
// Per request: set when a product lookup timed out or failed instead of
// answering. Such a request must not end in notFound() — ISR caches that 404
// for the whole revalidate period, so a product 1C was merely slow to find
// (under load, 4-30 s) stayed unreachable for everyone for an hour.
const getProductLookupState = cache(() => ({ inconclusive: false }));
const markProductLookupInconclusive = () => {
  getProductLookupState().inconclusive = true;
};
const PRODUCT_PAGE_ROUTE_RECOVERY_TIMEOUT_MS = 4000;
// fetchEuroRate answers instantly from its cache once warm; only the first
// render after a restart waits on the source. At 80ms that first render
// usually gave up and priced the page at the 50 UAH/EUR fallback, and ISR
// kept that wrong price in the HTML, the Offer markup and the snippet for an
// hour — a price mismatch Google reads as "don't show the price".
const PRODUCT_PAGE_SEO_EURO_RATE_TIMEOUT_MS = 1500;
const PRODUCT_PAGE_METADATA_ROUTE_DATA_TIMEOUT_MS = 4000;
// Both run concurrently via Promise.all below, so raising either only caps
// that one promise's own worst case — it doesn't add to the other's wait.
// 220-250ms was too tight for a real Firestore round-trip (a cold/network-
// bound admin-SDK read routinely exceeds that), which was silently dropping
// the gallery images array from SSR/JSON-LD on every render, not just slow
// ones — the client-side ProductGallery component does eventually recover
// via its own fetch, but the JSON-LD image list and first-paint gallery
// state were wrong far more often than intended.
const PRODUCT_PAGE_REVIEWS_TIMEOUT_MS = 900;
const PRODUCT_PAGE_GALLERY_TIMEOUT_MS = 900;

type ProductPageReviews = readonly [
  Awaited<ReturnType<typeof getProductReviewStats>>,
  ProductReview[] | null,
];

const loadProductPageReviews = (code: string) =>
  resolveWithTimeout<ProductPageReviews>(
    () => getProductPageReviews(code),
    [null, null],
    PRODUCT_PAGE_REVIEWS_TIMEOUT_MS
  );

const loadProductPageGallery = cache((code: string) =>
  resolveWithTimeout<string[] | null>(
    () => getProductPageGallery(code),
    null,
    PRODUCT_PAGE_GALLERY_TIMEOUT_MS
  ));
const STORE_PHONE_TEL = "+380634211851";
const shouldPreferSitemapProductLookup = true;

const parseProductStaticParamsLimit = (value: string | undefined) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.floor(numeric);
};

// Crawlers make up about 90% of product views, and every stale hit re-queries
// 1C. The purchase panel fetches the live price itself after hydration.
export const revalidate = 1800;
export const dynamicParams = true;

export async function generateStaticParams() {
  // Respect the documented build limit in production too. dynamicParams + ISR
  // keep every other product route available without pre-rendering thousands
  // of 1C-backed pages during a single build.
  const limit = parseProductStaticParamsLimit(process.env.SEO_PRODUCT_STATIC_PARAMS_LIMIT);
  if (limit <= 0) return [];

  try {
    const entries = await getAllPricedProductSitemapEntries();
    const seen = new Set<string>();
    const params: Array<{ code: string }> = [];

    for (const entry of entries) {
      if (!entry.code) continue;
      if (params.length >= limit) break;

      const productPath = buildProductPath({
        code: entry.code,
        article: entry.article,
        name: entry.name,
        producer: entry.producer,
        group: entry.group,
        subGroup: entry.subGroup,
        category: entry.category,
      });
      const code = safeDecodeURIComponent(productPath.replace(/^\/product\//, ""));
      const dedupeKey = code.toLocaleLowerCase("uk-UA");
      if (!code || seen.has(dedupeKey)) continue;

      seen.add(dedupeKey);
      params.push({ code });
    }

    return params;
  } catch {
    return [];
  }
}

const ProductPurchasePanelClient = dynamic(
  () => import("app/components/ProductPurchasePanelClient"),
  {
    loading: () => (
      <section className="overflow-hidden rounded-[22px] border border-slate-200 bg-white shadow-[0_18px_46px_rgba(15,23,42,0.08)] sm:rounded-[24px]">
        <div className="grid gap-4 p-4 sm:p-5 xl:grid-cols-[minmax(190px,0.72fr)_minmax(290px,1.28fr)] xl:items-center xl:gap-6">
          <div>
            <div className="h-3 w-20 animate-pulse rounded-full bg-sky-100 motion-reduce:animate-none" />
            <div className="mt-2 h-10 w-44 animate-pulse rounded-xl bg-slate-100 motion-reduce:animate-none" />
            <div className="mt-3 h-7 w-36 animate-pulse rounded-full bg-emerald-50 motion-reduce:animate-none" />
          </div>
          <div className="xl:border-l xl:border-slate-200 xl:pl-6">
            <div className="h-4 w-11/12 animate-pulse rounded-full bg-slate-100 motion-reduce:animate-none" />
            <div className="mt-3 h-[52px] animate-pulse rounded-[16px] bg-slate-100 motion-reduce:animate-none" />
          </div>
        </div>
        <div className="grid border-t border-slate-200 bg-slate-50/80 sm:grid-cols-2">
          <div className="h-[62px] border-b border-slate-200 sm:border-b-0 sm:border-r" />
          <div className="h-[62px]" />
        </div>
      </section>
    ),
  }
);

const ProductDescriptionClientCard = dynamic(
  () => import("app/components/ProductDescriptionClientCard"),
  {
    loading: () => (
      <section className="overflow-hidden rounded-[22px] border border-sky-100 bg-white/92 p-3 shadow-[0_18px_42px_rgba(15,23,42,0.06)] ring-1 ring-white/80 sm:rounded-[24px] sm:p-4">
        <div className="flex items-end justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <div className="h-3 w-20 animate-pulse rounded-full bg-sky-100" />
            <div className="mt-2 h-6 w-56 max-w-full animate-pulse rounded-full bg-slate-100" />
          </div>
          <div className="h-8 w-28 animate-pulse rounded-[12px] bg-slate-100" />
        </div>
        <div className="mt-3 space-y-2">
          <div className="h-4 w-full animate-pulse rounded-full bg-slate-100" />
          <div className="h-4 w-11/12 animate-pulse rounded-full bg-slate-100" />
          <div className="h-4 w-3/4 animate-pulse rounded-full bg-slate-100" />
        </div>
      </section>
    ),
  }
);

const OpenChatButton = dynamic(() => import("app/components/OpenChatButton"), {
  loading: () => (
    <span className="inline-flex h-9 w-9 rounded-[12px] border border-sky-100 bg-sky-50" />
  ),
});

// The section streams in after the rest of the page; an empty fallback let it
// pop in at ~320px and push the footer down (CLS). Reserve the height of its
// empty state, which is what most products render.
const ProductReviewsSection = dynamic(
  () => import("app/components/ProductReviewsSection"),
  { loading: () => <div aria-hidden="true" className="min-h-[366px] min-[380px]:min-h-[328px] sm:min-h-[312px]" /> }
);

const ProductFaqSection = dynamic(
  () => import("app/components/ProductFaqSection"),
  {
    loading: () => (
      <div className="overflow-hidden rounded-[22px] border border-teal-100 bg-white/92 p-3 shadow-[0_18px_42px_rgba(15,23,42,0.06)] ring-1 ring-white/80 sm:rounded-[24px] sm:p-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <div className="h-9 w-9 shrink-0 animate-pulse rounded-xl bg-teal-100" />
          <div className="h-6 w-56 max-w-full animate-pulse rounded-full bg-slate-100" />
        </div>
        <div className="mt-3 space-y-2">
          <div className="h-4 w-full animate-pulse rounded-full bg-slate-100" />
          <div className="h-4 w-11/12 animate-pulse rounded-full bg-slate-100" />
        </div>
      </div>
    ),
  }
);

const ProductDeferredRecommendations = dynamic(
  () => import("app/components/ProductDeferredRecommendations"),
  { loading: () => null }
);

const ProductRelatedItemsFallback = () => (
  <section aria-label="Завантаження аналогів" aria-busy="true" className="product-analogs">
    <div className="h-3 w-32 animate-pulse rounded-full bg-sky-100 motion-reduce:animate-none" />
    <div className="mt-2 h-6 w-64 max-w-full animate-pulse rounded-full bg-slate-100 motion-reduce:animate-none" />
    <div className="mt-2 h-4 w-96 max-w-full animate-pulse rounded-full bg-slate-100 motion-reduce:animate-none" />
    <div className="mt-4 h-[54px] animate-pulse rounded-xl border border-slate-100 bg-white motion-reduce:animate-none" />
    <div className="product-analogs-tabs product-analogs-tabs-skeleton mt-[18px]" aria-hidden="true">
      <span />
      <span />
    </div>
    <div className="mt-3 grid grid-flow-col grid-rows-1 auto-cols-[150px] gap-2.5 overflow-hidden sm:auto-cols-[168px] sm:gap-3 lg:auto-cols-[180px]">
      {Array.from({ length: 4 }).map((_, index) => (
        <div
          key={index}
          className="h-[166px] animate-pulse rounded-[16px] border border-slate-200 bg-slate-100 motion-reduce:animate-none"
        />
      ))}
    </div>
  </section>
);

interface ProductPageParams {
  code: string;
}

interface ProductPageProps {
  params: Promise<ProductPageParams>;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeLandingValue = (value: string | null | undefined) =>
  (value || "").replace(/\s+/g, " ").trim();

const buildProductGroupLandingFallbackPath = (
  productCategory: string,
  productGroup: string
) => {
  const normalizedCategory = normalizeLandingValue(productCategory);
  const normalizedGroup = normalizeLandingValue(productGroup);

  if (
    normalizedCategory &&
    normalizedGroup &&
    normalizedCategory.toLocaleLowerCase("uk-UA") !==
      normalizedGroup.toLocaleLowerCase("uk-UA")
  ) {
    return buildGroupItemPath(
      buildPlainSeoSlug(normalizedCategory),
      buildPlainSeoSlug(normalizedGroup)
    );
  }

  if (normalizedGroup) {
    return buildGroupPath(normalizedGroup);
  }

  if (normalizedCategory) {
    return buildGroupPath(normalizedCategory);
  }

  return "/groups";
};

const buildPureProductName = (
  value: string,
  hints?: {
    producer?: string;
    article?: string;
    name?: string;
    group?: string;
    subGroup?: string;
  }
) => {
  // Display only: canonical URLs are built from the raw 1C name.
  const baseName = fixCatalogSpelling(buildVisibleProductName(value));
  if (!baseName) return "Товар";

  const loweredBaseName = baseName.toLowerCase();
  const buyPrefixIndex = loweredBaseName.indexOf("купити ");
  const articleMarkerIndex = loweredBaseName.indexOf(" артикул ");
  const categoryMarkerIndex = loweredBaseName.indexOf(" у категор");

  // Handles common generated heading pattern: "Купити <NAME> артикул <...> у категорії <...>".
  if (buyPrefixIndex !== -1) {
    const nameStart = buyPrefixIndex + "купити ".length;
    const stopCandidates = [articleMarkerIndex, categoryMarkerIndex].filter(
      (index) => index > nameStart
    );
    const nameEnd = stopCandidates.length > 0 ? Math.min(...stopCandidates) : baseName.length;
    const extracted = baseName.slice(nameStart, nameEnd).replace(/\s{2,}/g, " ").trim();
    if (extracted) {
      return normalizeProductDisplayName(extracted);
    }
  }

  let cleaned = baseName
    .replace(/^купити\s+/iu, "")
    .replace(/\s*\|\s*.+$/u, "")
    .replace(/\s+[—-]\s*(артикул|код|виробник)\b.*$/iu, "")
    .replace(/\s+артикул\s+[^\s,;|/]+/giu, "")
    .replace(/\s+у\s+категорі[їи]\s+.+$/iu, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const normalizedArticle = (hints?.article || "").trim();
  if (normalizedArticle) {
    const articleRegex = new RegExp(
      `(?:\\s*[—-]?\\s*артикул\\s*)?${escapeRegExp(normalizedArticle)}\\b`,
      "iu"
    );
    cleaned = cleaned.replace(articleRegex, "").replace(/\s{2,}/g, " ").trim();
  }

  const normalizedProducer = (hints?.producer || "").trim();
  if (normalizedProducer) {
    const producerTailRegex = new RegExp(
      `(?:\\s*[-/,]?\\s*)${escapeRegExp(normalizedProducer)}$`,
      "iu"
    );
    cleaned = cleaned.replace(producerTailRegex, "").replace(/\s{2,}/g, " ").trim();
  }

  const categoryLabel = buildVisibleProductName(
    (hints?.subGroup || hints?.group || "").trim()
  );
  if (categoryLabel && categoryLabel !== "Товар") {
    const categoryTailRegex = new RegExp(
      `\\s*(?:у\\s+категорі[їи]\\s+)?${escapeRegExp(categoryLabel)}$`,
      "iu"
    );
    cleaned = cleaned.replace(categoryTailRegex, "").replace(/\s{2,}/g, " ").trim();
  }

  return normalizeProductDisplayName(cleaned || baseName);
};

const buildReadableNameFromSlugSource = (value: string) => {
  const normalized = safeDecodeURIComponent(value || "").trim();
  if (!normalized) return "";

  return normalized
    .replace(/--/g, " ")
    .replace(/_/g, " ")
    .replace(/(?<=\p{L})-(?=\p{L})/gu, " ")
    .replace(/(?<=\p{L})-(?=\d)/gu, " ")
    .replace(/(?<=\d)-(?=\p{L})/gu, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
};

const buildFrontendProductHeading = (
  value: string,
  hints?: {
    producer?: string;
    article?: string;
    group?: string;
    subGroup?: string;
  }
) => {
  // Display only: canonical URLs are built from the raw 1C name.
  const baseName = fixCatalogSpelling(buildVisibleProductName(value));
  if (!baseName) return "Товар";

  let cleaned = baseName;

  // Strip common generated wrapper from UI heading only.
  cleaned = cleaned.replace(/^\s*купити\s+/iu, "").trim();

  const markerMatch = cleaned.match(/\s+(артикул|у\s+категорі[їи])\b/iu);
  if (markerMatch && typeof markerMatch.index === "number") {
    cleaned = cleaned.slice(0, markerMatch.index).trim();
  }

  const normalizedArticle = (hints?.article || "").trim();
  if (normalizedArticle) {
    cleaned = cleaned
      .replace(
        new RegExp(
          `(?:\\s*[—-]?\\s*артикул\\s*)?${escapeRegExp(normalizedArticle)}\\b`,
          "iu"
        ),
        ""
      )
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  const normalizedProducer = (hints?.producer || "").trim();
  if (normalizedProducer) {
    cleaned = cleaned
      .replace(new RegExp(`\\b${escapeRegExp(normalizedProducer)}\\b$`, "iu"), "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  const categoryLabel = buildVisibleProductName(
    (hints?.subGroup || hints?.group || "").trim()
  );
  if (categoryLabel && categoryLabel !== "Товар") {
    cleaned = cleaned
      .replace(new RegExp(`\\b${escapeRegExp(categoryLabel)}\\b$`, "iu"), "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  return cleaned ? normalizeProductDisplayName(cleaned) : buildPureProductName(value, hints);
};

const buildCatalogProductFromSitemapEntry = (
  entry: ProductSitemapEntry
): CatalogProduct => ({
  code: (entry.code || entry.article || "").trim(),
  article: (entry.article || "").trim(),
  name: (entry.name || entry.article || entry.code || "Товар").trim(),
  producer: (entry.producer || "").trim(),
  quantity: Number.isFinite(entry.quantity) ? Math.max(0, entry.quantity) : 0,
  priceEuro:
    typeof entry.priceEuro === "number" &&
    Number.isFinite(entry.priceEuro) &&
    entry.priceEuro > 0
      ? entry.priceEuro
      : entry.priceEuro === null
        ? null
        : undefined,
  group: (entry.group || "").trim(),
  subGroup: (entry.subGroup || "").trim(),
  category: (entry.category || "").trim(),
  hasPhoto: entry.hasPhoto,
});

const buildProductJsonLd = (options: {
  name: string;
  visibleName: string;
  description: string;
  code: string;
  article: string;
  producer: string;
  group: string;
  subGroup: string;
  category?: string;
  quantity: number;
  priceUah: number | null;
  canonicalUrl: string;
  imageUrls: string[];
  aggregateRating?: { ratingCount: number; avgRating: number };
  reviews?: ProductReview[];
  /** Not in the store but deliverable by the supplier (supplier-availability.ts). */
  supplierOrder?: boolean;
}) => {
  const {
    name,
    visibleName,
    description,
    code,
    article,
    producer,
    group,
    subGroup,
    quantity,
    priceUah,
    canonicalUrl,
    imageUrls,
    aggregateRating,
    reviews = [],
    supplierOrder = false,
  } = options;

  const offers =
    priceUah != null
      ? {
          "@type": "Offer",
          "@id": `${canonicalUrl}#offer`,
          priceCurrency: "UAH",
          price: String(priceUah),
          // Same as the Merchant feed: supplier stock is sellable with the
          // longer handling time declared in shippingDetails below.
          availability:
            quantity > 0 || supplierOrder
              ? "https://schema.org/InStock"
              : "https://schema.org/OutOfStock",
          itemCondition: "https://schema.org/NewCondition",
          inventoryLevel:
            quantity > 0
              ? {
                  "@type": "QuantitativeValue",
                  value: quantity,
                }
              : undefined,
          seller: {
            "@type": "Organization",
            name: "PartsON",
            url: new URL("/", canonicalUrl).toString(),
            telephone: STORE_PHONE_TEL,
            address: {
              "@type": "PostalAddress",
              streetAddress: "вул. Перфецького, 8",
              addressLocality: "Львів",
              addressCountry: "UA",
            },
          },
          url: canonicalUrl,
          // Google's Product rich-result guidelines recommend a return policy
          // on the offer; without one, some Search surfaces suppress the
          // price/availability display entirely. Mirrors the real policy on
          // /inform/returns (14-day window for unopened, uninstalled goods,
          // per the Ukrainian consumer-protection law cited there). The buyer
          // pays return shipping for goods that simply did not fit.
          shippingDetails: buildOfferShippingDetails(
            quantity > 0 || !supplierOrder ? SHIPPING_HANDLING_DAYS : SUPPLIER_HANDLING_DAYS
          ),
          hasMerchantReturnPolicy: {
            "@type": "MerchantReturnPolicy",
            applicableCountry: "UA",
            returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
            merchantReturnDays: 14,
            returnFees: "https://schema.org/ReturnFeesCustomerResponsibility",
            returnMethod: [
              "https://schema.org/ReturnByMail",
              "https://schema.org/ReturnInStore",
            ],
            merchantReturnLink: new URL("/inform/returns", canonicalUrl).toString(),
          },
        }
      : undefined;

  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${canonicalUrl}#product`,
    name: visibleName || name,
    alternateName: visibleName && visibleName !== name ? name.replace(/(\S)\(/u, "$1 (").replace(/\s+/g, " ").trim() : undefined,
    description,
    url: canonicalUrl,
    mainEntityOfPage: { "@id": `${canonicalUrl}#page` },
    // Non-parts retain their descriptive category without a false taxonomy override.
    category: getGoogleProductCategory(options.category) || options.category || group || undefined,
    image: Array.from(new Set(imageUrls.filter(Boolean))).map((url, index) => ({
      "@type": "ImageObject",
      "@id": index === 0 ? `${canonicalUrl}#primary-image` : `${canonicalUrl}#image-${index}`,
      url,
      contentUrl: url,
      representativeOfPage: index === 0 ? true : undefined,
      caption: `${visibleName || name}${article && !(visibleName || name).includes(article) ? ` — артикул ${article}` : ""}`,
    })),
    sku: code || article || undefined,
    mpn: article || undefined,
    brand: producer ? { "@type": "Brand", name: producer } : undefined,
    manufacturer: producer ? { "@type": "Organization", name: producer } : undefined,
    identifier: [
      code
        ? {
            "@type": "PropertyValue",
            propertyID: "code",
            value: code,
          }
        : null,
      article
        ? {
            "@type": "PropertyValue",
            propertyID: "article",
            value: article,
          }
        : null,
    ].filter(Boolean),
    additionalProperty: [
      group
        ? {
            "@type": "PropertyValue",
            name: "Група",
            value: group,
          }
        : null,
      subGroup
        ? {
            "@type": "PropertyValue",
            name: "Підгрупа",
            value: subGroup,
          }
        : null,
    ].filter(Boolean),
    offers,
    ...(aggregateRating && aggregateRating.ratingCount >= 3
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: aggregateRating.avgRating.toFixed(1),
            reviewCount: String(aggregateRating.ratingCount),
            bestRating: "5",
            worstRating: "1",
          },
        }
      : {}),
    ...(reviews.length > 0
      ? {
          review: reviews.slice(0, 5).map((review) => ({
            "@type": "Review",
            author: {
              "@type": "Person",
              name: review.authorName || "Анонімний покупець",
            },
            reviewRating: {
              "@type": "Rating",
              ratingValue: String(review.rating),
              bestRating: "5",
              worstRating: "1",
            },
            datePublished: review.createdAt?.slice(0, 10) || undefined,
            reviewBody: review.comment || undefined,
          })),
        }
      : {}),
  };
};

const buildProductItemPageJsonLd = (options: {
  siteUrl: string;
  canonicalUrl: string;
  name: string;
  description: string;
  imageUrl: string;
  hasProductSchema: boolean;
}) => {
  const { siteUrl, canonicalUrl, name, description, imageUrl, hasProductSchema } = options;

  return {
    "@context": "https://schema.org",
    "@type": "ItemPage",
    inLanguage: "uk-UA",
    "@id": `${canonicalUrl}#page`,
    url: canonicalUrl,
    name,
    description,
    isPartOf: {
      "@type": "WebSite",
      name: "PartsON",
      url: siteUrl,
    },
    ...(imageUrl
      ? {
          primaryImageOfPage: {
            "@type": "ImageObject",
            "@id": `${canonicalUrl}#primary-image`,
            url: imageUrl,
            contentUrl: imageUrl,
            caption: name,
            representativeOfPage: true,
          },
        }
      : {}),
    mainEntity: hasProductSchema
      ? {
          "@id": `${canonicalUrl}#product`,
        }
      : undefined,
  };
};

const buildProductBreadcrumbJsonLd = (options: {
  siteUrl: string;
  canonicalUrl: string;
  name: string;
  topCategoryName?: string;
  topCategoryPath?: string | null;
  groupName?: string;
  groupPath?: string | null;
  subGroupName?: string;
  subGroupPath?: string | null;
}) => {
  const {
    siteUrl,
    canonicalUrl,
    name,
    topCategoryName,
    topCategoryPath,
    groupName,
    groupPath,
    subGroupName,
    subGroupPath,
  } = options;

  const itemListElement = [
    {
      "@type": "ListItem",
      position: 1,
      name: "Головна",
      item: siteUrl,
    },
    {
      "@type": "ListItem",
      position: 2,
      name: "Каталог",
      item: `${siteUrl}/katalog`,
    },
  ];

  if (topCategoryName && topCategoryPath) {
    itemListElement.push({
      "@type": "ListItem",
      position: itemListElement.length + 1,
      name: topCategoryName,
      item: `${siteUrl}${topCategoryPath}`,
    });
  }

  if (groupName && groupPath) {
    itemListElement.push({
      "@type": "ListItem",
      position: itemListElement.length + 1,
      name: groupName,
      item: `${siteUrl}${groupPath}`,
    });
  }

  if (
    subGroupName &&
    subGroupPath &&
    subGroupName.toLowerCase() !== (groupName || "").toLowerCase()
  ) {
    itemListElement.push({
      "@type": "ListItem",
      position: itemListElement.length + 1,
      name: subGroupName,
      item: `${siteUrl}${subGroupPath}`,
    });
  }

  itemListElement.push({
    "@type": "ListItem",
    position: itemListElement.length + 1,
    name,
    item: canonicalUrl,
  });

  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement,
  };
};

const findCatalogProductByArticleFast = async (value: string) => {
  const normalized = (value || "").trim();
  if (!normalized) return null;

  const byArticle = await fetchCatalogProductsByArticle(normalized, {
    limit: 4,
    timeoutMs: 480,
    retries: 0,
    retryDelayMs: 100,
    cacheTtlMs: 1000 * 20,
    exactOnly: true,
  });
  if (byArticle.length === 0) return null;

  const target = normalized.toLowerCase();
  return (
    byArticle.find((item) => item.article.trim().toLowerCase() === target) ||
    byArticle.find((item) => item.code.trim().toLowerCase() === target) ||
    byArticle[0] ||
    null
  );
};

const FAST_PRODUCT_CATALOG_LOOKUP_OPTIONS = {
  lookupLimit: 10,
  fallbackPages: 1,
  pageSize: 24,
  timeoutMs: 820,
  retries: 0,
  retryDelayMs: 100,
  cacheTtlMs: 1000 * 20,
};
const DEEP_PRODUCT_CATALOG_LOOKUP_OPTIONS = {
  lookupLimit: 14,
  fallbackPages: 1,
  pageSize: 28,
  timeoutMs: 1050,
  retries: 0,
  retryDelayMs: 100,
  cacheTtlMs: 1000 * 60 * 10,
};
const getCatalogProductUncached = async (code: string) => {
  const snapshotProduct = getFreshSnapshotProduct(code);
  if (snapshotProduct) return snapshotProduct;

  const initialMatch = await getFirstResolvedNonNull([
    findCatalogProductByCode(code, FAST_PRODUCT_CATALOG_LOOKUP_OPTIONS).catch(
      () => null
    ),
    findCatalogProductByArticleFast(code).catch(() => null),
  ]);
  if (initialMatch) return initialMatch;

  // Reliability fallback: use default deep lookup only when fast sources miss.
  return findCatalogProductByCode(code, DEEP_PRODUCT_CATALOG_LOOKUP_OPTIONS).catch(
    () => null
  );
};

// No unstable_cache here — ISR (revalidate=3600) + oneC.js in-memory cache are sufficient.
// unstable_cache with a 900s TTL would prevent admin edits from showing immediately
// because revalidateTag has a race condition with router.refresh() in Next.js 16.
// After clearOneCCacheForProduct() + revalidatePath(), the next RSC render fetches fresh.
const getCatalogProduct = cache(getCatalogProductUncached);

// Cross-reference/OEM codes live in parentheses in the raw 1C name (e.g. "(LIN030104/AD030213)")
// and get stripped everywhere else — pull them out so they're still searchable as keywords.
const extractParentheticalKeywordTokens = (rawName: string) => {
  const matches = (rawName || "").match(/\(([^)]*)\)/g) || [];
  const tokens: string[] = [];

  for (const match of matches) {
    const inner = match.slice(1, -1);
    for (const part of inner.split(/[/,;|]+/)) {
      const trimmed = part.trim();
      if (trimmed.length >= 3 && !tokens.includes(trimmed)) tokens.push(trimmed);
    }
  }

  return tokens;
};

const buildProductSeoKeywords = (options: {
  productName: string;
  article: string;
  code: string;
  producer: string;
  category: string;
  description?: string;
  rawName?: string;
}) => {
  const { productName, article, code, producer, category, description, rawName } = options;

  const descriptionWords: string[] = [];
  if (description) {
    const stopWords = new Set(["що", "для", "при", "або", "але", "від", "під", "над", "між", "без", "про", "через", "після", "перед", "його", "яких", "якій", "також", "може", "якщо", "цього", "буде", "були", "щоб", "своє", "коли", "яке", "який", "інші", "всіх", "такі", "деякі", "дана", "даний", "цими"]);
    const words = description
      .split(/[\s,\.;\:\!\?\/\(\)\-–—«»"']+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 4 && !stopWords.has(w.toLowerCase()) && !/^\d+$/.test(w));
    for (const word of words) {
      if (!descriptionWords.includes(word)) descriptionWords.push(word);
    }
  }

  const crossReferenceTokens = extractParentheticalKeywordTokens(rawName || "");

  const entries = [
    productName,
    article ? `${productName} ${article}` : null,
    producer ? `${productName} ${producer}` : null,
    category ? `${productName} ${category}` : null,
    article ? `${article} купити` : null,
    code && code !== article ? `${code} купити` : null,
    producer ? `${producer} запчастини` : null,
    category ? `${category} купити` : null,
    ...crossReferenceTokens,
    ...descriptionWords,
    "автозапчастини Львів",
    "підбір запчастин за VIN",
    "PartsON",
  ];

  return Array.from(
    new Set(
      entries
        .map((entry) => (entry || "").replace(/\s+/g, " ").trim())
        .filter(Boolean)
    )
  ).slice(0, 20);
};

const getFirstResolvedNonNull = async <T,>(promises: Array<Promise<T | null>>) => {
  if (promises.length === 0) return null;

  const attempts = promises.map((promise, index) =>
    Promise.resolve(promise)
      .then((value) => ({ index, value }))
      .catch(() => ({ index, value: null as T | null }))
  );

  const pending = new Set<number>(attempts.map((_, index) => index));
  while (pending.size > 0) {
    const result = await Promise.race(
      Array.from(pending, (index) => attempts[index])
    );
    pending.delete(result.index);
    if (result.value != null) {
      return result.value;
    }
  }

  return null;
};

const toPositiveNumberOrNull = (value: unknown) => {
  const numeric = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
};

const getProductSeoEuroRate = cache(async () =>
  resolveWithTimeout<number | null>(() => fetchConfirmedEuroRate(), null, PRODUCT_PAGE_SEO_EURO_RATE_TIMEOUT_MS)
);

const resolveProductSeoPrice = cache(
  async (
    code: string,
    inlinePriceEuro: number | null | undefined
  ): Promise<{
    priceEuro: number | null;
    priceUah: number | null;
    euroRate: number | null;
  }> => {
    const inlinePrice = resolvePublicProductPriceEuro({ code, priceEuro: inlinePriceEuro });
    if (inlinePrice == null) {
      return { priceEuro: null, priceUah: null, euroRate: null };
    }

    const priceEuro = inlinePrice;
    const euroRate = await getProductSeoEuroRate();
    const priceUah = euroRate != null ? toPriceUah(priceEuro, euroRate) : null;

    return {
      priceEuro,
      priceUah,
      euroRate,
    };
  }
);

// ProductPurchasePanelClient used to learn "has an active promo" only from
// its own client-side fetch, firing after mount — for any product with a
// promo, that inserted the whole discount-teaser badge into the DOM well
// after first paint, shifting everything below it (a real, measured CLS
// source on this page). Resolving it here, alongside the price the panel
// already gets as an initial prop, lets the very first render — SSR and
// hydration alike — already include the badge, so nothing shifts in later.
const PRODUCT_PAGE_PROMO_TEASER_TIMEOUT_MS = 900;
const resolveProductPromoTeaser = cache(
  async (
    lookupKeys: string[]
  ): Promise<{ hasPromo: boolean; promoPercent: number | null; resolved: boolean }> => {
    if (lookupKeys.length === 0) return { hasPromo: false, promoPercent: null, resolved: true };

    const result = await resolveWithTimeout(
      () =>
        fetchPromoAvailabilityByLookupKeys(lookupKeys, {
          timeoutMs: PRODUCT_PAGE_PROMO_TEASER_TIMEOUT_MS,
          cacheTtlMs: 1000 * 60 * 5,
        }),
      null,
      PRODUCT_PAGE_PROMO_TEASER_TIMEOUT_MS
    );
    // null = timed out: unknown, so the panel asks again client-side.
    const match = result
      ? Object.values(result).find((entry) => entry.hasPromo === true)
      : undefined;

    return {
      hasPromo: Boolean(match),
      promoPercent: typeof match?.promoPercent === "number" ? match.promoPercent : null,
      resolved: result !== null,
    };
  }
);

type CanonicalProductFields = {
  code: string;
  article: string;
  name: string;
  producer: string;
  group?: string;
  subGroup?: string;
  category?: string;
};

// The fields that name the product's page; its stable photo URL is named
// from the same ones, so both always carry the same slug.
const toCanonicalProductInput = (product: CanonicalProductFields, fallbackCode: string) => ({
  code: product.code || fallbackCode,
  article: product.article,
  name: product.name,
  producer: product.producer,
  group: product.group,
  subGroup: product.subGroup,
  category: product.category,
});

const buildCanonicalProductPath = (product: CanonicalProductFields, fallbackCode: string) =>
  buildProductPath(toCanonicalProductInput(product, fallbackCode));

const extractLookupTokensFromSeoNameSlug = (rawNameSlug: string) => {
  const normalized = safeDecodeURIComponent(rawNameSlug || "").trim().toLowerCase();
  if (!normalized) return [] as string[];

  const parts = normalized.split("-").map((entry) => entry.trim()).filter(Boolean);
  if (parts.length === 0) return [] as string[];

  const tokens = new Set<string>();
  const addLookupToken = (
    token: string,
    options?: { minLength?: number; requireDigit?: boolean }
  ) => {
    const normalizedToken = token.replace(/^-+|-+$/g, "").trim();
    const minLength = options?.minLength ?? 3;
    if (normalizedToken.length < minLength) return;
    if (options?.requireDigit && !/\d/.test(normalizedToken)) return;
    tokens.add(normalizedToken);
  };

  for (const part of parts) {
    addLookupToken(part, { requireDigit: true });
  }

  for (let tailSize = 1; tailSize <= 6; tailSize += 1) {
    if (parts.length < tailSize) continue;
    const tailParts = parts.slice(-tailSize);
    const minLength = tailSize === 1 ? 3 : 5;
    for (const separator of ["", "-", ".", "/", " "]) {
      addLookupToken(tailParts.join(separator), { minLength });
    }
  }

  return Array.from(tokens);
};

const extractPrimaryLookupTokenFromSeoNameSlug = (rawNameSlug: string) => {
  const normalized = safeDecodeURIComponent(rawNameSlug || "").trim().toLowerCase();
  if (!normalized) return "";

  const parts = normalized.split("-").map((entry) => entry.trim()).filter(Boolean);
  for (let tailSize = Math.min(6, parts.length); tailSize >= 2; tailSize -= 1) {
    const tailParts = parts.slice(-tailSize);
    const isNumericCodeTail = tailParts.every((part) => /^\d+$/.test(part));
    if (!isNumericCodeTail) continue;

    const hyphenatedCode = tailParts.join("-");
    if (hyphenatedCode.length >= 5) return hyphenatedCode;
    const compactCode = tailParts.join("");
    if (compactCode.length >= 5) return compactCode;
  }

  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const token = parts[index];
    if (token.length < 3) continue;
    if (!/\d/.test(token)) continue;
    return token;
  }

  for (let tailSize = Math.min(6, parts.length); tailSize >= 1; tailSize -= 1) {
    const tailParts = parts.slice(-tailSize);
    const lookupToken = tailParts.join(tailSize === 1 ? "" : "-");
    if (lookupToken.length >= (tailSize === 1 ? 3 : 5)) {
      return lookupToken;
    }
  }

  return "";
};

const doesProductMatchSeoNameSlug = (
  product: NonNullable<Awaited<ReturnType<typeof getCatalogProductUncached>>>,
  rawNameSlug: string
) => {
  const requestedSlug = safeDecodeURIComponent(rawNameSlug || "").trim().toLowerCase();
  if (!requestedSlug) return false;

  const canonicalSlug = buildProductNameSlug(product).toLowerCase();
  const legacySlug = buildLegacyProductNameSlug(product).toLowerCase();
  const requestedParts = requestedSlug.split("-").filter(Boolean);
  const canUsePrefixMatch = requestedParts.length >= 2 && requestedSlug.length >= 8;

  return (
    canonicalSlug === requestedSlug ||
    legacySlug === requestedSlug ||
    (canUsePrefixMatch &&
      (canonicalSlug.startsWith(`${requestedSlug}-`) ||
        legacySlug.startsWith(`${requestedSlug}-`)))
  );
};

type ResolvedProductRouteData = {
  code: string;
  isSeoRoute: boolean;
  product: Awaited<ReturnType<typeof getCatalogProductUncached>> | null;
};

// Every way the slug can end in the product's article. buildProductPath
// appends the article last, but a name ending in a number makes the split
// ambiguous: "…-master-2-5dci-06-10892" is article 10892, yet the primary
// token alone reads "06-10892", so that product's page always 404'd. The
// primary reading stays first (an article like "1170-300-400" keeps
// priority), then each shorter all-numeric tail down to the last segment.
const extractArticleTailTokensFromSeoNameSlug = (rawNameSlug: string) => {
  const normalized = safeDecodeURIComponent(rawNameSlug || "").trim().toLowerCase();
  const parts = normalized.split("-").map((entry) => entry.trim()).filter(Boolean);
  const tokens: string[] = [];
  const add = (token: string) => {
    if (token && isPlausibleProductLookupToken(token) && !tokens.includes(token)) tokens.push(token);
  };
  add(extractPrimaryLookupTokenFromSeoNameSlug(rawNameSlug));
  for (let tailSize = Math.min(6, parts.length); tailSize >= 2; tailSize -= 1) {
    const tailParts = parts.slice(-tailSize);
    if (tailParts.every((part) => /^\d+$/.test(part))) add(tailParts.join("-"));
  }
  const last = parts[parts.length - 1] || "";
  if (/\d/.test(last)) add(last);
  return tokens;
};

const buildUniqueLookupTokens = (rawNameSlug: string) =>
  [
    ...extractArticleTailTokensFromSeoNameSlug(rawNameSlug),
    ...extractLookupTokensFromSeoNameSlug(rawNameSlug),
  ].filter((token, index, array) => Boolean(token) && array.indexOf(token) === index);

const isPlausibleProductLookupToken = (token: string) => {
  const normalized = (token || "").trim();
  // Short articles ("KL2", "A6X") still read as articles when they mix
  // letters and digits; a bare 2–3 digit number is a year or a size.
  return /\d/.test(normalized) && (normalized.length >= 4 || (normalized.length === 3 && /[a-z]/i.test(normalized)));
};

const normalizeProductLookupToken = (value: string) =>
  (value || "").trim().toLowerCase();

const compactProductLookupToken = (value: string) =>
  normalizeProductLookupToken(value).replace(/[\s./_-]+/g, "");

const normalizeProductRouteLookupParam = (value: string) =>
  safeDecodeURIComponent(value || "").trim().toLowerCase();

// `react`'s cache() only dedupes within a single request's render pass, not
// across requests — with ~10k catalog entries, rebuilding this Map from the
// snapshot file on every product-page hit was the main source of the slow
// streamed response. Share parsed maps across requests, then refresh every
// five minutes so hourly feed preparation can update product prices.
let sitemapProductLookupIndexPromise: Promise<Map<string, CatalogProduct>> | null = null;
let sitemapProductLookupIndexLoadedAt = 0;

const buildSitemapProductLookupIndex = async () => {
  const snapshotEntries = await getAllProductSitemapSnapshotEntries().catch(
    () => []
  );
  const entries = snapshotEntries.length > 0
    ? snapshotEntries
    : shouldPreferSitemapProductLookup
      ? await getAllPricedProductSitemapEntries().catch(() => [])
      : await getAllProductSitemapEntries().catch(() => []);
  const index = new Map<string, CatalogProduct>();

  for (const entry of entries) {
    const product = buildCatalogProductFromSitemapEntry(entry);
    const routeParam = normalizeProductRouteLookupParam(
      buildProductPath({
        code: entry.code,
        article: entry.article,
        name: entry.name,
        producer: entry.producer,
        group: entry.group,
        subGroup: entry.subGroup,
        category: entry.category,
      }).replace(/^\/product\//, "")
    );

    if (routeParam && !index.has(`route:${routeParam}`)) {
      index.set(`route:${routeParam}`, product);
    }

    for (const candidate of [entry.article || "", entry.code || ""]) {
      const direct = normalizeProductLookupToken(candidate);
      const compact = compactProductLookupToken(candidate);
      if (direct && !index.has(`direct:${direct}`)) {
        index.set(`direct:${direct}`, product);
      }
      if (compact && !index.has(`compact:${compact}`)) {
        index.set(`compact:${compact}`, product);
      }
    }
  }

  return index;
};

const getSitemapProductLookupIndex = () => {
  if (!sitemapProductLookupIndexPromise || Date.now() - sitemapProductLookupIndexLoadedAt > 300_000) {
    const previous = sitemapProductLookupIndexPromise;
    sitemapProductLookupIndexLoadedAt = Date.now();
    sitemapProductLookupIndexPromise = buildSitemapProductLookupIndex().then(index => index.size || !previous ? index : previous).catch(
      (error) => {
        sitemapProductLookupIndexPromise = previous;
        if (previous) return previous;
        throw error;
      }
    );
  }
  return sitemapProductLookupIndexPromise;
};

const findSitemapProductByLookupTokens = cache(async (lookupTokens: string[]) => {
  const normalizedTokens = Array.from(
    new Set(
      lookupTokens
        .map((token) => token.trim())
        .filter(isPlausibleProductLookupToken)
    )
  );
  if (normalizedTokens.length === 0) return null;

  const index = await getSitemapProductLookupIndex();

  for (const token of normalizedTokens) {
    const direct = normalizeProductLookupToken(token);
    const compact = compactProductLookupToken(token);
    const matched =
      index.get(`direct:${direct}`) || index.get(`compact:${compact}`) || null;
    if (matched) return matched;
  }

  return null;
});

const findSitemapProductByRouteParam = cache(async (rawParam: string) => {
  const routeParam = normalizeProductRouteLookupParam(rawParam);
  if (!routeParam) return null;

  const index = await getSitemapProductLookupIndex();
  return index.get(`route:${routeParam}`) || null;
});

const findCatalogProductByLookupToken = async (
  token: string,
  options?: { deep?: boolean; cacheOnly?: boolean }
) => {
  if (shouldPreferSitemapProductLookup || options?.cacheOnly) {
    const sitemapMatch = await findSitemapProductByLookupTokens([token]).catch(
      () => null
    );
    if (sitemapMatch) return sitemapMatch;
  }

  // Products created after the deploy are missing from the sitemap snapshot;
  // the in-memory catalog snapshot has them without a slow 1C search.
  const snapshotMatch = findFullCatalogSnapshotProduct(token);
  if (snapshotMatch) return snapshotMatch;
  if (options?.cacheOnly) return null;

  const fastMatch = await getFirstResolvedNonNull([
    findCatalogProductByCode(
      token,
      {
        ...FAST_PRODUCT_CATALOG_LOOKUP_OPTIONS,
        timeoutMs: 850,
        lookupLimit: 8,
        exactOnly: true,
      }
    ).catch(() => null),
    findCatalogProductByArticleFast(token).catch(() => null),
  ]);

  if (fastMatch) {
    return fastMatch;
  }
  if (options?.deep === false) return null;

  return getCatalogProduct(token).catch(() => null);
};

// The tail tokens are this slug's own trailing article/code segment, read
// every possible way — buildProductPath always appends article||code last,
// so when a candidate's own article or internal code equals one of them,
// this IS the product the slug was generated for, whatever the rest of the
// descriptive text says. That text doesn't always agree: 1C's bulk
// "allgoods" listing (what the catalog card's link was built from) and its
// single-item exact lookup (what this resolves against) sometimes return
// very slightly different name text for the same product — a trailing word
// truncated by one character, doubled vs. single whitespace — even though
// every other field matches. Requiring the full name-slug to match exactly
// rejected the product's own canonical URL as a false negative purely over
// that drift. This check is deliberately scoped to the slug's tail only
// (never any of the other multi-word/compact variants tried below) —
// trusting a match on an arbitrary token, rather than specifically the
// slug's own article segment, is exactly what let an unrelated analog code
// embedded elsewhere in a product's name resolve to the wrong product.
const acceptSeoSlugMatch = (
  product: CatalogProduct | null,
  rawNameSlug: string,
  tailTokenCompacts: Set<string>
) => {
  const code = (product?.code || product?.article || "").trim();
  if (!product || !code) return null;

  const matchesTail =
    tailTokenCompacts.has(compactProductLookupToken(product.article || "")) ||
    tailTokenCompacts.has(compactProductLookupToken(product.code || ""));
  if (!matchesTail && !doesProductMatchSeoNameSlug(product, rawNameSlug)) return null;

  return { code, product };
};

// Every reading of the URL's article ("lx511-1" also as LX511/1), for the
// exact 1C checks below. Empty when the URL carries no article at all.
const buildRouteArticleTokens = (rawCode: string, limit: number) => {
  const routeSlugs = extractProductRouteSlugsFromParam(rawCode);
  const directCode = canUseDirectProductCodeFallback(rawCode) && !routeSlugs
    ? extractProductCodeFromParam(rawCode)
    : "";
  const tailTokens = directCode
    ? [directCode]
    : extractArticleTailTokensFromSeoNameSlug(routeSlugs?.nameSlug || rawCode);
  const tokens = tailTokens.flatMap((token) =>
    token.includes("-") ? ["-", "/", ".", " ", ""].map((separator) => token.split("-").join(separator)) : [token]
  );
  return {
    directCode,
    nameSlug: routeSlugs?.nameSlug || rawCode,
    tailTokens,
    tokens: Array.from(new Set(tokens)).slice(0, limit),
  };
};

// The last check before a 404: ask 1C by exact code/article. A product
// created or re-articled in 1C after the deploy is in neither the sitemap
// snapshot nor (until its next rescan) the catalog snapshot, and the fast 1C
// lookup above gives up after 850 ms — under load that miss used to become a
// 404 cached for the whole revalidate period, while the catalog search,
// asking 1C itself, kept finding the product.
const findRouteProductLive = async (rawCode: string, limit: number) => {
  const { directCode, nameSlug, tailTokens, tokens } = buildRouteArticleTokens(rawCode, limit);
  if (tokens.length === 0) return null;
  const tailTokenCompacts = new Set(tailTokens.map(compactProductLookupToken).filter(Boolean));
  // All readings at once; the first accepted one in order wins as soon as
  // the readings before it have answered, not after the slowest (3 s) one.
  return firstAcceptedInOrder(
    tokens.map((token) => fetchExactCatalogProductByLookup(token, { timeoutMs: 3000 }).catch(() => null)),
    (match) => directCode
      ? match && (match.code || match.article)
        ? { code: (match.code || match.article).trim(), product: match }
        : null
      : acceptSeoSlugMatch(match, nameSlug, tailTokenCompacts),
  );
};

// Before the catalog snapshot has loaded (right after a restart), a slow
// token search is no answer: ask 1C directly, by every reading of the URL's
// article, whether such a product exists.
const confirmRouteProductMissing = async (rawCode: string, limit: number) => {
  const { tokens } = buildRouteArticleTokens(rawCode, limit);
  // No article reading at all ("/product/nonexistent-xyz"): not a product URL.
  if (tokens.length === 0) return true;
  return confirmCatalogProductsMissing(tokens);
};

const resolveProductFromSeoNameSlug = async (rawNameSlug: string) => {
  const tailTokens = extractArticleTailTokensFromSeoNameSlug(rawNameSlug);
  const tailTokenCompacts = new Set(tailTokens.map(compactProductLookupToken).filter(Boolean));

  // The article candidates first, all at once and without the slow deep 1C
  // search: tried one by one, a few misses (~1-2 s each) used up the page's
  // 4 s budget before the real article was reached, and the page 404'd.
  // The first accepted candidate in order returns without waiting for the
  // slower misses behind it.
  const fastTailMatch = await firstAcceptedInOrder(
    tailTokens.map((token) => findCatalogProductByLookupToken(token, { deep: false }).catch(() => null)),
    (product) => acceptSeoSlugMatch(product, rawNameSlug, tailTokenCompacts),
  );
  if (fastTailMatch) return fastTailMatch;
  // The warm snapshot holds the whole catalog and the fast phase already
  // asked 1C by exact article, so the remaining slug readings (e.g. "lx511-1"
  // for article LX511/1) are checked against memory only. Querying 1C for
  // each of them took ~16 s to reach the 404 of a removed product.
  if (isFullCatalogSnapshotWarm()) {
    for (const token of buildUniqueLookupTokens(rawNameSlug)) {
      const product = await findCatalogProductByLookupToken(token, { cacheOnly: true });
      const resolved = acceptSeoSlugMatch(product, rawNameSlug, tailTokenCompacts);
      if (resolved) return resolved;
    }
    return null;
  }

  for (const token of buildUniqueLookupTokens(rawNameSlug)) {
    const product = await findCatalogProductByLookupToken(token);
    const resolved = acceptSeoSlugMatch(product, rawNameSlug, tailTokenCompacts);
    if (resolved) return resolved;
  }

  return null;
};

const resolveProductCodeFromRouteParamUncached = async (rawCode: string) => {
  const decodedParam = safeDecodeURIComponent(rawCode || "").trim();
  const routeSlugs = extractProductRouteSlugsFromParam(rawCode || "");
  if (routeSlugs) {
    const matchedProductRoute = await resolveProductFromSeoNameSlug(routeSlugs.nameSlug);
    if (matchedProductRoute) {
      return {
        code: matchedProductRoute.code,
        isSeoRoute: true,
        product: matchedProductRoute.product,
      };
    }

    const resolvedCode = await resolveProductCodeFromSeoRoute(
      routeSlugs.groupSlug,
      routeSlugs.nameSlug
    );
    if (resolvedCode) {
      return {
        code: resolvedCode,
        isSeoRoute: true,
        product: null,
      };
    }

    const resolvedCodeByNameSlug = await resolveProductCodeFromNameSlug(
      routeSlugs.nameSlug
    );
    if (resolvedCodeByNameSlug) {
      return {
        code: resolvedCodeByNameSlug,
        isSeoRoute: true,
        product: null,
      };
    }

    return {
      code: "",
      isSeoRoute: false,
      product: null,
    };
  }

  const directCode = extractProductCodeFromParam(rawCode || "");
  // When the URL is in CODE~slug format, directCode is the prefix before "~" and
  // differs from the full decodedParam. In that case the decodedParam is not a valid
  // name slug — skip slug-based resolution entirely to avoid burning the resolver
  // budget on a guaranteed-miss global catalog scan.
  const hasCodePrefix = Boolean(directCode) && directCode !== decodedParam;
  // 1C codes (e.g. "00-00000100", or "РТ-00001873" for products created on
  // the site) are direct codes, not SEO slugs.
  const isDirectNumericCode = !hasCodePrefix && ONEC_PRODUCT_CODE_PATTERN.test(decodedParam);
  const looksLikeSeoNameSlug =
    !hasCodePrefix && !isDirectNumericCode && decodedParam.includes("-") && !decodedParam.includes("~");
  const directProduct = directCode && !looksLikeSeoNameSlug
    ? await findCatalogProductByLookupToken(directCode)
    : null;
  const directProductCode = (directProduct?.code || directProduct?.article || "").trim();
  if (directProductCode) {
    return {
      code: directProductCode,
      isSeoRoute: false,
      product: directProduct,
    };
  }

  if (!hasCodePrefix) {
    const matchedProductRoute = await resolveProductFromSeoNameSlug(decodedParam);
    if (matchedProductRoute) {
      return {
        code: matchedProductRoute.code,
        isSeoRoute: true,
        product: matchedProductRoute.product,
      };
    }

    const resolvedCodeByNameSlug = await resolveProductCodeFromNameSlug(decodedParam);
    if (resolvedCodeByNameSlug) {
      return {
        code: resolvedCodeByNameSlug,
        isSeoRoute: true,
        product: null,
      };
    }
  }

  // directCode was extracted from the URL but no product was confirmed in the
  // catalog via any lookup path. Return empty code so the caller can apply
  // canUseDirectFallbackCode heuristics rather than always showing a fallback page.
  return {
    code: "",
    isSeoRoute: false,
    product: null,
  };
};

const resolveProductCodeFromRouteParamCached = unstable_cache(
  resolveProductCodeFromRouteParamUncached,
  ["product-page:resolve-route-v13-article-slug-variants"],
  { revalidate: 900, tags: ["product-page-data"] }
);

const resolveProductCodeFromRouteParam = cache(async (rawCode: string) => {
  const cachedRouteData = await resolveProductCodeFromRouteParamCached(rawCode);
  if (cachedRouteData.code) {
    return cachedRouteData;
  }

  return resolveProductCodeFromRouteParamUncached(rawCode);
});

const getResolvedProductRouteDataUncached = async (
  rawCode: string
): Promise<ResolvedProductRouteData> => {
  const resolvedRoute = await resolveProductCodeFromRouteParam(rawCode);
  if (!resolvedRoute.code) {
    return {
      code: "",
      isSeoRoute: resolvedRoute.isSeoRoute,
      product: null,
    };
  }

  if (resolvedRoute.product) {
    return {
      code: resolvedRoute.code,
      isSeoRoute: resolvedRoute.isSeoRoute,
      product: resolvedRoute.product,
    };
  }

  return {
    code: resolvedRoute.code,
    isSeoRoute: resolvedRoute.isSeoRoute,
    product: await getCatalogProduct(resolvedRoute.code),
  };
};

const getResolvedProductRouteDataCached = unstable_cache(
  getResolvedProductRouteDataUncached,
  ["product-page:resolved-route-product-v13-article-slug-variants"],
  { revalidate: 900, tags: ["product-page-data"] }
);

const getResolvedProductRouteData = cache(async (rawCode: string) => {
  const cachedRouteData = await getResolvedProductRouteDataCached(rawCode);
  if (cachedRouteData.code) {
    return cachedRouteData;
  }

  return getResolvedProductRouteDataUncached(rawCode);
});

const canUseDirectProductCodeFallback = (rawCode: string) => {
  const decodedParam = safeDecodeURIComponent(rawCode || "").trim();
  if (!decodedParam) return false;
  if (extractProductRouteSlugsFromParam(decodedParam)) return false;

  // 1C internal code ("00-00000100", "РТ-00001873"). Not an SEO slug: slugs
  // are lowercase Latin, so a digit or uppercase Cyrillic prefix can't clash.
  if (ONEC_PRODUCT_CODE_PATTERN.test(decodedParam)) return true;

  return decodedParam.includes("~") || !decodedParam.includes("-");
};

const resolveProductRouteDataFromSitemapParam = cache(
  async (rawCode: string): Promise<ResolvedProductRouteData | null> => {
    const decodedParam = safeDecodeURIComponent(rawCode || "").trim();
    if (!decodedParam) return null;

    const routeProduct = await findSitemapProductByRouteParam(decodedParam).catch(
      () => null
    );
    const routeProductCode = (routeProduct?.code || routeProduct?.article || "").trim();
    if (routeProduct && routeProductCode) {
      return {
        code: routeProductCode,
        isSeoRoute: true,
        product: routeProduct,
      };
    }

    const routeSlugs = extractProductRouteSlugsFromParam(decodedParam);
    const canUseDirectFallbackCode = canUseDirectProductCodeFallback(decodedParam);
    const lookupSource =
      routeSlugs?.nameSlug || (!canUseDirectFallbackCode ? decodedParam : "");
    const lookupTokens = lookupSource ? buildUniqueLookupTokens(lookupSource) : [];
    if (lookupTokens.length === 0) return null;

    const product = await findSitemapProductByLookupTokens(lookupTokens).catch(
      () => null
    );
    const code = (product?.code || product?.article || "").trim();
    if (!product || !code) return null;

    return {
      code,
      isSeoRoute: Boolean(lookupSource),
      product,
    };
  }
);

const recoverProductRouteDataFromNameSlug = cache(async (
  rawCode: string
): Promise<ResolvedProductRouteData | null> => {
  const decodedParam = safeDecodeURIComponent(rawCode || "").trim();
  if (!decodedParam || extractProductRouteSlugsFromParam(decodedParam)) return null;

  const recoveredRoute = await resolveWithTimeout(
    () => resolveProductFromSeoNameSlug(decodedParam),
    null,
    PRODUCT_PAGE_ROUTE_RECOVERY_TIMEOUT_MS,
    markProductLookupInconclusive
  );
  if (recoveredRoute?.code) {
    return {
      code: recoveredRoute.code,
      isSeoRoute: true,
      product: recoveredRoute.product,
    };
  }

  const recoveredCode = await resolveWithTimeout(
    () => resolveProductCodeFromNameSlug(decodedParam),
    null,
    PRODUCT_PAGE_ROUTE_RECOVERY_TIMEOUT_MS,
    markProductLookupInconclusive
  );
  if (!recoveredCode) return null;

  const recoveredProduct = await resolveWithTimeout(
    () => getCatalogProduct(recoveredCode),
    null,
    PRODUCT_PAGE_PRODUCT_LOOKUP_TIMEOUT_MS,
    markProductLookupInconclusive
  );

  return {
    code: recoveredCode,
    isSeoRoute: true,
    product: recoveredProduct,
  };
});

export async function generateMetadata({
  params,
}: ProductPageProps): Promise<Metadata> {
  const { code: rawCode } = await params;
  const isModalView = false;
  const decodedParam = safeDecodeURIComponent(rawCode || "").trim();
  const routeSlugs = extractProductRouteSlugsFromParam(decodedParam);
  const fallbackCode = extractProductCodeFromParam(decodedParam);
  const canUseDirectFallbackCode = canUseDirectProductCodeFallback(rawCode || "");
  let routeData =
    shouldPreferSitemapProductLookup
      ? (await resolveProductRouteDataFromSitemapParam(rawCode || "")) ?? {
          code: "",
          isSeoRoute: false,
          product: null,
        }
      : await resolveWithTimeout(
          () => getResolvedProductRouteData(rawCode || ""),
          { code: "", isSeoRoute: false, product: null },
          PRODUCT_PAGE_METADATA_ROUTE_DATA_TIMEOUT_MS
        );
  if (!routeData.code && canUseDirectFallbackCode && fallbackCode) {
    const directProduct =
      findFullCatalogSnapshotProduct(fallbackCode) ??
      (await resolveWithTimeout(() => getCatalogProduct(fallbackCode), null, 700));
    if (directProduct) {
      routeData = {
        code: (directProduct.code || directProduct.article || fallbackCode).trim(),
        isSeoRoute: false,
        product: directProduct,
      };
    }
  }
  if (!routeData.code) {
    const metadataLookupSource = routeSlugs?.nameSlug || (!canUseDirectFallbackCode ? decodedParam : "");
    const metadataLookupTokens = metadataLookupSource
      ? buildUniqueLookupTokens(metadataLookupSource)
      : [];
    const sitemapProduct = await resolveWithTimeout(
      () => findSitemapProductByLookupTokens(metadataLookupTokens),
      null,
      650
    );
    if (sitemapProduct) {
      routeData = {
        code: (sitemapProduct.code || sitemapProduct.article || "").trim(),
        isSeoRoute: Boolean(metadataLookupSource),
        product: sitemapProduct,
      };
    }
  }
  // The sitemap holds only public products (price + photo), so the lookups
  // above miss every other product. The page body still finds those through
  // the 1C route resolution below and renders them, but the metadata used to
  // fall back to a transliterated slug title/description ("Tros hazu t3 80
  // ad550336"). Mirror the page's own fallback chain — both helpers are
  // request-cached, so this shares the page's lookup rather than adding one.
  if (!routeData.code && !(canUseDirectFallbackCode && fallbackCode && !routeSlugs)) {
    const resolvedRouteData = await resolveWithTimeout(
      () => getResolvedProductRouteData(rawCode || ""),
      { code: "", isSeoRoute: false, product: null },
      PRODUCT_PAGE_ROUTE_DATA_TIMEOUT_MS
    );
    const recoveredRouteData = resolvedRouteData.code
      ? resolvedRouteData
      : await resolveWithTimeout(
          () => recoverProductRouteDataFromNameSlug(rawCode || ""),
          null,
          PRODUCT_PAGE_ROUTE_RECOVERY_TIMEOUT_MS
        );
    if (recoveredRouteData?.code) {
      routeData = recoveredRouteData;
    }
  }

  const resolvedCode = (routeData.code || fallbackCode || "").trim();
  const metadataOverride = getProductEditOverride(resolvedCode);
  const routeProduct = routeData.product && metadataOverride
    ? { ...routeData.product, ...metadataOverride } as CatalogProduct
    : routeData.product;
  const routeSupplierOrder = Boolean(routeProduct && !(routeProduct.quantity > 0))
    && await isSupplierAvailable(routeProduct?.code || resolvedCode);
  const fallbackTitleSource =
    routeSlugs?.nameSlug || resolvedCode || decodedParam || "Товар";
  const productProducer = (routeProduct?.producer || "").trim();
  const productArticle = (routeProduct?.article || "").trim();
  const productCategory = (routeProduct?.category || "").trim();
  const productGroup = (routeProduct?.group || productCategory || "").trim();
  const productSubGroup = (routeProduct?.subGroup || "").trim();
  const seoVisibleProductName = buildPureProductName(
    routeProduct?.name || buildReadableNameFromSlugSource(fallbackTitleSource),
    {
      producer: productProducer,
      article: productArticle,
      group: productGroup,
      subGroup: productSubGroup,
    }
  );
  const categoryLabel = buildVisibleProductName(productSubGroup || productGroup || productCategory);
  const canonicalPath = routeProduct
    ? buildCanonicalProductPath(routeProduct, resolvedCode || fallbackCode)
    : `/product/${encodeURIComponent(decodedParam || resolvedCode || fallbackCode || "")}`;

  const siteUrl = getSiteUrl();
  const productImageAlt = buildProductImageAlt({ productName: seoVisibleProductName, producer: productProducer, article: productArticle });
  const presence = getProductFirestorePresence();
  const metadataGallery = routeProduct && routeProduct.hasPhoto !== true && (!presence || presence.gallery.has(resolvedCode))
    ? await loadProductPageGallery(resolvedCode) : [];
  const metadataImages = buildProductSeoImages({
    siteUrl,
    product: routeProduct
      ? toCanonicalProductInput(routeProduct, resolvedCode || fallbackCode)
      : { code: resolvedCode, article: productArticle },
    label: productImageAlt,
    hasCatalogPhoto: routeProduct?.hasPhoto === true, gallery: metadataGallery ?? [],
  });
  const productImageUrl = metadataImages.primary || `${siteUrl}${PRODUCT_IMAGE_FALLBACK_PATH}`;
  // The same photo at 16:9 for link previews that crop to landscape.
  const productWideImagePath = routeProduct?.hasPhoto === true
    ? buildProductImageVariantPath(routeProduct.code || resolvedCode, "16x9", productImageAlt, routeProduct.article)
    : "";
  const canonicalUrl = `${siteUrl}${canonicalPath}`;
  const inlinePriceEuroForMeta = toPositiveNumberOrNull(routeProduct?.priceEuro);
  const seoPriceForMeta = await resolveProductSeoPrice(resolvedCode, inlinePriceEuroForMeta);
  const shouldIndexProduct = !isModalView && Boolean(routeProduct) && seoPriceForMeta.priceEuro != null && Boolean(metadataImages.primary);

  const seoTitle = buildProductSeoTitle({
    name: seoVisibleProductName,
    producer: productProducer,
    article: productArticle,
  });

  const description = buildProductMetaDescription({
    productName: seoVisibleProductName,
    producer: productProducer,
    article: productArticle,
    category: productCategory || productGroup,
    group: productCategory ? productGroup : productSubGroup,
    subGroup: productCategory ? productSubGroup : "",
    fitmentSource: routeProduct?.description
      || peekSnapshotProductDescription(routeProduct?.code || resolvedCode)
      || await getProductSnapshotFitment(routeProduct?.code || resolvedCode),
  });

  const keywords = buildProductSeoKeywords({
    productName: seoVisibleProductName,
    article: productArticle,
    code: resolvedCode,
    producer: productProducer,
    category: categoryLabel,
    description: routeProduct?.description,
    rawName: routeProduct?.name,
  });

  return {
    metadataBase: new URL(siteUrl),
    title: {
      absolute: seoTitle,
    },
    description,
    keywords,
    alternates: {
      canonical: canonicalPath,
      languages: {
        "uk-UA": canonicalPath,
        "x-default": canonicalPath,
      },
    },
    category: "auto parts",
    openGraph: {
      // "article" is for blog/news content — wrong type for a product page,
      // and Next.js's OpenGraphType union has no "product" option (that
      // needs the OG product namespace declared on <html>, which isn't set
      // up here). "website" is the correct safe default for product pages.
      type: "website",
      url: canonicalUrl,
      title: seoTitle,
      description,
      images: [
        { url: productImageUrl, alt: productImageAlt },
        ...(productWideImagePath ? [{ url: `${siteUrl}${productWideImagePath}`, alt: productImageAlt }] : []),
      ],
      siteName: "PartsON",
      locale: "uk_UA",
    },
    twitter: {
      card: "summary_large_image",
      title: seoTitle,
      description,
      images: [{ url: productWideImagePath ? `${siteUrl}${productWideImagePath}` : productImageUrl, alt: productImageAlt }],
    },
    robots: {
      index: shouldIndexProduct,
      follow: true,
      "max-image-preview": "large",
      googleBot: {
        index: shouldIndexProduct,
        follow: true,
        "max-image-preview": "large",
        "max-snippet": -1,
        "max-video-preview": -1,
      },
    },
    other: {
      "product:retailer_item_id": resolvedCode || productArticle,
      "product:brand": productProducer,
      "product:category": categoryLabel,
      ...(seoPriceForMeta.priceUah != null
        ? {
            "product:price:amount": String(seoPriceForMeta.priceUah),
            "product:price:currency": "UAH",
          }
        : {}),
      "product:availability":
        routeProduct && (routeProduct.quantity > 0 || routeSupplierOrder) ? "in stock" : "out of stock",
      "geo.region": "UA-46",
      "geo.placename": "Львів",
    },
  };
}

export default async function ProductPage({ params }: ProductPageProps) {
  const { code: rawCode } = await params;
  const routeSlugs = extractProductRouteSlugsFromParam(rawCode || "");
  const fallbackCodeFromRoute = extractProductCodeFromParam(rawCode || "");
  const canUseDirectFallbackCode = canUseDirectProductCodeFallback(rawCode || "");
  const routeLookupSource = routeSlugs?.nameSlug || (!canUseDirectFallbackCode ? rawCode || "" : "");
  const routeLookupTokens = routeLookupSource ? buildUniqueLookupTokens(routeLookupSource) : [];
  const primaryRouteLookupToken =
    routeLookupTokens.find(isPlausibleProductLookupToken) || "";
  const sitemapRouteDataPromise = shouldPreferSitemapProductLookup
    ? resolveProductRouteDataFromSitemapParam(rawCode || "")
    : null;
  let directCodeProductPromise: Promise<CatalogProduct | null> | null = null;
  // Direct 1C lookup is delayed until the local sitemap snapshot misses.
  if (
    !shouldPreferSitemapProductLookup &&
    canUseDirectFallbackCode &&
    fallbackCodeFromRoute
  ) {
    directCodeProductPromise = getCatalogProduct(fallbackCodeFromRoute).catch(() => null);
  }
  const slugRecoveredProductPromise = primaryRouteLookupToken
    ? shouldPreferSitemapProductLookup
      ? findSitemapProductByLookupTokens(routeLookupTokens).catch(() => null)
      : getFirstResolvedNonNull<CatalogProduct>([
          getCatalogProduct(primaryRouteLookupToken).catch(() => null),
          findSitemapProductByLookupTokens(routeLookupTokens).catch(() => null),
        ])
    : null;
  const sitemapRouteData = await sitemapRouteDataPromise;
  // A direct code URL ("/product/РТ-00001873") of a product created after the
  // deploy: the warm catalog snapshot answers it at once, before the slow
  // name-slug recovery below.
  const isDirectCodeRoute = canUseDirectFallbackCode && Boolean(fallbackCodeFromRoute) && !routeSlugs;
  const snapshotDirectProduct =
    !sitemapRouteData && isDirectCodeRoute ? findFullCatalogSnapshotProduct(fallbackCodeFromRoute) : null;
  let routeData =
    sitemapRouteData ??
    (isDirectCodeRoute
      ? {
          code: (snapshotDirectProduct?.code || "").trim(),
          isSeoRoute: false,
          product: snapshotDirectProduct,
        }
      : await resolveWithTimeout(
          () => getResolvedProductRouteData(rawCode || ""),
          {
            code: "",
            isSeoRoute: false,
            product: null,
          },
          PRODUCT_PAGE_ROUTE_DATA_TIMEOUT_MS,
          markProductLookupInconclusive
        ));
  if (!routeData.code) {
    const recoveredRouteData = await resolveWithTimeout(
      () => recoverProductRouteDataFromNameSlug(rawCode || ""),
      null,
      PRODUCT_PAGE_ROUTE_RECOVERY_TIMEOUT_MS,
      markProductLookupInconclusive
    );
    if (recoveredRouteData?.code) {
      routeData = recoveredRouteData;
    }
  }

  let resolvedCode = (routeData.code || (canUseDirectFallbackCode ? fallbackCodeFromRoute : "") || "").trim();
  let product = routeData.product;

  // Start the Firestore timeout budgets with the reads so they overlap the
  // product refresh. Starting the timers after that refresh added its entire
  // duration to the nominal 900ms budget on a slow Firestore response.
  const earlyResolvedCode = resolvedCode;
  // Most products have no reviews and no extra photos: skip those per-product
  // Firestore reads (~0.7 s before the first byte) when the catalog-wide
  // presence index says there is nothing to fetch. Before its first scan
  // completes (null) the reads run as before.
  const firestorePresence = getProductFirestorePresence();
  const earlyReviewsPromise = earlyResolvedCode
    ? firestorePresence && !firestorePresence.reviews.has(earlyResolvedCode)
      ? Promise.resolve<ProductPageReviews>([null, []])
      : loadProductPageReviews(earlyResolvedCode)
    : null;
  const earlyGalleryImagesPromise = earlyResolvedCode
    ? firestorePresence && !firestorePresence.gallery.has(earlyResolvedCode)
      ? Promise.resolve<string[]>([])
      : loadProductPageGallery(earlyResolvedCode)
    : null;

  if (resolvedCode && product) {
    // A live 1C lookup here (name/price/quantity refresh) routinely takes
    // 1.9-3.7s — the documented per-call latency elsewhere in this file.
    // This used to be `await`ed with a short (500ms) timeout on this exact
    // path, on the theory that a short wait for something fresher was worth
    // it. Measured live, that timeout consistently hit its full budget
    // without the 1C call ever resolving in time — not "usually enough,
    // sometimes not", but "never enough" — so it was pure dead time on
    // every sitemap-hit request, not an occasional cost. The sitemap
    // snapshot product is real, recently-indexed data (not a placeholder),
    // and the purchase panel already re-verifies price live client-side
    // (see ProductPurchasePanelClient's own /api/product-price fetch), so a
    // slightly-stale SSR price here self-corrects within a second of
    // hydration regardless — nothing here actually depends on this call
    // finishing before the response goes out. Firing it without awaiting
    // still warms 1C's own response cache for whoever loads this product
    // next. Only when there's no sitemap fallback to show at all (the
    // `else` path below) does the page have to wait for a real answer.
    void (
      directCodeProductPromise && resolvedCode === fallbackCodeFromRoute
        ? directCodeProductPromise
        : getCatalogProduct(resolvedCode)
    ).catch(() => undefined);
  } else if (resolvedCode) {
    const freshProduct = await resolveWithTimeout(
      () =>
        directCodeProductPromise && resolvedCode === fallbackCodeFromRoute
          ? directCodeProductPromise
          : getCatalogProduct(resolvedCode),
      null,
      PRODUCT_PAGE_PRODUCT_LOOKUP_TIMEOUT_MS,
      markProductLookupInconclusive
    );
    if (freshProduct) product = freshProduct;
  }

  if (!resolvedCode && canUseDirectFallbackCode && fallbackCodeFromRoute) {
    const directFallbackProduct = await resolveWithTimeout(
      () => directCodeProductPromise || getCatalogProduct(fallbackCodeFromRoute),
      null,
      PRODUCT_PAGE_PRODUCT_LOOKUP_TIMEOUT_MS,
      markProductLookupInconclusive
    );
    if (directFallbackProduct) {
      product = directFallbackProduct;
      resolvedCode = (directFallbackProduct.code || directFallbackProduct.article || fallbackCodeFromRoute).trim();
    }
  }

  if (!resolvedCode && !canUseDirectFallbackCode && !routeSlugs) {
    const legacySlugLookupToken = primaryRouteLookupToken || extractPrimaryLookupTokenFromSeoNameSlug(rawCode || "");
    if (legacySlugLookupToken) {
      const legacyFallbackProduct = await resolveWithTimeout(
        () => slugRecoveredProductPromise || getCatalogProduct(legacySlugLookupToken),
        null,
        PRODUCT_PAGE_PRODUCT_LOOKUP_TIMEOUT_MS,
        markProductLookupInconclusive
      );
      // Only accept the product if its canonical slug matches the requested URL.
      // Without this check a numeric token (e.g. "12345") could match an unrelated
      // product and cause a redirect to the wrong page.
      if (legacyFallbackProduct && doesProductMatchSeoNameSlug(legacyFallbackProduct, rawCode || "")) {
        product = legacyFallbackProduct;
        resolvedCode = (
          legacyFallbackProduct.code ||
          legacyFallbackProduct.article ||
          legacySlugLookupToken
        ).trim();
      }
    }
  }

  if (!resolvedCode) {
    // Only recover a fallback code for patterns that are plausibly real product codes:
    //   - codes without any dashes (e.g. "12345", "ABC123") — canUseDirectFallbackCode
    //   - codes/slugs that contain the "~" segment separator — canonical indexed routes
    //   - indexed routes with the "--" group/name separator — recover the embedded code
    //     from the name slug portion so API-down renders don't 404 valid URLs
    // Do NOT expand arbitrary dash-separated strings (e.g. "invalid-product-xyz")
    // into a resolved code — those should fall through to notFound().
    const recoveredToken = routeSlugs?.nameSlug
      ? extractPrimaryLookupTokenFromSeoNameSlug(routeSlugs.nameSlug)
      : primaryRouteLookupToken || null;

    resolvedCode = (
      (canUseDirectFallbackCode ? fallbackCodeFromRoute : null) ||
      (recoveredToken && isPlausibleProductLookupToken(recoveredToken)
        ? recoveredToken
        : null) ||
      ""
    ).trim();
  }

  if (!product && slugRecoveredProductPromise) {
    const recoveredProduct = await resolveWithTimeout(
      () => slugRecoveredProductPromise,
      null,
      650,
      markProductLookupInconclusive
    );
    if (recoveredProduct) {
      product = recoveredProduct;
      resolvedCode = (
        recoveredProduct.code ||
        recoveredProduct.article ||
        resolvedCode ||
        primaryRouteLookupToken
      ).trim();
    }
  }

  if (!resolvedCode || !product) {
    // A warm snapshot that answered every lookup only needs the article's
    // first readings checked; a cold or timed-out search checks them all.
    const liveCheckLimit =
      getProductLookupState().inconclusive || !isFullCatalogSnapshotWarm() ? 16 : 4;
    const liveRouteProduct = await findRouteProductLive(rawCode || "", liveCheckLimit);
    if (liveRouteProduct) {
      product = liveRouteProduct.product;
      resolvedCode = liveRouteProduct.code;
    } else {
      // Not found only when 1C confirmed it. A timeout or 1C failure throws
      // instead: the error page is not cached, so the next visit tries again
      // rather than getting a 404 frozen for the revalidate period.
      if (!(await confirmRouteProductMissing(rawCode || "", liveCheckLimit))) {
        throw new Error(`Product lookup did not finish for "${rawCode}"`);
      }
      notFound();
    }
  }

  const hasResolvedCatalogProduct = Boolean(product);

  // See product-edit-overrides.ts: an admin edit's confirmed fields are
  // recorded there right after a successful save, specifically because the
  // sitemap-derived fast path above (and its own live-refresh call, now
  // fire-and-forget) can otherwise keep rendering pre-edit data for a given
  // product indefinitely. Applied last, after every resolution branch above
  // has settled on a final `product`, so an edit always wins regardless of
  // which branch produced it.
  const productEditOverride = getProductEditOverride(resolvedCode);
  if (productEditOverride) {
    product = { ...product, ...productEditOverride } as CatalogProduct;
  }

  // Start the 1C description lookup now, while the rest of the page is still
  // being prepared, rather than when its Suspense boundary renders — by then
  // the analog/similar-item queries already hold allgoods' few 1C slots and a
  // ~0.2 s lookup waited up to the boundary's whole timeout in their queue.
  const descriptionLookup = product.description?.trim()
    ? null
    : startProductDescriptionLookup(
        (product.code || resolvedCode).trim(),
        (product.article || "").trim()
      );

  const isModalView = false;
  const isSeoResolvedInternally = false;
  const canonicalPath = buildCanonicalProductPath(product, resolvedCode);
  const currentRouteParam = safeDecodeURIComponent(rawCode || "").trim();
  const canonicalRouteParam = safeDecodeURIComponent(
    canonicalPath.replace(/^\/product\//, "")
  ).trim();

  if (
    hasResolvedCatalogProduct &&
    !isSeoResolvedInternally &&
    currentRouteParam !== canonicalRouteParam
  ) {
    permanentRedirect(canonicalPath);
  }

  const primaryLookupKey =
    product.code.trim() || resolvedCode || product.article.trim();
  const lookupKeys = isModalView
    ? [primaryLookupKey]
    : Array.from(
        new Set([product.code.trim(), resolvedCode, product.article.trim()].filter(Boolean))
      );
  // Description only: code first, same order as the catalog card/list row.
  // The 1C code is unique per product while an article can repeat across
  // producers, and the description lookup takes the first key that has one.
  // The identical order also makes the page and the catalog share one client
  // cache entry, so an admin edit from the catalog clears it for both.
  const descriptionLookupKeys = Array.from(
    new Set([product.code.trim() || resolvedCode, product.article.trim()].filter(Boolean))
  );
  const inlineInitialPriceEuro = toPositiveNumberOrNull(product.priceEuro);
  const shouldEmitProductStructuredData = !isModalView && hasResolvedCatalogProduct;
  const productCategory = (product.category || "").trim();
  const productGroup = (product.group || productCategory || "").trim();
  const productSubgroup = (product.subGroup || "").trim();
  const visibleProductName = buildPureProductName(product.name, {
    producer: product.producer,
    article: product.article,
    group: productGroup,
    subGroup: productSubgroup,
  });
  const visibleProductGroup = buildVisibleCategoryLabel(productGroup);
  const visibleProductSubgroup = buildVisibleCategoryLabel(productSubgroup);
  const isAccessoryProduct = Boolean(
    getCatalogSelectionGuide(productSubgroup, productGroup) ||
    isAccessoriesCatalogGroup(productCategory || productGroup)
  );
  const siteUrl = getSiteUrl();
  // Both reads depend only on the code, including recovery paths that found
  // the product after those reads were started.
  const canReuseEarlyPromises = resolvedCode === earlyResolvedCode;
  const reviewsPromise: Promise<ProductPageReviews> =
    canReuseEarlyPromises && earlyReviewsPromise
      ? earlyReviewsPromise
      : resolvedCode
        ? loadProductPageReviews(resolvedCode)
        : Promise.resolve([null, []]);
  const galleryImagesPromise =
    canReuseEarlyPromises && earlyGalleryImagesPromise
      ? earlyGalleryImagesPromise
      : loadProductPageGallery(resolvedCode);
  const [pagePrice, brandLogoMap, promoTeaser] = await Promise.all([
    resolveProductSeoPrice(resolvedCode, inlineInitialPriceEuro),
    getBrandLogoMap().catch(() => new Map<string, string>()),
    resolveProductPromoTeaser(lookupKeys).catch(() => ({
      hasPromo: false,
      promoPercent: null,
      resolved: false,
    })),
  ]);
  const initialPriceUah = pagePrice.priceUah;
  const recommendationEuroRate = pagePrice.euroRate ?? undefined;
  const initialCostPriceUah =
    product.costPriceEuro != null && pagePrice.euroRate != null
      ? toPriceUah(product.costPriceEuro, pagePrice.euroRate)
      : null;
  const schemaDescription = buildProductMetaDescription({
    productName: visibleProductName,
    producer: product.producer,
    article: product.article,
    category: productCategory || productGroup,
    group: productCategory ? productGroup : productSubgroup,
    subGroup: productCategory ? productSubgroup : "",
    fitmentSource: product.description
      || peekSnapshotProductDescription(product.code || resolvedCode)
      || await getProductSnapshotFitment(product.code || resolvedCode),
  });
  const categoryCatalogGroupValue =
    productGroup || productCategory || productSubgroup;
  const categoryCatalogSubcategoryValue =
    productSubgroup || undefined;
  const groupSeoFallbackPath = productGroup
    ? buildProductGroupLandingFallbackPath(productCategory, productGroup)
    : null;
  const producerLandingPath = product.producer
    ? buildManufacturerPathFromLabel(product.producer)
    : null;
  const producerLogoPath = product.producer
    ? resolveProducerLogo(product.producer, brandLogoMap)
    : null;
  const categoryCatalogPath = categoryCatalogGroupValue
    ? buildCatalogCategoryPath(categoryCatalogGroupValue, categoryCatalogSubcategoryValue)
    : "/katalog";
  const groupLandingPath = groupSeoFallbackPath;
  const categoryLandingPath = productSubgroup
    ? buildProductGroupLandingFallbackPath(productCategory || productGroup, productSubgroup)
    : groupSeoFallbackPath;
  const categoryLandingHref =
    categoryLandingPath ||
    groupLandingPath ||
    groupSeoFallbackPath ||
    categoryCatalogPath;
  const topCategoryPath =
    productCategory &&
    productCategory.toLowerCase() !== productGroup.toLowerCase()
      ? buildGroupPath(productCategory)
      : null;
  const canonicalUrl = `${siteUrl}${canonicalPath}`;
  // Only confirmed catalog photos are safe for Google-facing image URLs. An
  // unknown/false flag must never turn the generic fallback logo into a
  // product image in Product/ItemPage structured data.
  const productHasCatalogPhoto = product.hasPhoto === true;
  const productSeoImagePath = productHasCatalogPhoto
    ? buildProductPhotoPath(toCanonicalProductInput(product, resolvedCode))
    : PRODUCT_IMAGE_FALLBACK_PATH;
  const [[reviewStats, initialReviews], galleryResult] = await Promise.all([
    reviewsPromise,
    galleryImagesPromise,
  ]);
  // null means unknown (timeout/failure); [] is a confirmed empty gallery.
  const galleryImageUrls = galleryResult ?? [];
  const seoImages = buildProductSeoImages({
    siteUrl, product: toCanonicalProductInput(product, resolvedCode),
    label: buildProductImageAlt({ productName: visibleProductName, producer: product.producer, article: product.article }),
    hasCatalogPhoto: productHasCatalogPhoto, gallery: galleryImageUrls,
  });
  const productHasKnownPhoto = Boolean(seoImages.primary);
  const productSeoImageUrl = seoImages.primary;
  // Google's Product rich-result eligibility requires at least one of
  // offers/review/aggregateRating. A price-on-request product with no
  // reviews yet would otherwise ship a Product block with none of the
  // three, which Search Console flags as invalid — skip emitting it rather
  // than publish an incomplete schema.
  const hasProductSchemaSignal =
    initialPriceUah != null ||
    Boolean(initialReviews && initialReviews.length > 0) ||
    Boolean(reviewStats && reviewStats.ratingCount >= 3);
  const productSupplierOrder = !(product.quantity > 0) && await isSupplierAvailable(product.code || resolvedCode);
  // Merchant listings and product snippets show the Product name: the same
  // "part + maker + article — cars" line as the <title> matches article
  // searches and reads better than 1C's upper-case "… MEGANE 02-".
  const schemaProductName = buildProductSeoTitle({
    name: visibleProductName,
    producer: product.producer,
    article: product.article,
  }).replace(/\s*\|\s*PartsON$/u, "");
  const jsonLd = shouldEmitProductStructuredData && productHasKnownPhoto && hasProductSchemaSignal
    ? buildProductJsonLd({
        category: productCategory,
        name: product.name,
        visibleName: schemaProductName || visibleProductName,
        description: schemaDescription,
        code: product.code,
        article: product.article,
        producer: product.producer,
        group: productGroup,
        subGroup: productSubgroup,
        quantity: product.quantity,
        priceUah: initialPriceUah,
        supplierOrder: productSupplierOrder,
        canonicalUrl,
        imageUrls: seoImages.images,
        aggregateRating: reviewStats ?? undefined,
        reviews: initialReviews ?? undefined,
      })
    : null;
  const itemPageJsonLd = buildProductItemPageJsonLd({
    siteUrl,
    canonicalUrl,
    name: visibleProductName,
    description: schemaDescription,
    imageUrl: productHasKnownPhoto ? productSeoImageUrl : "",
    hasProductSchema: Boolean(jsonLd),
  });
  const breadcrumbJsonLd = buildProductBreadcrumbJsonLd({
    siteUrl,
    canonicalUrl,
    name: visibleProductName,
    topCategoryName: topCategoryPath ? buildVisibleCatalogGroupName(productCategory) : undefined,
    topCategoryPath: topCategoryPath || undefined,
    groupName: visibleProductGroup || undefined,
    groupPath: groupLandingPath,
    subGroupName: visibleProductSubgroup || undefined,
    subGroupPath: productSubgroup ? categoryLandingHref : null,
  });
  const isInStock = Number.isFinite(product.quantity) && product.quantity > 0;
  const faqJsonLd = !isModalView
    ? buildProductFaqJsonLd({
        name: visibleProductName,
        producer: product.producer,
        group: visibleProductGroup,
        subGroup: visibleProductSubgroup,
        hasPrice: initialPriceUah != null,
        quantity: product.quantity,
      })
    : null;
  // Horizontal padding matches the header/section-nav's own px-3/sm:px-5/
  // lg:px-7 scale exactly — it used to be a smaller, independent p-2.5/
  // sm:p-3.5/lg:p-4 scale, so the content cards' left edge sat inset from
  // the nav pills' left edge instead of sharing the same grid line.
  const heroProductImageClass = "mx-auto aspect-square w-full max-w-[560px] rounded-none !bg-white";
  const descriptionTextClass = isModalView
    ? "mt-1.5 space-y-2 break-words text-sm font-medium leading-relaxed text-slate-700"
    : "mt-2.5 space-y-2.5 break-words text-[14px] font-medium leading-[1.62] text-slate-700 sm:text-[15px]";
  const chatPrefillMessage = [
    "Потрібна консультація по товару:",
    product.name,
    product.code ? `Код: ${product.code}` : null,
    product.article ? `Артикул: ${product.article}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  const breadcrumbItems = ([
    { href: "/", label: "Головна" },
    { href: "/katalog", label: "Каталог" },
    topCategoryPath
      ? { href: topCategoryPath, label: buildVisibleCatalogGroupName(productCategory) }
      : null,
    groupLandingPath && productGroup
      ? { href: groupLandingPath, label: visibleProductGroup }
      : null,
    productSubgroup &&
    productSubgroup.toLowerCase() !== (productGroup || "").toLowerCase()
      ? { href: categoryLandingHref, label: visibleProductSubgroup }
      : null,
  ].filter(Boolean) as Array<{ href: string; label: string }>).filter(
    (item, index, items) =>
      items.findIndex((candidate) => candidate.href === item.href) === index
  );
  const normalizedProductArticle = hasResolvedCatalogProduct
    ? (product.article || "").trim()
    : "";
  const normalizedProductCode = (product.code || resolvedCode || "").trim();
  const hasDistinctProductCode =
    Boolean(normalizedProductArticle) &&
    Boolean(normalizedProductCode) &&
    normalizedProductArticle.toLowerCase() !== normalizedProductCode.toLowerCase();
  const productIdentifierLabel = normalizedProductArticle
    ? hasDistinctProductCode
      ? "Артикул"
      : "Артикул / код"
    : normalizedProductCode
      ? "Код товару"
      : "Ідентифікатор";
  const productIdentifierValue =
    normalizedProductArticle || normalizedProductCode || "-";
  const hasProductIdentifier = productIdentifierValue !== "-";
  const productHeadingText = buildFrontendProductHeading(product.name, {
    producer: product.producer,
    article: product.article,
    group: productGroup,
    subGroup: productSubgroup,
  });
  const productAnalogCodes = hasResolvedCatalogProduct
    ? parseAnalogCodesFromName(product.name).filter(
        (code) => code.toLowerCase() !== normalizedProductArticle.toLowerCase()
      )
    : [];
  // The category eyebrow above the H1 used to say "Деталь для автомобіля"
  // unconditionally — true of every row in the catalog, so it told the
  // visitor nothing they didn't already know from being on a product page.
  // The subgroup/group name is real, specific context (e.g. "Гальмівні
  // колодки"); only fall back to the generic phrase when neither is known.
  // Same delivery figure as /inform/delivery; each promise links to its page.
  const deliveryDays =
    informationSections.find((section) => section.key === "delivery")?.facts[0]?.value || "1–2 дні";
  const productHeroHighlights: Array<{ label: string; icon: typeof Truck; href?: string }> = [
    {
      label: isAccessoryProduct ? "Уточнимо параметри" : "Перевіримо за VIN",
      icon: ShieldCheck,
    },
    {
      label: "Самовивіз у Львові",
      icon: MapPin,
      href: "/inform/location",
    },
    {
      label: `Доставка ${deliveryDays}`,
      icon: Truck,
      href: "/inform/delivery",
    },
  ];
  // Product page's own critical CSS (see app/lib/critical-css.ts): React
  // hoists this small render-blocking <link> into <head>, and the root
  // layout's loader then fetches the full site stylesheet without blocking
  // first paint. Without the file the full stylesheet stays render-blocking.
  const criticalCssHref = resolveCriticalCssHref("product");
  const adminEditGate = (
    <ProductPageAdminEditGate
      code={product.code || resolvedCode}
      article={product.article || ""}
      name={product.name || ""}
      producer={product.producer || ""}
      priceEuro={product.priceEuro ?? null}
      costPriceEuro={product.costPriceEuro ?? null}
      group={product.group || ""}
      subGroup={product.subGroup || ""}
      category={product.category || ""}
      quantity={product.quantity ?? 0}
      description={product.description || ""}
    />
  );

  return (
    <div
      className={`product-page min-h-screen text-slate-900 ${isModalView ? "bg-white" : ""}`}
      data-embedded={isModalView ? "true" : undefined}
    >
      {criticalCssHref ? (
        <link rel="stylesheet" href={criticalCssHref} precedence={CRITICAL_CSS_PRECEDENCE} />
      ) : null}
      <div
        className={
          isModalView
            ? "mx-auto w-full max-w-[1080px] px-2 py-2 sm:px-3 sm:py-3"
            : "page-shell-inline py-2.5 sm:py-4"
        }
      >
        <article
          className={`overflow-clip border border-slate-200/80 bg-white shadow-[0_24px_70px_rgba(15,23,42,0.10)] ${
            isModalView ? "rounded-2xl" : "rounded-[24px] sm:rounded-[32px]"
          }`}
        >
          {/* In the quick-view modal there is no pinned navigation row: the
              admin bar opens the card instead. Renders nothing for visitors. */}
          {isModalView && adminEditGate}
          <header className="product-hero relative border-b border-slate-200/80 bg-white px-3 pb-4 pt-3 sm:px-5 sm:pb-6 sm:pt-4 lg:px-7 lg:pb-7">
            <div className="product-hero-inner relative mx-auto w-full min-w-0">
              {!isModalView && (
                <div className="product-navigation-row">
                  <nav aria-label="Навігаційні хлібні крихти" className="product-breadcrumbs">
                    <ol className="swipe-rail swipe-rail--free flex items-center gap-1 whitespace-nowrap pb-1 text-[11px] font-semibold text-slate-500 sm:text-[12px]">
                      {breadcrumbItems.map((item, index) => (
                        <li
                          key={`${item.href}:${item.label}:${index}`}
                          className="inline-flex items-center gap-1"
                        >
                          {index > 0 ? (
                            <ChevronRight size={13} className="text-slate-300" aria-hidden="true" />
                          ) : null}
                          <Link href={item.href} prefetch={false} className="rounded-md px-1.5 py-1 transition hover:bg-white hover:text-sky-700">
                            {item.label}
                          </Link>
                        </li>
                      ))}
                    </ol>
                  </nav>
                  <div className="product-pinned-controls">
                    {/* Admin bar, pinned with the navigation directly above it. The
                        slot keeps its row reserved for admins from first paint
                        (app/lib/admin-layout-hint.ts), so the page doesn't drop. */}
                    <div className="product-admin-slot">{adminEditGate}</div>
                    <ProductNavBuyStrip name={visibleProductName} />
                    <ProductSectionNav
                      items={[
                        { href: "#product-description", label: "Опис і характеристики", shortLabel: "Опис" },
                        { href: "#product-alternatives", label: "Аналоги" },
                        { href: "#product-reviews", label: "Відгуки" },
                        { href: "#product-faq", label: "Популярні запитання", shortLabel: "Питання" },
                      ]}
                    />
                  </div>
                </div>
              )}

              <div className="product-layout">
                <ProductIdentitySticky>
                <div className="product-hero-gallery flex min-w-0 flex-col gap-4">
                  <div className="product-hero-media relative flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white">
                    <div className="product-hero-stage relative flex aspect-square items-center justify-center p-5 sm:p-8">
                      <ProductImageWithFallback
                        alt={buildProductImageAlt({ productName: visibleProductName, producer: product.producer, article: product.article })}
                        width={720}
                        height={720}
                        loading="eager"
                        decoding="async"
                        fetchPriority="high"
                        zoomEnabled
                        productCode={product.code || resolvedCode}
                        articleHint={product.article}
                        hasKnownPhoto={productHasCatalogPhoto}
                        stableSrc={productHasCatalogPhoto ? productSeoImagePath : undefined}
                        fallbackSrc={!productHasCatalogPhoto ? seoImages.primary : undefined}
                        preferCachedPreview
                        syncWithProductGallery
                        // The page's LCP image goes straight to /product-image,
                        // which already serves a cached, recompressed WebP
                        // (measured: median 14 KB / 800px, p90 37 KB). Through
                        // /_next/image every product × width was a separate
                        // cold AVIF encode on the VPS — 0.9–1.5 s before the
                        // first byte, i.e. most of the page's LCP.
                        unoptimized
                        className={heroProductImageClass}
                      />
                    </div>
                    <ProductGallery
                      code={product.code || resolvedCode}
                      productName={product.name}
                      initialImages={galleryImageUrls}
                      initialImagesResolved={galleryResult !== null}
                      mainImageSrc={productHasCatalogPhoto ? productSeoImagePath : null}
                    />
                  </div>
                </div>
                  <div className="product-identity-details">
                    <div className="product-identity-meta">
                      {hasDistinctProductCode ? (
                        <p className="product-identifier-code">
                          <span className="product-identifier-code-label">Код товару</span>
                          <span className="product-identifier-code-value">{normalizedProductCode}</span>
                        </p>
                      ) : null}
                      {/* The reviews close the page, so this is a jump link
                          beside the code, not part of the product's facts. */}
                      <a href="#product-reviews" className="product-review-button">
                        <Star size={14} className="fill-amber-400 text-amber-400" aria-hidden="true" />
                        {reviewStats ? (
                          <>
                            <strong>{reviewStats.avgRating.toFixed(1)}</strong>
                            <span className="product-review-count">· {reviewStats.ratingCount} відгуків</span>
                          </>
                        ) : (
                          <span>Залишити відгук</span>
                        )}
                      </a>
                    </div>
                    <div className="product-title-wrap relative">
                      <h1
                        title={productHeadingText}
                        className="product-title font-display w-full break-words text-[clamp(1.45rem,3.2vw,2.65rem)] font-extrabold leading-[1.14] tracking-[-0.025em] text-slate-950 [overflow-wrap:break-word] [text-wrap:pretty]"
                      >
                        {productHeadingText}
                      </h1>
                    </div>

                  <div className="product-summary-details">
                    <div className="product-specs">
                      {product.producer ? (
                        <div className="product-spec">
                          <span className="product-spec-media" data-logo={producerLogoPath ? "true" : undefined}>
                            {producerLogoPath ? (
                              <Image
                                src={producerLogoPath}
                                alt={`Логотип виробника ${product.producer}`}
                                width={64}
                                height={36}
                                loading="lazy"
                              />
                            ) : (
                              <BadgeCheck size={18} aria-hidden="true" />
                            )}
                          </span>
                          <dl className="product-spec-text">
                            <dt>Виробник</dt>
                            <dd>
                              {producerLandingPath ? (
                                <Link href={producerLandingPath} prefetch={false}>{product.producer}</Link>
                              ) : (
                                product.producer
                              )}
                            </dd>
                          </dl>
                        </div>
                      ) : null}
                      {hasProductIdentifier ? (
                        <div className="product-spec">
                          <span className="product-spec-media">
                            <Hash size={17} aria-hidden="true" />
                          </span>
                          <dl className="product-spec-text">
                            <dt>{productIdentifierLabel}</dt>
                            <dd className="product-spec-code">{productIdentifierValue}</dd>
                          </dl>
                        </div>
                      ) : null}
                      {visibleProductSubgroup || visibleProductGroup ? (
                        <div className="product-spec" data-wide="true">
                          <span className="product-spec-media">
                            <PackageSearch size={18} aria-hidden="true" />
                          </span>
                          <dl className="product-spec-text">
                            <dt>Категорія</dt>
                            <dd>
                              <Link href={categoryLandingHref} prefetch={false}>{visibleProductSubgroup || visibleProductGroup}</Link>
                            </dd>
                          </dl>
                        </div>
                      ) : null}
                    </div>
                  </div>

                    <div className="product-help">
                      <span className="product-help-icon" aria-hidden="true">
                        <MessageCircleQuestion size={18} />
                      </span>
                      <p className="product-overview-description">{isAccessoryProduct
                        ? "Потрібна допомога з вибором? Повідомте менеджеру артикул і потрібні параметри — уточнимо характеристики та комплектацію."
                        : "Потрібно перевірити сумісність? Надішліть VIN або дані автомобіля — менеджер допоможе з підбором."}</p>
                      <TelegramProductLink code={product.code} inStock={isInStock || productSupplierOrder} />
                    </div>

                    <div className="product-summary-highlights mt-4 flex flex-wrap items-center gap-x-4 gap-y-3 px-1 text-xs font-medium text-slate-600">
                      {productHeroHighlights.map(({ label, icon: HighlightIcon, href }) =>
                        href ? (
                          <Link key={label} href={href} prefetch={false} className="product-highlight-link inline-flex items-center gap-1.5">
                            <HighlightIcon size={14} className="text-sky-700" aria-hidden="true" />
                            {label}
                          </Link>
                        ) : (
                          <span key={label} className="inline-flex items-center gap-1.5">
                            <HighlightIcon size={14} className="text-sky-700" aria-hidden="true" />
                            {label}
                          </span>
                        )
                      )}
                    </div>

                  </div>
                  <div className="product-hero-purchase">
                    <ProductPurchasePanelClient
                      lookupKeys={lookupKeys}
                      isModalView={isModalView}
                      initialPriceUah={initialPriceUah}
                      initialCostPriceUah={initialCostPriceUah}
                      initialHasPromo={promoTeaser.resolved ? promoTeaser.hasPromo : undefined}
                      initialPromoPercent={promoTeaser.promoPercent}
                      hasKnownNoPrice={product.priceEuro === null}
                      resolvedCode={resolvedCode}
                      product={product}
                      isInStock={isInStock}
                    />
                  </div>
                </ProductIdentitySticky>
                <div className="product-hero-content min-w-0">


                  <div className="order-3 min-w-0 lg:order-3">
                    <section id="product-description" className="mt-6 scroll-mt-24">
                      <div className="grid gap-2.5">
                        <Suspense
                          fallback={
                            <ProductDescriptionClientCard
                              initialText={null}
                              lookupKeys={descriptionLookupKeys}
                              isModalView={isModalView}
                              descriptionTextClass={descriptionTextClass}
                              enableClientLookup
                            />
                          }
                        >
                          <ProductDescriptionServerCard
                            descriptionLookup={descriptionLookup}
                            initialText={product.description || null}
                            lookupKeys={descriptionLookupKeys}
                            isModalView={isModalView}
                            descriptionTextClass={descriptionTextClass}
                            enableClientLookup
                            chatButton={
                              <OpenChatButton
                                message={chatPrefillMessage}
                                title="Відкрити чат з менеджером"
                                className="inline-flex h-9 w-9 items-center justify-center rounded-[12px] border border-sky-200 bg-white text-sky-700 shadow-[0_10px_20px_rgba(14,165,233,0.12)] transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/50"
                              />
                            }
                          />
                        </Suspense>
                      </div>
                    </section>
                    {!isModalView && (
                      <div className="product-service-wrap">
                        <ProductServiceLinks />
                      </div>
                    )}
                  </div>
                  <div className="space-y-4">
                    <div className="space-y-3">
                      {!isModalView && (
                        <div id="product-alternatives" className="scroll-mt-24 space-y-3">
                          <Suspense fallback={<ProductRelatedItemsFallback />}>
                            <ProductRelatedItemsSection
                              product={{
                                code: product.code,
                                article: product.article,
                                name: product.name,
                                producer: product.producer,
                                group: product.group,
                                subGroup: product.subGroup,
                                category: product.category,
                              }}
                              euroRate={recommendationEuroRate}
                              crossReferenceCodes={productAnalogCodes}
                              displayName={productHeadingText}
                              browseLinks={[
                                ...(categoryLandingHref && (visibleProductSubgroup || visibleProductGroup)
                                  ? [{ href: categoryLandingHref, label: `Усі товари: ${visibleProductSubgroup || visibleProductGroup}` }]
                                  : []),
                                ...(producerLandingPath && product.producer
                                  ? [{ href: producerLandingPath, label: `Усі товари ${product.producer}` }]
                                  : []),
                              ]}
                            />
                          </Suspense>
                          <ProductDeferredRecommendations
                            product={{
                              code: product.code,
                              article: product.article,
                              name: product.name,
                              producer: product.producer,
                              quantity: product.quantity,
                              priceEuro: product.priceEuro,
                              group: product.group,
                              subGroup: product.subGroup,
                              category: product.category,
                              hasPhoto: product.hasPhoto,
                            }}
                            euroRate={recommendationEuroRate}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {!isModalView && resolvedCode && (
                    <div id="product-reviews" className="scroll-mt-24">
                      <ProductReviewsSection
                        productCode={resolvedCode}
                        initialReviews={initialReviews}
                      />
                    </div>
                  )}

                  {/* Questions close the page: buyers reach them after the
                      analogs and reviews they came to compare. */}
                  {!isModalView && (
                    <div id="product-faq" className="scroll-mt-24">
                      <ProductFaqSection
                        name={visibleProductName}
                        producer={product.producer}
                        group={visibleProductGroup}
                        subGroup={visibleProductSubgroup}
                        hasPrice={initialPriceUah != null}
                        quantity={product.quantity}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </header>

        </article>
      </div>

      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
        />
      )}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(itemPageJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
      />
      {faqJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(faqJsonLd) }}
        />
      )}
    </div>
  );
}
