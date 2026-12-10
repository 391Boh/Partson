import DirectoryCollection from "app/components/DirectoryCollection";
import CatalogSectionNav from "app/components/CatalogSectionNav";
import DirectoryHeroBackdrop from "app/components/DirectoryHeroBackdrop";
import { cache } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { unstable_cache } from "next/cache";
import { notFound, permanentRedirect } from "next/navigation";
import { ArrowRight, CarFront, Factory, PackageSearch } from "lucide-react";

import CatalogPrefetchLink from "app/components/CatalogPrefetchLink";
import CatalogSeoTextSection from "app/components/CatalogSeoTextSection";
import GroupItemProducerList from "app/components/GroupItemProducerList";
// Despite the name, this is a plain "grid of ProductCards for a product
// list" component with no manufacturer-specific logic (see its own props:
// products/images/euroRate) — reused here instead of duplicating its
// cart/price/image wiring for what was previously a bare text-only list.
import ManufacturerCatalogProducts from "app/manufacturers/[slug]/ManufacturerCatalogProducts";
import {
  directoryCompactMetricAccentClass,
  directoryCompactMetricClass,
  directoryHeaderClass,
  directoryPanelClass,
  directoryPrimaryButtonClass,
} from "app/components/catalog-directory-styles";
import {
  EMPTY_CATALOG_SEO_FACETS,
  getCatalogSeoFacetsWithTimeout,
  type SeoProducerFacet,
} from "app/lib/catalog-seo";
import {
  fetchCatalogProductsByQuery,
  fetchEuroRate,
  type CatalogProduct,
} from "app/lib/catalog-server";
import {
  buildCatalogCategoryPath,
  buildCatalogProducerPath,
  buildGroupItemPath,
  buildManufacturerPath,
  buildManufacturerPathFromLabel,
} from "app/lib/catalog-links";
import { resolveCatalogSeoFacetsWithFallback } from "app/lib/catalog-count-fallback";
import { getBrandLogoMap, getProducerInitials, resolveProducerLogo } from "app/lib/brand-logo";
import { producerDescriptions } from "app/lib/producer-descriptions";
import { getCategoryIconPath } from "app/lib/category-icons";
import { categoryHueStyle } from "app/lib/category-hue";
import { pluralizeCategories, pluralizeManufacturers, pluralizeProducts, pluralizeUk } from "app/lib/pluralize-uk";
import { buildSeoGroupLookup, resolveGroupSeoCounts } from "app/lib/group-seo";
import { getGroupProductPreview } from "app/lib/group-product-image";
import { getAllProductSitemapEntries, getAllProductSitemapSnapshotEntries } from "app/lib/product-sitemap";
import { resolveRenamedGroupRedirect } from "app/lib/group-rename-redirects";
import { getProductTreeDataset } from "app/lib/product-tree";
import { buildProductPath, buildVisibleProductName } from "app/lib/product-url";
import { fixCatalogSpelling } from "app/lib/catalog-label-format";
import { getCatalogSelectionGuide } from "app/lib/catalog-selection-guide";
import { buildVisibleCatalogGroupName } from "app/lib/catalog-group-label";

// Display only: slugs and 1C filters keep the raw 1C label.
const buildVisibleGroupName = buildVisibleCatalogGroupName;
import { isPublicCatalogProduct, withoutCostPrice } from "app/lib/public-catalog-product";
import { getGroupItemSeoCopy } from "app/lib/seo-copy";
import { getGroupBlogLinks } from "app/lib/group-blog-links";
import {
  appendSeoContactLast,
  buildFirstFittingSeoTitle,
  buildPageMetadata,
  lowerFirstSeoWord,
  pickFittingSeoDescription,
} from "app/lib/seo-metadata";
import { buildPlainSeoSlug } from "app/lib/seo-slug";
import { getSiteUrl } from "app/lib/site-url";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { resolveWithTimeout } from "app/lib/resolve-with-timeout";
import { shortenRevalidateForIncompleteRender } from "app/lib/isr-retry";

export const revalidate = 3600;
export const dynamicParams = true;
// Default covers the real subgroup/leaf page count (151, see .env.example)
// plus headroom, so every group-item page in the sitemap pre-renders at
// build by default.
const GROUP_ITEM_STATIC_PARAMS_LIMIT_DEFAULT = 200;
const GROUP_ITEM_STATIC_PARAMS_FALLBACK_TIMEOUT_MS = 4500;
const GROUP_ITEM_PAGE_SEO_FACETS_TIMEOUT_MS = 400;
const GROUP_ITEM_PRODUCER_SPLIT_PAGE_SIZE = 220;
const GROUP_ITEM_PRODUCER_SPLIT_MAX_PAGES = 2;
const GROUP_ITEM_PRODUCER_SPLIT_TIMEOUT_MS = 700;
const CATEGORY_TOP_PRODUCTS_LIMIT = 10;
// ISR serves the previous HTML while a page regenerates, so this wait is
// almost never on a visitor's critical path — but too short a wait is what
// left category pages cached without products (and product photos) for
// Googlebot.
const CATEGORY_TOP_PRODUCTS_TIMEOUT_MS = 2600;
const CATEGORY_TOP_PRODUCTS_FETCH_TIMEOUT_MS = 2400;
const isProductionBuildPhase =
  process.env.NEXT_PHASE === "phase-production-build" ||
  process.env.NEXT_PRIVATE_BUILD_WORKER === "1" ||
  process.env.npm_lifecycle_event === "build";

interface GroupItemPageParams {
  slug: string;
  itemSlug: string;
}

interface GroupItemPageProps {
  params: Promise<GroupItemPageParams>;
}

type GroupItemPageData = {
  groupLabel: string;
  groupSlug: string;
  groupLegacySlug?: string;
  label: string;
  itemSlug: string;
  parentSubgroupLabel: string;
  parentSubgroupSlug?: string;
  productCount: number;
  /** False when 1C counts were unavailable: then 0 means "unknown", not "empty". */
  countsKnown: boolean;
  producersCount: number;
  catalogPath: string;
  producerSplit: Array<{
    label: string;
    slug: string;
    productCount: number;
    catalogPath: string;
    manufacturerPath: string;
    logoPath?: string | null;
    initials?: string;
    description?: string | null;
  }>;
  children: Array<{
    label: string;
    slug: string;
    productCount: number;
  }>;
};

type GroupItemProducerEntry = GroupItemPageData["producerSplit"][number];

const parsePositiveInt = (value: string | undefined, fallbackValue: number) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallbackValue;
  return Math.floor(numeric);
};

const normalizeValue = (value: string | null | undefined) =>
  (value || "").replace(/\s+/g, " ").trim();

const formatCount = (value: number) =>
  Number.isFinite(value) && value > 0 ? value.toLocaleString("uk-UA") : "0";

const normalizeLookupKey = (value: string | null | undefined) =>
  normalizeValue(value).toLocaleLowerCase("uk-UA");

const buildFacetLookupKeys = (value: string | null | undefined) => {
  const normalized = normalizeValue(value);
  if (!normalized) return [] as string[];

  return Array.from(
    new Set([
      normalizeLookupKey(normalized),
      normalizeLookupKey(buildPlainSeoSlug(normalized)),
    ])
  );
};

const facetMatches = (
  candidate: { label: string; slug?: string },
  targetKeys: Set<string>
) =>
  [
    ...buildFacetLookupKeys(candidate.label),
    normalizeLookupKey(candidate.slug),
  ].some((key) => key && targetKeys.has(key));

const buildProductDedupeKey = (item: CatalogProduct) => {
  const code = normalizeLookupKey(item.code);
  const article = normalizeLookupKey(item.article);
  const producer = normalizeLookupKey(item.producer);
  const name = normalizeLookupKey(item.name);

  if (code) return producer ? `code:${code}|producer:${producer}` : `code:${code}`;
  if (article) {
    return producer ? `article:${article}|producer:${producer}` : `article:${article}`;
  }
  if (name) return producer ? `name:${name}|producer:${producer}` : `name:${name}`;
  return "";
};

const buildGroupItemProducerSplit = (options: {
  producers: SeoProducerFacet[];
  // True 1C "Категорія" — needed separately from groupLabel (Група tier,
  // used for facet matching) because a direct-group match still has to link
  // into the catalog as (group=Категорія, subcategory=Група): 1C's exact-
  // match filters expect that pairing for a "promoted" 2-tier item, not
  // (group=Група) alone — see the analogous comment in
  // resolveGroupFilterParams (app/lib/auto-directory-data.ts).
  categoryLabel: string;
  groupLabel: string;
  itemLabels: string[];
}): GroupItemProducerEntry[] => {
  const groupKeys = new Set(buildFacetLookupKeys(options.groupLabel));
  const itemKeys = new Set(options.itemLabels.flatMap((label) => buildFacetLookupKeys(label)));
  if (itemKeys.size === 0) return [];

  return options.producers
    .map((producer) => {
      // The same leaf category can land at different tiers per producer in
      // 1C's own data — some producers report it as their own top-level
      // Група directly (2-tier item, no real subdivision below it), others
      // nest it as a Підгруппа under a different parent Група (3-tier item).
      // Try the direct-group match first (cheaper, and the common case for
      // producers with sparse categorization), then fall back to searching
      // inside the matched parent group's own subgroups.
      const directGroup = (producer.topGroups ?? []).find((group) =>
        facetMatches(group, itemKeys)
      );
      if (directGroup) {
        const value = Number(directGroup.productCount);
        const productCount = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
        if (productCount <= 0) return null;

        return {
          label: producer.label,
          slug: producer.slug,
          productCount,
          catalogPath: buildCatalogProducerPath(
            producer.label,
            options.categoryLabel,
            directGroup.label,
            { expandHierarchy: true }
          ),
          manufacturerPath: producer.slug
          ? buildManufacturerPath(producer.slug)
          : buildManufacturerPathFromLabel(producer.label),
        };
      }

      if (groupKeys.size === 0) return null;

      const matchedGroup = (producer.topGroups ?? []).find((group) =>
        facetMatches(group, groupKeys)
      );
      if (!matchedGroup) return null;

      const productCount = (matchedGroup.subgroups ?? []).reduce((sum, subgroup) => {
        if (!facetMatches(subgroup, itemKeys)) return sum;
        const value = Number(subgroup.productCount);
        return Number.isFinite(value) && value > 0 ? sum + Math.floor(value) : sum;
      }, 0);
      if (productCount <= 0) return null;

      return {
        label: producer.label,
        slug: producer.slug,
        productCount,
        catalogPath: buildCatalogProducerPath(
          producer.label,
          options.groupLabel,
          options.itemLabels[0],
          { expandHierarchy: true }
        ),
        manufacturerPath: producer.slug
          ? buildManufacturerPath(producer.slug)
          : buildManufacturerPathFromLabel(producer.label),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
    .sort((left, right) => {
      if (right.productCount !== left.productCount) {
        return right.productCount - left.productCount;
      }
      return left.label.localeCompare(right.label, "uk", { sensitivity: "base" });
    });
};

const collectDirectGroupItemProducerSplitUncached = async (
  catalogGroupLabel: string,
  catalogSubcategoryLabel: string
): Promise<GroupItemProducerEntry[]> => {
    const normalizedGroup = normalizeValue(catalogGroupLabel);
    const normalizedSubcategory = normalizeValue(catalogSubcategoryLabel);
    if (!normalizedSubcategory) return [];

    const producerProducts = new Map<string, { label: string; productKeys: Set<string> }>();
    let cursor = "";
    let cursorField = "";

    for (let page = 1; page <= GROUP_ITEM_PRODUCER_SPLIT_MAX_PAGES; page += 1) {
      const result = await fetchCatalogProductsByQuery({
        page: cursor ? 1 : page,
        limit: GROUP_ITEM_PRODUCER_SPLIT_PAGE_SIZE,
        group: normalizedGroup || null,
        subcategory: normalizedSubcategory,
        cursor: cursor || undefined,
        cursorField: cursorField || undefined,
        sortOrder: "none",
        includePriceEnrichment: false,
        preferLegacySource: false,
        forceAllgoodsSource: true,
        expandHierarchy: true,
        timeoutMs: GROUP_ITEM_PRODUCER_SPLIT_TIMEOUT_MS,
        retries: 0,
        retryDelayMs: 100,
        cacheTtlMs: 1000 * 60 * 30,
      }).catch(() => ({
        items: [],
        hasMore: false,
        nextCursor: "",
        cursorField: "",
      }));

      for (const item of result.items) {
        const producerLabel = normalizeValue(item.producer);
        if (!producerLabel) continue;

        const productKey = buildProductDedupeKey(item);
        if (!productKey) continue;

        const producerKey = normalizeLookupKey(producerLabel);
        const entry =
          producerProducts.get(producerKey) ||
          {
            label: producerLabel,
            productKeys: new Set<string>(),
          };
        entry.productKeys.add(productKey);
        producerProducts.set(producerKey, entry);
      }

      const nextCursor = normalizeValue(result.nextCursor);
      if (!result.hasMore || !nextCursor || nextCursor === cursor) break;

      cursor = nextCursor;
      cursorField = normalizeValue(result.cursorField);
    }

    return Array.from(producerProducts.values())
      .map((entry) => ({
        label: entry.label,
        slug: buildPlainSeoSlug(entry.label),
        productCount: entry.productKeys.size,
        catalogPath: buildCatalogProducerPath(
          entry.label,
          normalizedGroup || undefined,
          normalizedSubcategory,
          { expandHierarchy: true }
        ),
        manufacturerPath: buildManufacturerPathFromLabel(entry.label),
      }))
      .filter((entry) => entry.productCount > 0)
      .sort((left, right) => {
        if (right.productCount !== left.productCount) {
          return right.productCount - left.productCount;
        }
        return left.label.localeCompare(right.label, "uk", { sensitivity: "base" });
      });
};

const collectDirectGroupItemProducerSplitCached = unstable_cache(
  collectDirectGroupItemProducerSplitUncached,
  ["group-item:producer-split:v3"],
  { revalidate: 60 * 30 }
);

const collectDirectGroupItemProducerSplit = cache(
  collectDirectGroupItemProducerSplitCached
);

const fetchCategoryTopProductsUncached = async (
  groupLabel: string,
  subcategoryLabel: string
): Promise<CatalogProduct[]> => {
  const normalizedGroup = normalizeValue(groupLabel);
  const normalizedSubcategory = normalizeValue(subcategoryLabel);
  if (!normalizedSubcategory) return [];

  const result = await fetchCatalogProductsByQuery({
    page: 1,
    limit: CATEGORY_TOP_PRODUCTS_LIMIT,
    group: normalizedGroup || null,
    subcategory: normalizedSubcategory,
    sortOrder: "none",
    includePriceEnrichment: false,
    preferLegacySource: false,
    forceAllgoodsSource: true,
    expandHierarchy: true,
    timeoutMs: CATEGORY_TOP_PRODUCTS_FETCH_TIMEOUT_MS,
    retries: 0,
    retryDelayMs: 100,
    cacheTtlMs: 1000 * 60 * 30,
  });

  const items = result.items.filter((item) => Boolean(item.code) && Boolean(item.name));
  // A 1C timeout surfaces as an empty list. Throwing keeps unstable_cache from
  // storing it for 30 minutes; the page falls back to [] and retries soon.
  if (items.length === 0) throw new Error("Category top products unavailable");
  return items;
};

// Every public product of the group from the snapshot written at build
// (generate-seo-counts): plain links so Google can reach all of them — the
// product block above shows only the top few, live from 1C. No 1C request.
const GROUP_ALL_PRODUCTS_LINK_LIMIT = 300;
const getGroupProductLinks = async (groupLabel: string, itemLabel: string, skipCodes: Set<string>) => {
  const item = normalizeValue(itemLabel).toLowerCase();
  const group = normalizeValue(groupLabel).toLowerCase();
  if (!item) return [];
  const entries = await getAllProductSitemapSnapshotEntries().catch(() => []);
  return entries
    .filter((entry) => {
      if (skipCodes.has(entry.code)) return false;
      const labels = [entry.group, entry.subGroup].map((value) => normalizeValue(value).toLowerCase());
      if (!labels.includes(item)) return false;
      const parents = [entry.category, entry.group].map((value) => normalizeValue(value).toLowerCase());
      return !group || group === item || parents.includes(group);
    })
    .slice(0, GROUP_ALL_PRODUCTS_LINK_LIMIT);
};

const getCategoryTopProductsCached = unstable_cache(
  fetchCategoryTopProductsUncached,
  ["group-item:top-products:v2"],
  { revalidate: 60 * 30 }
);

const getCategoryTopProducts = cache(getCategoryTopProductsCached);

const resolveGroupItemProducerSplit = async (options: {
  seoProducers: SeoProducerFacet[];
  // True 1C "Категорія" — see the comment on buildGroupItemProducerSplit's
  // categoryLabel field. Usually equal to catalogGroupLabel below, except
  // when catalogGroupLabel is itself a Група (the "child under a subgroup"
  // call site, where the live-query pairing needs Група+Підгруппа but a
  // producer-side promoted match still needs the real Категорія).
  categoryLabel: string;
  seoGroupLabel: string;
  seoItemLabels: string[];
  catalogGroupLabel: string;
  catalogSubcategoryLabel: string;
}) => {
  const seoSplit = buildGroupItemProducerSplit({
    producers: options.seoProducers,
    categoryLabel: options.categoryLabel,
    groupLabel: options.seoGroupLabel,
    itemLabels: options.seoItemLabels,
  });
  if (seoSplit.length > 0) return seoSplit;
  if (isProductionBuildPhase) return seoSplit;

  const directSplit = await collectDirectGroupItemProducerSplit(
    options.catalogGroupLabel,
    options.catalogSubcategoryLabel
  ).catch(() => []);

  return directSplit.length > 0 ? directSplit : seoSplit;
};

const getGroupItemBySlugs = cache(
  async (groupSlug: string, itemSlug: string): Promise<GroupItemPageData | null> => {
    const [dataset, rawGroupSeoFacets] = await Promise.all([
      getProductTreeDataset().catch(() => null),
      getCatalogSeoFacetsWithTimeout(GROUP_ITEM_PAGE_SEO_FACETS_TIMEOUT_MS).catch(
        () => EMPTY_CATALOG_SEO_FACETS
      ),
    ]);
    const seoFacets = await resolveCatalogSeoFacetsWithFallback(
      rawGroupSeoFacets,
      getAllProductSitemapEntries
    );
    let countsKnown = seoFacets.totalProductCount > 0;
    const group = dataset?.groups.find(
      (entry) => entry.slug === groupSlug || entry.legacySlug === groupSlug
    );
    if (!group) {
      const groupRouteKeys = new Set([normalizeLookupKey(groupSlug)]);
      const itemRouteKeys = new Set([normalizeLookupKey(itemSlug)]);
      const seoGroup = seoFacets.groups.find((entry) =>
        facetMatches(entry, groupRouteKeys)
      );
      const seoSubgroup = seoGroup?.subgroups.find((entry) =>
        facetMatches(entry, itemRouteKeys)
      );
      if (!seoGroup || !seoSubgroup) return null;

      const producerSplit = await resolveGroupItemProducerSplit({
        seoProducers: seoFacets.producers,
        categoryLabel: seoGroup.label,
        // producer.topGroups is keyed by the Група tier (seoSubgroup here),
        // not the Категорія tier (seoGroup) — matching seoGroup.label above
        // meant this never found a producer (see the analogous fix on
        // /groups/[slug]/page.tsx's resolveTopProducers).
        seoGroupLabel: seoSubgroup.label,
        seoItemLabels: [seoSubgroup.label],
        catalogGroupLabel: seoGroup.label,
        catalogSubcategoryLabel: seoSubgroup.label,
      });
      const producerProductCount = producerSplit.reduce(
        (sum, producer) => sum + producer.productCount,
        0
      );

      return {
        groupLabel: seoGroup.label,
        groupSlug: seoGroup.slug,
        groupLegacySlug: undefined,
        label: seoSubgroup.label,
        itemSlug: seoSubgroup.slug,
        parentSubgroupLabel: "",
        parentSubgroupSlug: undefined,
        productCount: Math.max(seoSubgroup.productCount, producerProductCount),
        producersCount: producerSplit.length,
        catalogPath: buildCatalogCategoryPath(seoGroup.label, seoSubgroup.label, {
          expandHierarchy: true,
        }),
        producerSplit,
        countsKnown,
        children: [],
      };
    }
    const counts = resolveGroupSeoCounts(group, buildSeoGroupLookup(seoFacets.groups));
    countsKnown = countsKnown && counts.countsKnown;

    const subgroup = group.subgroups.find(
      (entry) => entry.slug === itemSlug || entry.legacySlug === itemSlug
    );
    if (subgroup) {
      const allChildren = subgroup.children.map((child) => ({
        ...child,
        productCount: counts.childProductCounts.get(child.slug) ?? 0,
      }));
      // With real counts, list only subgroups that hold public products; the
      // empty ones stay reachable by URL (noindex), as on /groups.
      const children = countsKnown
        ? allChildren.filter((child) => child.productCount > 0)
        : allChildren;
      const producerSplit = await resolveGroupItemProducerSplit({
        seoProducers: seoFacets.producers,
        categoryLabel: group.label,
        // producer.topGroups is keyed by the Група tier (subgroup here), not
        // the Категорія tier (group) — see the analogous fix on
        // /groups/[slug]/page.tsx's resolveTopProducers.
        seoGroupLabel: subgroup.label,
        seoItemLabels: [subgroup.label, ...children.map((child) => child.label)],
        catalogGroupLabel: group.label,
        catalogSubcategoryLabel: subgroup.label,
      });
      const producerProductCount = producerSplit.reduce(
        (sum, producer) => sum + producer.productCount,
        0
      );

      return {
        groupLabel: group.label,
        groupSlug: group.slug,
        groupLegacySlug: group.legacySlug,
        label: subgroup.label,
        itemSlug: subgroup.slug,
        parentSubgroupLabel: "",
        parentSubgroupSlug: undefined,
        productCount: Math.max(
          counts.subgroupProductCounts.get(subgroup.slug) ?? 0,
          producerProductCount
        ),
        producersCount: producerSplit.length,
        catalogPath: buildCatalogCategoryPath(group.label, subgroup.label, {
          expandHierarchy: true,
        }),
        producerSplit,
        countsKnown,
        children,
      };
    }

    for (const entry of group.subgroups) {
      const child = entry.children.find(
        (candidate) => candidate.slug === itemSlug || candidate.legacySlug === itemSlug
      );
      if (!child) continue;
      const producerSplit = await resolveGroupItemProducerSplit({
        seoProducers: seoFacets.producers,
        // group (the true Категорія) here, NOT entry — entry is the Група
        // and is correct as catalogGroupLabel below (paired with child.label
        // for the live Група+Підгруппа query), but a direct-group match on
        // the producer side still needs the real Категорія to link into the
        // catalog correctly (see buildGroupItemProducerSplit's comment).
        categoryLabel: group.label,
        // Same Група-tier fix as above — entry is the Група containing this
        // Підгруппа-level child, group is still the Категорія.
        seoGroupLabel: entry.label,
        seoItemLabels: [child.label],
        catalogGroupLabel: entry.label,
        catalogSubcategoryLabel: child.label,
      });
      const producerProductCount = producerSplit.reduce(
        (sum, producer) => sum + producer.productCount,
        0
      );

      return {
        groupLabel: group.label,
        groupSlug: group.slug,
        groupLegacySlug: group.legacySlug,
        label: child.label,
        itemSlug: child.slug,
        parentSubgroupLabel: entry.label,
        parentSubgroupSlug: entry.slug,
        productCount: Math.max(
          counts.childProductCounts.get(child.slug) ?? 0,
          producerProductCount
        ),
        producersCount: producerSplit.length,
        catalogPath: buildCatalogCategoryPath(entry.label, child.label, {
          expandHierarchy: true,
        }),
        producerSplit,
        countsKnown,
        children: [],
      };
    }

    const groupKeys = new Set([
      ...buildFacetLookupKeys(group.label),
      normalizeLookupKey(group.slug),
      normalizeLookupKey(group.legacySlug),
    ]);
    const itemRouteKeys = new Set([normalizeLookupKey(itemSlug)]);
    const seoGroup = seoFacets.groups.find((entry) =>
      facetMatches(entry, groupKeys)
    );
    const seoSubgroup = seoGroup?.subgroups.find((entry) =>
      facetMatches(entry, itemRouteKeys)
    );
    if (!seoGroup || !seoSubgroup) return null;

    const producerSplit = await resolveGroupItemProducerSplit({
      seoProducers: seoFacets.producers,
      categoryLabel: seoGroup.label,
      // Same Група-tier fix as above.
      seoGroupLabel: seoSubgroup.label,
      seoItemLabels: [seoSubgroup.label],
      catalogGroupLabel: seoGroup.label,
      catalogSubcategoryLabel: seoSubgroup.label,
    });
    const producerProductCount = producerSplit.reduce(
      (sum, producer) => sum + producer.productCount,
      0
    );

    return {
      groupLabel: seoGroup.label,
      groupSlug: group.slug,
      groupLegacySlug: group.legacySlug,
      label: seoSubgroup.label,
      itemSlug: seoSubgroup.slug,
      parentSubgroupLabel: "",
      parentSubgroupSlug: undefined,
      productCount: Math.max(seoSubgroup.productCount, producerProductCount),
      producersCount: producerSplit.length,
      catalogPath: buildCatalogCategoryPath(seoGroup.label, seoSubgroup.label, {
        expandHierarchy: true,
      }),
      producerSplit,
      countsKnown,
      children: [],
    };
  }
);

const SEO_DESCRIPTION_TAILS = [
  ". Ціни, наявність у Львові, підбір за артикулом і VIN, доставка по Україні.",
  ". Ціни, наявність у Львові, підбір за VIN, доставка по Україні.",
  ". Ціни й наявність у Львові, доставка по Україні.",
  ". Ціни й наявність у Львові.",
] as const;

// Names the leading brands so the snippet answers "which makers?" and
// matches brand-qualified queries ("масляний фільтр bosch").
const buildGroupItemDescription = (item: GroupItemPageData) => {
  const visibleLabel = buildVisibleGroupName(item.label);
  // buildVisibleProductName("") returns the generic "Товар" placeholder.
  const visibleParentLabel = item.parentSubgroupLabel
    ? buildVisibleGroupName(item.parentSubgroupLabel)
    : "";
  const subject =
    visibleParentLabel &&
    visibleParentLabel.toLocaleLowerCase("uk-UA") !== visibleLabel.toLocaleLowerCase("uk-UA")
      ? `${visibleLabel} (${lowerFirstSeoWord(visibleParentLabel)})`
      : visibleLabel;
  const productCountLabel =
    item.productCount > 0
      ? `${item.productCount.toLocaleString("uk-UA")} ${pluralizeProducts(item.productCount)}`
      : "актуальні товари";
  const producersLabel =
    item.producersCount > 1
      ? ` від ${item.producersCount.toLocaleString("uk-UA")} ${pluralizeUk(item.producersCount, "виробника", "виробників", "виробників")}`
      : "";
  const leadingBrands = [...item.producerSplit]
    .filter((producer) => producer.productCount > 0 && producer.label.trim())
    .sort((a, b) => b.productCount - a.productCount)
    .map((producer) => producer.label.trim());
  const buildBrandsClause = (count: number) =>
    count > 0 && leadingBrands.length ? ` — ${leadingBrands.slice(0, count).join(", ")}` : "";
  const guide = getCatalogSelectionGuide(item.label, item.parentSubgroupLabel);
  const tails = guide
    ? [". Ціни й характеристики, самовивіз у Львові та доставка по Україні.", ". Ціни й наявність, доставка по Україні.", ". Ціни й наявність."]
    : SEO_DESCRIPTION_TAILS;

  return appendSeoContactLast(
    pickFittingSeoDescription(
      [3, 2, 1, 0].flatMap((brandCount) =>
        tails.map(
          (tail) => `${subject} у PartsON: ${productCountLabel}${producersLabel}${buildBrandsClause(brandCount)}${tail}`
        )
      )
    )
  );
};

const buildGroupPagePath = (groupSlug: string) => `/groups/${encodeURIComponent(groupSlug)}`;

const dedupeGroupItemStaticParams = (
  params: Array<{ slug: string; itemSlug: string }>
) => {
  const seen = new Set<string>();
  return params.filter((entry) => {
    const key = `${entry.slug}/${entry.itemSlug}`;
    if (!entry.slug || !entry.itemSlug || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const buildStaticSlugCandidates = (
  ...values: Array<string | null | undefined>
) =>
  Array.from(
    new Set(values.map((value) => normalizeValue(value)).filter(Boolean))
  );

// The <title> targets the commercial query ("масляний фільтр купити",
// "… ціна", "… львів"). Third-level items keep their parent as context —
// "Ремонтні комплекти" alone is ambiguous, "— Гальмівний супорт" is not.
// buildFirstFittingSeoTitle drops tail words before Google would truncate.
const GROUP_ITEM_TITLE_TAILS = [" — купити, ціни у Львові", " — купити, ціни", " — ціни"] as const;

const buildGroupItemTitle = (item: GroupItemPageData) => {
  const visibleLabel = buildVisibleGroupName(item.label);
  const visibleContext = item.parentSubgroupLabel
    ? buildVisibleGroupName(item.parentSubgroupLabel)
    : "";
  const hasDistinctContext =
    Boolean(visibleContext) &&
    visibleContext.toLocaleLowerCase("uk-UA") !==
      visibleLabel.toLocaleLowerCase("uk-UA");

  if (hasDistinctContext) {
    const contextualBase = `${visibleLabel} — ${visibleContext}`;
    const contextualTitle = buildFirstFittingSeoTitle(contextualBase, [": купити, ціни", ": ціни", ""]);
    return contextualTitle;
  }

  return buildFirstFittingSeoTitle(visibleLabel, GROUP_ITEM_TITLE_TAILS);
};

export async function generateStaticParams() {
  const limit = parsePositiveInt(
    process.env.SEO_GROUP_ITEM_STATIC_PARAMS_LIMIT,
    GROUP_ITEM_STATIC_PARAMS_LIMIT_DEFAULT
  );
  if (limit <= 0) return [];

  const dataset = await getProductTreeDataset().catch(() => null);
  const treeParams =
    dataset?.groups.flatMap((group) => {
      const groupSlugs = buildStaticSlugCandidates(
        group.slug,
        group.legacySlug,
        buildPlainSeoSlug(group.label)
      );

      return group.subgroups.flatMap((subgroup) => {
        const subgroupSlugs = buildStaticSlugCandidates(
          subgroup.slug,
          subgroup.legacySlug,
          buildPlainSeoSlug(subgroup.label)
        );
        const childParams = subgroup.children.flatMap((child) => {
          const childSlugs = buildStaticSlugCandidates(
            child.slug,
            child.legacySlug,
            buildPlainSeoSlug(child.label)
          );

          return groupSlugs.flatMap((slug) =>
            childSlugs.map((itemSlug) => ({ slug, itemSlug }))
          );
        });

        return [
          ...groupSlugs.flatMap((slug) =>
            subgroupSlugs.map((itemSlug) => ({ slug, itemSlug }))
          ),
          ...childParams,
        ];
      });
    }) ?? [];

  try {
    const seoFacets = await getCatalogSeoFacetsWithTimeout(
      GROUP_ITEM_STATIC_PARAMS_FALLBACK_TIMEOUT_MS
    );
    return dedupeGroupItemStaticParams(
      [
        ...treeParams,
        ...seoFacets.groups.flatMap((group) =>
          (Array.isArray(group.subgroups) ? group.subgroups : []).flatMap((subgroup) => [
            {
              slug: group.slug,
              itemSlug: subgroup.slug,
            },
            {
              slug: buildPlainSeoSlug(group.label),
              itemSlug: buildPlainSeoSlug(subgroup.label),
            },
          ])
        ),
      ]
    ).slice(0, limit);
  } catch {
    return dedupeGroupItemStaticParams(treeParams).slice(0, limit);
  }
}

export async function generateMetadata({ params }: GroupItemPageProps): Promise<Metadata> {
  const { slug, itemSlug } = await params;
  const item = await getGroupItemBySlugs(slug, itemSlug);

  if (!item) {
    return {
      title: "Категорію не знайдено",
      robots: {
        index: false,
        follow: false,
      },
    };
  }

  const title = buildGroupItemTitle(item);

  return buildPageMetadata({
    title,
    description: buildGroupItemDescription(item),
    canonicalPath: buildGroupItemPath(item.groupSlug, item.itemSlug),
    keywords: [
      item.label,
      `${item.label} автозапчастини`,
      `купити ${item.label}`,
      `${item.label} львів`,
      `${item.label} ціна`,
      `${item.label} доставка україна`,
      item.groupLabel,
      `каталог ${item.label}`,
      `виробники ${item.label}`,
    ],
    openGraphTitle: `${title} | PartsON`,
    // The segment's opengraph-image/twitter-image card (1200×630) supplies
    // og/twitter images; explicit ones here would override it.
    image: null,
    // Use the parent category icon when this group has no product preview.
    // A node with no public products stays navigable (noindex, follow) like an
    // empty model page; unknown counts keep it indexable (fail open).
    index: !(item.countsKnown && item.productCount === 0),
    follow: true,
  });
}

export default async function GroupItemPage({ params }: GroupItemPageProps) {
  const { slug, itemSlug } = await params;
  const item = await getGroupItemBySlugs(slug, itemSlug);
  if (!item) {
    // The group may have been renamed from the admin panel.
    const renamedPath = await resolveRenamedGroupRedirect([slug, itemSlug]);
    if (renamedPath) permanentRedirect(renamedPath);
    notFound();
  }
  if (slug !== item.groupSlug || itemSlug !== item.itemSlug) {
    permanentRedirect(buildGroupItemPath(item.groupSlug, item.itemSlug));
  }

  // Effective catalog group filter: for child items use the parent subgroup label,
  // for top-level subgroup items use the group label.
  const catalogGroupLabel = item.parentSubgroupLabel || item.groupLabel;
  // Kicked off now and awaited near its first use below (brandLogoMap) — it
  // has no dependency on topProducts/euroRate, so it can run alongside them
  // instead of waiting for that chain plus all the sync work in between.
  const brandLogoMapPromise = getBrandLogoMap().catch(() => new Map<string, string>());
  const topProducts = isProductionBuildPhase
    ? ([] as CatalogProduct[])
    : await resolveWithTimeout(
        () => getCategoryTopProducts(catalogGroupLabel, item.label),
        [] as CatalogProduct[],
        CATEGORY_TOP_PRODUCTS_TIMEOUT_MS
      );
  const visibleProducts = topProducts.filter((p) => Boolean(p.code) && Boolean(p.name));
  const groupProductLinks = await getGroupProductLinks(
    catalogGroupLabel,
    item.label,
    new Set(visibleProducts.map((product) => product.code))
  );
  // No productCount guard: during `next build` and on 1C timeouts the count
  // can be missing too, so it can't tell a slow render from an empty category.
  if (visibleProducts.length === 0) {
    await shortenRevalidateForIncompleteRender();
  }
  const euroRate = visibleProducts.some(
    (product) => typeof product.priceEuro === "number" && product.priceEuro > 0
  )
    ? await resolveWithTimeout(() => fetchEuroRate(), null, 500).catch(() => null)
    : null;

  const siteUrl = getSiteUrl();
  const pagePath = buildGroupItemPath(item.groupSlug, item.itemSlug);
  const groupPagePath = buildGroupPagePath(item.groupSlug);
  const canonicalPageUrl = `${siteUrl}${pagePath}`;
  const categoryIconPath = getCategoryIconPath(item.groupLabel);
  const productPreview = getGroupProductPreview({
    categoryLabel: item.groupLabel,
    parentLabel: item.parentSubgroupLabel || item.groupLabel,
    itemLabel: item.label,
  });
  const primaryImagePath = productPreview?.url || categoryIconPath;
  const primaryImageUrl = `${siteUrl}${primaryImagePath}`;
  const visibleLabel = buildVisibleGroupName(item.label);
  const visibleGroupLabel = buildVisibleGroupName(item.groupLabel);
  const visibleParentLabel = item.parentSubgroupLabel ? buildVisibleGroupName(item.parentSubgroupLabel) : "";
  const selectionGuide = getCatalogSelectionGuide(item.label, item.parentSubgroupLabel);
  const primaryImageAlt =
    productPreview?.alt || `Категорія автозапчастин «${visibleLabel}»`;
  const pageDescription = selectionGuide?.intro ?? (item.parentSubgroupLabel
    ? `Підгрупа ${visibleLabel} у групі ${visibleParentLabel} категорії ${visibleGroupLabel}. Тут можна перейти до товарів, брендів, аналогів і перевірити наявність у каталозі.`
    : `Група ${visibleLabel} у категорії ${visibleGroupLabel} з прямим переходом до товарів, виробників і суміжних категорій автозапчастин.`);
  const producerProductsTotal = item.producerSplit.reduce(
    (sum, producer) => sum + producer.productCount,
    0
  );
  const brandLogoMap = await brandLogoMapPromise;
  const topProducerSplit = item.producerSplit.slice(0, 24).map((producer) => ({
    ...producer,
    logoPath: producer.logoPath ?? resolveProducerLogo(producer.label, brandLogoMap),
    initials: producer.initials ?? getProducerInitials(producer.label),
    description: producer.description ?? producerDescriptions[producer.label] ?? null,
  }));
  const seoCopy = getGroupItemSeoCopy({
    label: item.label,
    groupLabel: item.groupLabel,
    parentSubgroupLabel: item.parentSubgroupLabel,
    productCount: item.productCount,
    producersCount: item.producersCount,
    childrenCount: item.children.length,
    producers: item.producerSplit.map((producer) => producer.label),
  });

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${canonicalPageUrl}#collection-page`,
    name: buildGroupItemTitle(item),
    url: canonicalPageUrl,
    description: buildGroupItemDescription(item),
    image: {
      "@type": "ImageObject",
      url: primaryImageUrl,
      contentUrl: primaryImageUrl,
      width: productPreview?.width ?? 512,
      height: productPreview?.height ?? 512,
      caption: primaryImageAlt,
    },
    inLanguage: "uk-UA",
    about: [
      { "@type": "Thing", name: item.groupLabel },
      { "@type": "Thing", name: item.label },
    ],
    primaryImageOfPage: {
      "@type": "ImageObject",
      url: primaryImageUrl,
      contentUrl: primaryImageUrl,
      width: productPreview?.width ?? 512,
      height: productPreview?.height ?? 512,
      caption: primaryImageAlt,
    },
    isPartOf: {
      "@type": "WebSite",
      name: "PartsON",
      url: siteUrl,
    },
  };

  // Product + Offer markup belongs on each product's own page (Google limits
  // product rich results and merchant listings to single-product pages); this
  // category page lists its products by URL only, and only public products
  // whose pages are indexable.
  const schemaProducts = visibleProducts.filter(isPublicCatalogProduct);
  const productItemListJsonLd = schemaProducts.length > 0
    ? {
        "@context": "https://schema.org",
        "@type": "ItemList",
        "@id": `${canonicalPageUrl}#product-list`,
        name: `Популярні товари: ${visibleLabel}`,
        numberOfItems: schemaProducts.length,
        itemListElement: schemaProducts.map((product, index) => ({
          "@type": "ListItem",
          position: index + 1,
          url: `${siteUrl}${buildProductPath({
            code: product.code,
            article: product.article,
            name: product.name,
            producer: product.producer,
            group: product.group,
            subGroup: product.subGroup,
            category: product.category,
          })}`,
          name: fixCatalogSpelling(buildVisibleProductName(product.name)),
        })),
      }
    : null;

  const breadcrumbItems = [
    {
      "@type": "ListItem",
      position: 1,
      name: "Головна",
      item: siteUrl,
    },
    {
      "@type": "ListItem",
      position: 2,
      name: "Групи товарів",
      item: `${siteUrl}/groups`,
    },
      {
        "@type": "ListItem",
        position: 3,
        name: buildVisibleGroupName(item.groupLabel),
        item: `${siteUrl}${groupPagePath}`,
      },
  ];

  if (item.parentSubgroupLabel) {
    breadcrumbItems.push(
      {
        "@type": "ListItem",
        position: 4,
        name: buildVisibleGroupName(item.parentSubgroupLabel),
        item: `${siteUrl}${buildGroupItemPath(
          item.groupSlug,
          item.parentSubgroupSlug || item.itemSlug
        )}`,
      },
      {
        "@type": "ListItem",
        position: 5,
        name: buildVisibleGroupName(item.label),
        item: canonicalPageUrl,
      }
    );
  } else {
    breadcrumbItems.push({
      "@type": "ListItem",
      position: 4,
      name: buildVisibleGroupName(item.label),
      item: canonicalPageUrl,
    });
  }

  return (
    <div className="catalog-directory-page directory-detail-page directory-detail-shell cat-hued py-5 sm:py-7" style={categoryHueStyle(item.groupLabel)}>
      <div key={`${item.groupSlug}/${item.itemSlug}`} className="space-y-4 sm:space-y-5">
        <section className="directory-detail-hero relative overflow-hidden rounded-[30px] border border-white/90 bg-[radial-gradient(circle_at_4%_0%,rgba(20,184,166,0.14),transparent_35%),radial-gradient(circle_at_96%_4%,rgba(14,165,233,0.13),transparent_38%),linear-gradient(138deg,rgba(255,255,255,0.99)_0%,rgba(247,251,254,0.97)_56%,rgba(241,249,247,0.94)_100%)] p-4 shadow-[0_30px_72px_rgba(15,23,42,0.10),0_8px_26px_rgba(13,148,136,0.06)] ring-1 ring-slate-200/60 sm:p-5 lg:p-6">
          <DirectoryHeroBackdrop tone="groups" />
          <CatalogSectionNav current="groups" />
          <div className="pointer-events-none absolute inset-x-10 top-0 h-10 bg-gradient-to-r from-transparent via-teal-300/45 to-transparent blur-xl" />
          <div className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-teal-300/80 to-transparent" />

          <div className="relative z-[1] mb-4 flex flex-wrap items-center justify-between gap-3">
            <nav aria-label="Навігаційні хлібні крихти">
              <ol className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
                <li className="inline-flex items-center gap-2">
                  <Link href="/" className="transition hover:text-slate-800">Головна</Link>
                </li>
                <li className="inline-flex items-center gap-2">
                  <span aria-hidden="true">/</span>
                  <Link href="/groups" className="transition hover:text-slate-800">Категорії</Link>
                </li>
                <li className="inline-flex items-center gap-2">
                  <span aria-hidden="true">/</span>
                  <Link href={groupPagePath} className="transition hover:text-slate-800">{visibleGroupLabel}</Link>
                </li>
                <li className="inline-flex items-center gap-2">
                  <span aria-hidden="true">/</span>
                  <span className="text-slate-700">{visibleLabel}</span>
                </li>
              </ol>
            </nav>

          </div>

          <div className="relative grid max-w-4xl gap-5">
            <div className="directory-detail-identity grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
              <div className="flex h-24 w-36 items-center justify-center overflow-hidden rounded-[24px] border border-white/90 bg-white/86 p-2 shadow-[0_18px_42px_rgba(15,23,42,0.09),0_0_0_6px_rgba(20,184,166,0.06)] ring-1 ring-teal-100/80 sm:h-28 sm:w-44 sm:p-3">
                <Image
                  src={primaryImagePath}
                  alt={primaryImageAlt}
                  width={productPreview?.width ?? 48}
                  height={productPreview?.height ?? 48}
                  sizes="(min-width: 640px) 176px, 144px"
                  className="h-full w-full object-contain"
                  unoptimized={Boolean(productPreview)}
                  priority
                />
              </div>

              <div className="min-w-0">


                <h1 className="directory-heading-hero mt-3 text-[2rem] leading-[1.1] text-slate-950 sm:text-[2.45rem]">
                  {visibleLabel}
                </h1>
                <p className="mt-3 max-w-4xl text-sm leading-6 text-slate-600 sm:text-[15px]">
                  {pageDescription}{" "}
                  У каталозі —{" "}
                  <strong>
                    {item.countsKnown
                      ? <>{item.productCount.toLocaleString("uk-UA")} {pluralizeUk(item.productCount, "товар", "товари", "товарів")}</>
                      : "товари цієї категорії"}
                  </strong>
                  {item.producersCount > 0 ? (
                    <>
                      {" "}від{" "}
                      <strong>
                        {item.producersCount.toLocaleString("uk-UA")} {pluralizeUk(item.producersCount, "виробника", "виробників", "виробників")}
                      </strong>
                    </>
                  ) : null}
                  .
                </p>

                <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <CatalogPrefetchLink
                      href={item.catalogPath}
                      className={directoryPrimaryButtonClass}
                    >
                      Перейти в каталог
                    </CatalogPrefetchLink>
                  </div>
                </div>
              </div>
            </div>

          </div>
        </section>
      </div>


      {item.children.length > 0 ? (
        <section className={`${directoryPanelClass} mt-6`}>
          <div className={directoryHeaderClass}>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="directory-kicker text-[10px] uppercase text-teal-800">
                  Навігація
                </p>
                <h2 className="directory-heading mt-1 text-slate-900">
                  Підгрупи запчастин
                </h2>
              </div>
              <span className={directoryCompactMetricAccentClass}>
                {formatCount(item.children.length)} {pluralizeCategories(item.children.length)}
              </span>
            </div>
          </div>
          <DirectoryCollection as="ul" labels={item.children.map(child => child.label)} className="cat-groups cat-groups--leaf p-3 sm:p-4" placeholder="Знайти підгрупу">
            {item.children.map((child) => {
              const childPreview = getGroupProductPreview({
                categoryLabel: item.groupLabel,
                itemLabel: child.label,
                parentLabel: item.label,
              });

              return (
                <li key={child.slug} className="cat-group">
                  <CatalogPrefetchLink
                    href={buildGroupItemPath(item.groupSlug, child.slug)}
                    prefetchOnViewport
                    className="cat-group-head"
                  >
                    <span className="cat-group-thumb">
                      {childPreview ? (
                        <Image src={childPreview.url} alt="" aria-hidden width={64} height={64} sizes="64px" />
                      ) : (
                        <PackageSearch className="h-5 w-5" aria-hidden />
                      )}
                    </span>
                    <span className="cat-group-text">
                      <span className="cat-group-title">{buildVisibleGroupName(child.label)}</span>
                      <span className="cat-group-meta">
                        {formatCount(child.productCount)} {pluralizeProducts(child.productCount)}
                      </span>
                    </span>
                    <span className="cat-group-arrow" aria-hidden>
                      <ArrowRight className="h-4 w-4" />
                    </span>
                  </CatalogPrefetchLink>
                </li>
              );
            })}
          </DirectoryCollection>
        </section>
      ) : null}

      <section className={`${directoryPanelClass} mt-8`}>
        <div className={directoryHeaderClass}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="directory-kicker text-[11px] uppercase text-teal-800">
                Розподіл за виробниками
              </p>
              <h2 className="directory-heading mt-1 text-xl text-slate-900 sm:text-2xl">
                Виробники у категорії {visibleLabel}
              </h2>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
                На сторінці зібрані бренди, які реально зустрічаються в цій категорії. Це дає змогу перейти або на сторінку виробника, або одразу у вже відфільтрований каталог потрібного бренду.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <span className={directoryCompactMetricAccentClass}>
                <span>{item.producersCount.toLocaleString("uk-UA")}</span>
                <span className="font-semibold text-teal-700">{pluralizeManufacturers(item.producersCount)}</span>
              </span>
              <span className={directoryCompactMetricClass}>
                <span>{(producerProductsTotal || item.productCount).toLocaleString("uk-UA")}</span>
                <span className="font-semibold text-slate-500">{pluralizeProducts(producerProductsTotal || item.productCount)}</span>
              </span>
            </div>
          </div>
        </div>

        <GroupItemProducerList
          initialItems={topProducerSplit}
          groupLabel={item.groupLabel}
          catalogGroupLabel={catalogGroupLabel}
          categoryLabel={item.label}
          catalogPath={item.catalogPath}
        />
      </section>

      {visibleProducts.length > 0 && (
        <section className={`${directoryPanelClass} mt-6`}>
          <div className={directoryHeaderClass}>
            <p className="directory-kicker text-[11px] uppercase text-teal-800">
              Товари категорії
            </p>
            <h2 className="directory-heading mt-1 text-xl text-slate-900 sm:text-2xl">
              Товари категорії: {visibleLabel}
            </h2>
          </div>
          <div className="p-3 sm:p-4">
            <ManufacturerCatalogProducts
              products={visibleProducts.map(withoutCostPrice)}
              euroRate={euroRate ?? undefined}
            />
          </div>
        </section>
      )}

      {groupProductLinks.length > 0 && (
        <section className={`${directoryPanelClass} mt-6`}>
          <details className="group-all-products">
            <summary className="flex cursor-pointer items-center justify-between gap-3 p-4 text-base font-bold text-slate-900 sm:p-5 sm:text-lg">
              <span>
                {visibleProducts.length > 0 ? "Інші товари" : "Усі товари"}: {visibleLabel}{" "}
                <span className="font-semibold text-slate-500">({groupProductLinks.length})</span>
              </span>
              <span aria-hidden="true" className="text-sm font-semibold text-teal-700">Показати</span>
            </summary>
            <ul className="grid gap-x-6 gap-y-1.5 px-4 pb-5 text-sm sm:grid-cols-2 sm:px-5 lg:grid-cols-3">
              {groupProductLinks.map((entry) => (
                <li key={entry.code} className="min-w-0">
                  <Link
                    href={buildProductPath({
                      code: entry.code,
                      article: entry.article,
                      name: entry.name,
                      producer: entry.producer,
                      group: entry.group,
                      subGroup: entry.subGroup,
                      category: entry.category,
                    })}
                    prefetch={false}
                    className="text-slate-700 underline-offset-2 hover:text-teal-800 hover:underline"
                  >
                    {fixCatalogSpelling(buildVisibleProductName(entry.name || entry.code))}
                  </Link>
                  {entry.producer || entry.article ? (
                    <span className="text-slate-500"> — {[entry.producer, entry.article].filter(Boolean).join(" ")}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        </section>
      )}

      {getGroupBlogLinks(item.label).length > 0 && (
        <section className={`${directoryPanelClass} mt-6`} aria-labelledby="group-guides-title">
          <div className={directoryHeaderClass}>
            <p className="directory-kicker text-[11px] uppercase text-teal-800">Корисні статті</p>
            <h2 id="group-guides-title" className="directory-heading mt-1 text-xl text-slate-900 sm:text-2xl">
              Перед покупкою: {visibleLabel}
            </h2>
          </div>
          <ul className="grid gap-2 p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-3">
            {getGroupBlogLinks(item.label).map((guide) => (
              <li key={guide.slug}>
                <Link
                  href={`/blog/${guide.slug}`}
                  prefetch={false}
                  className="flex min-h-[48px] items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold leading-5 text-slate-800 transition-colors hover:border-teal-300 hover:text-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
                >
                  <span>{guide.title}</span>
                  <span aria-hidden="true" className="text-teal-700">→</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <CatalogSeoTextSection
        contained={false}
        badge={item.parentSubgroupLabel ? "Підгрупа запчастин" : "Група запчастин"}
        title={seoCopy.title}
        lead={seoCopy.intro}
        topics={selectionGuide ? selectionGuide.checks.map((text, index) => ({
          title: ["Призначення та параметри", "Сумісність і розміри", "Комплектація та застосування"][index],
          text: `Перевірте ${text}.`,
          icon: PackageSearch,
        })) : [
          {
            title: "Товари категорії",
            text: item.countsKnown
              ? `У каталозі для цієї категорії зібрано ${item.productCount.toLocaleString("uk-UA")} ${pluralizeProducts(item.productCount)} із цінами та актуальними характеристиками.`
              : "Відкрийте каталог категорії, щоб переглянути товари, ціни та характеристики.",
            icon: PackageSearch,
          },
          {
            title: "Виробники й аналоги",
            text: item.producersCount > 0
              ? `Порівнюйте пропозиції ${item.producersCount.toLocaleString("uk-UA")} ${pluralizeManufacturers(item.producersCount)} і переходьте одразу до відфільтрованого асортименту.`
              : "У каталозі категорії можна уточнити виробника й порівняти характеристики доступних варіантів.",
            icon: Factory,
          },
          {
            title: "Перевірка сумісності",
            text: "Перед замовленням звірте артикул і параметри деталі; для точного результату скористайтеся підбором за авто або VIN.",
            icon: CarFront,
          },
        ]}
        paragraphs={seoCopy.paragraphs}
        links={[
          { href: item.catalogPath, label: `Товари ${visibleLabel}` },
          { href: groupPagePath, label: `Група ${visibleGroupLabel}` },
          selectionGuide
            ? { href: "/groups", label: "Усі категорії товарів" }
            : { href: "/auto", label: "Підбір за авто" },
        ]}
      />

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: safeJsonLd({
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: breadcrumbItems,
          }),
        }}
      />
      {productItemListJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(productItemListJsonLd) }}
        />
      )}
    </div>
  );
}
