import "server-only";

import { cache } from "react";
import { unstable_cache } from "next/cache";

import { brands } from "app/components/brandsData";
import { carBrands } from "app/components/carBrands";
import { getInformationPath, informationPageImage, informationSections } from "app/inform/section-config";
import { getIndexableAutoModelKeys } from "app/lib/auto-directory-data";
import { getAutoModelPhotoUrls } from "app/lib/auto-model-images/read";
import { arrivalPhotos, homeImage, partnershipImage } from "app/lib/landing-page-images";
import { directorySeoImage, logoSeoImage } from "app/lib/directory-seo-image";
import { getCatalogPhotos } from "app/lib/catalog-seo-image";
import { getBrandLogoMap, resolveProducerLogo } from "app/lib/brand-logo";
import { buildAutoBrandPath, buildAutoModelPath, buildGroupItemPath, buildManufacturerPath } from "app/lib/catalog-links";
import { getCatalogSeoFacets } from "app/lib/catalog-seo";
import { getFullGroupsDirectoryData } from "app/lib/groups-directory-data";
import { getFullManufacturersDirectoryData } from "app/lib/manufacturers-directory-data";
import { resolveWithTimeout } from "app/lib/resolve-with-timeout";
import { buildSeoSlug } from "app/lib/seo-slug";
import { getConfiguredSitemapLastModified } from "app/lib/sitemap-dates";
import { isIndexableManufacturerPage } from "app/lib/seo-copy";

export type SitemapChangeFrequency =
  | "always"
  | "hourly"
  | "daily"
  | "weekly"
  | "monthly"
  | "yearly"
  | "never";

export interface SitemapPathEntry {
  path: string;
  lastModified?: string;
  changeFrequency?: SitemapChangeFrequency;
  priority?: number;
  images?: Array<{
    loc: string;
    title?: string;
    caption?: string;
  }>;
}

export const PAGE_SITEMAP_SECTION_PATHS = [
  // Dedicated single-topic sitemaps — listed separately for GSC granularity.
  // (sitemap-pages.xml/sitemap-categories.xml/sitemap-brands.xml used to
  // duplicate these exact same entries under different filenames — removed
  // so every URL is only submitted to Google once.)
  "/information-sitemap.xml",
  "/other-pages-sitemap.xml",
  "/blog-sitemap.xml",
  "/manufacturers-sitemap.xml",
  "/groups-sitemap.xml",
  "/auto-sitemap.xml",
] as const;

const SITEMAP_REVALIDATE_SECONDS = 60 * 60;

const parsePositiveInt = (value: string | undefined, fallbackValue: number) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return fallbackValue;
  return Math.floor(numeric);
};

const parseOptionalPositiveInt = (value: string | undefined) => {
  if (value == null || value.trim() === "") return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return Math.floor(numeric);
};

const SITEMAP_MANUFACTURERS_SOURCE_TIMEOUT_MS = parsePositiveInt(
  process.env.SITEMAP_MANUFACTURERS_SOURCE_TIMEOUT_MS,
  4000
);

const collectGroupListingPaths = (
  groups: Array<{
    label: string;
    slug: string;
    productCount?: number;
    countsKnown?: boolean;
    subgroups: Array<{
      label: string;
      slug: string;
      productCount?: number;
      children: Array<{
        label: string;
        slug: string;
        productCount?: number;
      }>;
    }>;
  }>,
  onlyWithProducts: boolean
) => {
  const subgroupPaths: Array<{
    path: string;
    label: string;
    categoryLabel: string;
    parentLabel: string;
  }> = [];
  const childPaths: Array<{
    path: string;
    label: string;
    categoryLabel: string;
    parentLabel: string;
  }> = [];
  const seenSubgroupPaths = new Set<string>();
  const seenChildPaths = new Set<string>();

  for (const group of groups) {
    const groupSlug = (group.slug || "").trim();
    if (!groupSlug) continue;
    const filterByCount = onlyWithProducts && group.countsKnown !== false;

    for (const subgroup of group.subgroups || []) {
      const subgroupSlug = (subgroup.slug || "").trim();
      if (!subgroupSlug) continue;

      const subgroupPath = buildGroupItemPath(groupSlug, subgroupSlug);
      if (
        (!filterByCount || (subgroup.productCount || 0) > 0) &&
        !seenSubgroupPaths.has(subgroupPath)
      ) {
        seenSubgroupPaths.add(subgroupPath);
        subgroupPaths.push({
          path: subgroupPath,
          label: subgroup.label || group.label,
          categoryLabel: group.label,
          parentLabel: group.label,
        });
      }

      for (const child of Array.isArray(subgroup.children) ? subgroup.children : []) {
        const childSlug = (child.slug || "").trim();
        if (!childSlug) continue;
        if (filterByCount && (child.productCount || 0) <= 0) continue;

        const childPath = buildGroupItemPath(groupSlug, childSlug);
        if (seenChildPaths.has(childPath)) continue;
        seenChildPaths.add(childPath);
        childPaths.push({
          path: childPath,
          label: child.label || subgroup.label || group.label,
          categoryLabel: group.label,
          parentLabel: subgroup.label || group.label,
        });
      }
    }
  }

  return { subgroupPaths, childPaths };
};

const buildGroupsSitemapEntries = async (): Promise<SitemapPathEntry[]> => {
  const contentLastModified = getConfiguredSitemapLastModified("/groups-sitemap.xml");
  const maxGroupPages = parsePositiveInt(process.env.SITEMAP_MAX_GROUP_PAGES, 6000);
  const maxGroupListingPages = parsePositiveInt(
    process.env.SITEMAP_MAX_GROUP_LISTING_PAGES,
    6000
  );
  const maxCategoryLeafPages = parsePositiveInt(
    process.env.SITEMAP_MAX_CATEGORY_LEAF_PAGES,
    12000
  );

  const entries: SitemapPathEntry[] = [
    {
      path: "/groups",
      lastModified: contentLastModified,
      changeFrequency: "weekly",
      priority: 0.88,
      images: [
        {
          loc: directorySeoImage("groups").url,
          title: "Категорії та групи автозапчастин PartsON",
          caption: "Групи, підгрупи та кінцеві категорії автозапчастин у PartsON",
        },
      ],
    },
  ];

  const directoryData = await getFullGroupsDirectoryData().catch(() => null);
  if (!directoryData || directoryData.clientGroups.length === 0) return entries;

  // When the catalog snapshot contains product counts, submit only useful
  // landing pages. Empty tree nodes remain navigable on the site with
  // noindex/follow (see the group pages' metadata), so listing them here
  // would submit URLs Search Console then reports as excluded. If counts are
  // temporarily unavailable, keep the complete tree as a fail-open fallback
  // rather than dropping URLs on an outage. Pages without a product preview
  // still get their category icon via buildGroupSitemapImage.
  const photos = await getCatalogPhotos();
  const buildGroupSitemapImage = (options: Parameters<typeof photos.group>[0]) => ({ loc: photos.group(options).url });
  const onlyWithProducts = directoryData.hasProductCounts;
  const sitemapGroups = directoryData.clientGroups.filter(
    (group) => !onlyWithProducts || group.countsKnown === false || group.productCount > 0
  );

  for (const group of sitemapGroups.slice(0, maxGroupPages)) {
    entries.push({
      path: `/groups/${encodeURIComponent(group.slug)}`,
      lastModified: contentLastModified,
      changeFrequency: "weekly",
      priority: 0.84,
      images: [buildGroupSitemapImage({ categoryLabel: group.label })],
    });
  }

  const { subgroupPaths, childPaths } = collectGroupListingPaths(
    sitemapGroups,
    onlyWithProducts
  );

  for (const entry of subgroupPaths.slice(0, maxGroupListingPages)) {
    entries.push({
      path: entry.path,
      lastModified: contentLastModified,
      changeFrequency: "weekly",
      priority: 0.81,
      images: [
        buildGroupSitemapImage({
          categoryLabel: entry.categoryLabel,
          parentLabel: entry.parentLabel,
          itemLabel: entry.label,
        }),
      ],
    });
  }

  for (const entry of childPaths.slice(0, maxCategoryLeafPages)) {
    entries.push({
      path: entry.path,
      lastModified: contentLastModified,
      changeFrequency: "weekly",
      priority: 0.82,
      images: [
        buildGroupSitemapImage({
          categoryLabel: entry.categoryLabel,
          parentLabel: entry.parentLabel,
          itemLabel: entry.label,
        }),
      ],
    });
  }

  return entries;
};

const buildManufacturersSitemapEntries = async (): Promise<SitemapPathEntry[]> => {
  const contentLastModified = getConfiguredSitemapLastModified("/manufacturers-sitemap.xml");
  const maxManufacturerPages = parseOptionalPositiveInt(
    process.env.SITEMAP_MAX_MANUFACTURER_PAGES
  );

  const entries: SitemapPathEntry[] = [
    {
      path: "/manufacturers",
      lastModified: contentLastModified,
      changeFrequency: "weekly",
      priority: 0.88,
      images: [
        {
          loc: directorySeoImage("manufacturers").url,
          title: "Виробники автозапчастин PartsON",
          caption: "Каталог брендів і виробників автозапчастин з переходом до товарів",
        },
      ],
    },
  ];

  const seenPaths = new Set<string>(entries.map((entry) => entry.path));
  const pushUniqueEntry = (
    path: string,
    lastModified: string | undefined,
    image?: { loc: string; title?: string; caption?: string } | null
  ) => {
    if (!path || seenPaths.has(path)) return;
    seenPaths.add(path);
    entries.push({
      path,
      lastModified,
      changeFrequency: "weekly",
      priority: 0.82,
      images: image ? [image] : undefined,
    });
  };
  const logoMap = await getBrandLogoMap().catch(() => new Map<string, string>());
  const getBrandListLogo = (label: string) =>
    brands.find(
      (brand) => brand.name.localeCompare(label, "uk", { sensitivity: "base" }) === 0
    )?.logo ?? null;
  const { manufacturer: photoForProducer } = await getCatalogPhotos();
  // The same image the page names in og:image and JSON-LD: the logo card,
  // a product photo only for a brand without a logo file.
  const buildProducerImage = (label: string) => {
    const logo = /^no[ _-]*brand$/iu.test(label.trim())
      ? null
      : resolveProducerLogo(label, logoMap) || getBrandListLogo(label);
    const card = logoSeoImage(logo, "");
    if (card) {
      return {
        loc: card.url,
        title: `${label} — логотип виробника`,
        caption: `Логотип ${label} у каталозі автозапчастин PartsON`,
      };
    }
    const photo = photoForProducer(label);
    return photo ? { loc: photo.url } : null;
  };

  // Keep sitemap generation bounded in build/runtime; brands fallback guarantees coverage.
  const facets = await resolveWithTimeout(
    () => getCatalogSeoFacets(),
    null,
    SITEMAP_MANUFACTURERS_SOURCE_TIMEOUT_MS
  );

  // Only brands whose page is indexable: the manufacturer page marks a brand
  // with no public (priced + photographed) products, or a thin generic one,
  // noindex (isIndexableManufacturerPage), and a noindex URL must not be
  // submitted here.
  const hasPublicProducts = (producer: { label: string; productCount?: number }) =>
    typeof producer.productCount !== "number" ||
    isIndexableManufacturerPage(producer.label, producer.productCount);

  if (facets?.producers?.length) {
    for (const producer of facets.producers) {
      if (!hasPublicProducts(producer)) continue;
      pushUniqueEntry(
        buildManufacturerPath(producer.slug),
        contentLastModified,
        buildProducerImage(producer.label)
      );
      if (maxManufacturerPages != null && entries.length >= maxManufacturerPages + 1) {
        break;
      }
    }
  }

  // The directory merges in static-list brands and unfiltered 1C totals
  // (products without price/photo), so it no longer matches what the brand
  // page shows — use it only when the catalog facets were unavailable.
  const directoryData = facets?.producers?.length
    ? null
    : await resolveWithTimeout(
        () => getFullManufacturersDirectoryData(),
        null,
        SITEMAP_MANUFACTURERS_SOURCE_TIMEOUT_MS
      );

  if (directoryData?.clientProducers?.length) {
    for (const producer of directoryData.clientProducers) {
      if (
        directoryData.hasIndexedCounts &&
        !isIndexableManufacturerPage(producer.label, producer.publicProductCount)
      ) {
        continue;
      }
      pushUniqueEntry(
        buildManufacturerPath(producer.slug),
        contentLastModified,
        producer.logoPath
          ? {
              loc: producer.logoPath,
              title: `${producer.label} — виробник автозапчастин`,
              caption: `Логотип бренду ${producer.label} у каталозі автозапчастин PartsON`,
            }
          : buildProducerImage(producer.label)
      );
      if (maxManufacturerPages != null && entries.length >= maxManufacturerPages + 1) {
        break;
      }
    }
  }

  // Fallback source only when both catalog sources were unavailable: added
  // unconditionally, the static list also submitted brands with no products
  // (thin, noindex pages) and spelling duplicates of real producers
  // ("Lemförder" next to the catalog's "LEMFORDER").
  const hasCatalogProducers = entries.length > 1;
  for (const brand of hasCatalogProducers ? [] : brands) {
    pushUniqueEntry(
      buildManufacturerPath(buildSeoSlug(brand.name)),
      contentLastModified,
      brand.logo
        ? {
            loc: brand.logo,
            title: `${brand.name} — виробник автозапчастин`,
            caption: `Офіційний логотип бренду ${brand.name} у каталозі автозапчастин PartsON`,
          }
        : buildProducerImage(brand.name)
    );
    if (maxManufacturerPages != null && entries.length >= maxManufacturerPages + 1) {
      break;
    }
  }

  return entries;
};

const getGroupsSitemapEntriesCached = unstable_cache(
  buildGroupsSitemapEntries,
  ["groups-sitemap-v7-photos"],
  {
    revalidate: SITEMAP_REVALIDATE_SECONDS,
    tags: ["groups-sitemap"],
  }
);

const getManufacturersSitemapEntriesCached = unstable_cache(
  buildManufacturersSitemapEntries,
  ["manufacturers-sitemap-v9-logos"],
  {
    revalidate: SITEMAP_REVALIDATE_SECONDS,
    tags: ["manufacturers-sitemap"],
  }
);

const buildAutoSitemapEntries = async (): Promise<SitemapPathEntry[]> => {
  const contentLastModified = getConfiguredSitemapLastModified("/auto-sitemap.xml");
  const entries: SitemapPathEntry[] = [];
  const seenPaths = new Set<string>();

  const pushUniqueEntry = (
    path: string,
    priority: number,
    changeFrequency: SitemapChangeFrequency,
    image?: { loc: string; title?: string; caption?: string } | null
  ) => {
    if (!path || seenPaths.has(path)) return;
    seenPaths.add(path);
    entries.push({
      path,
      lastModified: contentLastModified,
      changeFrequency,
      priority,
      images: image ? [image] : undefined,
    });
  };

  const getBrandLogo = (name: string) =>
    carBrands.find((brand) => brand.name.localeCompare(name, "uk", { sensitivity: "base" }) === 0)
      ?.logo ?? null;

  for (const brand of carBrands) {
    const logo = logoSeoImage(getBrandLogo(brand.name), "")?.url;
    pushUniqueEntry(
      buildAutoBrandPath(brand.name),
      0.8,
      "weekly",
      logo
        ? {
            loc: logo,
            title: `Логотип ${brand.name}`,
            caption: `Запчастини ${brand.name} за моделлю у PartsON`,
          }
        : null
    );
  }

  const indexableKeys = await getIndexableAutoModelKeys();
  if (!indexableKeys) throw new Error("Auto sitemap snapshot unavailable");
  const photos = await getAutoModelPhotoUrls(indexableKeys);
  for (const key of indexableKeys) {
    const [brand, model] = key.split("::");
    if (!brand || !model) continue;
    // The model's photo, else its make's logo card (as on the page itself).
    const loc = photos.get(key) ?? logoSeoImage(getBrandLogo(brand), "")?.url;
    pushUniqueEntry(buildAutoModelPath(brand, model), 0.7, "monthly", loc ? { loc } : null);
  }

  return entries;
};

const getAutoSitemapEntriesCached = unstable_cache(
  buildAutoSitemapEntries,
  ["auto-sitemap-v8-logos"],
  {
    revalidate: SITEMAP_REVALIDATE_SECONDS,
    tags: ["auto-sitemap"],
  }
);

export const getGroupsSitemapEntries = cache(async () => getGroupsSitemapEntriesCached());

export const getManufacturersSitemapEntries = cache(
  async () => getManufacturersSitemapEntriesCached()
);

export const getAutoSitemapEntries = cache(async () => getAutoSitemapEntriesCached());

export const getInformationSitemapEntries = cache(async (): Promise<SitemapPathEntry[]> => {
  const contentLastModified = getConfiguredSitemapLastModified("/information-sitemap.xml");

  return informationSections.map((section) => ({
    path: getInformationPath(section.key),
    // A section revised on its own (see its updatedAt) reports that date.
    lastModified:
      section.updatedAt && (!contentLastModified || new Date(section.updatedAt) > new Date(contentLastModified))
        ? new Date(section.updatedAt).toISOString()
        : contentLastModified,
    changeFrequency: "monthly",
    priority: section.key === "delivery" ? 0.74 : 0.64,
    images: [
      { loc: informationPageImage(section.key).url },
      ...(section.key === "about" ? [{ loc: "/storefront/photos/partson-store-1.jpg" }] : []),
    ],
  }));
});

export const getOtherPagesSitemapEntries = cache(async (): Promise<SitemapPathEntry[]> => {
  const contentLastModified = getConfiguredSitemapLastModified();

  return [
    {
      path: "/",
      lastModified: getConfiguredSitemapLastModified("/"),
      changeFrequency: "daily",
      priority: 1,
      images: [
        { loc: homeImage.url },
        { loc: "/storefront/photos/bg/store-7-v2.webp" },
        { loc: "/storefront/photos/bg/store-2-detail.webp" },
      ],
    },
    {
      path: "/auto",
      lastModified: getConfiguredSitemapLastModified("/auto"),
      changeFrequency: "weekly",
      priority: 0.9,
      images: [
        {
          loc: directorySeoImage("auto").url,
          title: "Підбір автозапчастин по авто | PartsON",
          caption: "Підбір запчастин за маркою, моделлю та модифікацією авто",
        },
      ],
    },
    {
      path: "/katalog",
      lastModified: contentLastModified,
      changeFrequency: "daily",
      priority: 0.86,
      images: [
        {
          loc: "/opengraph-partson-v4.jpg",
          title: "Каталог автозапчастин PartsON",
          caption: "Пошук автозапчастин за кодом, артикулом, назвою, групою та виробником",
        },
      ],
    },
    {
      path: "/pidbir-za-vin",
      lastModified: getConfiguredSitemapLastModified("/pidbir-za-vin"),
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      path: "/nove-nadkhodzhennya",
      images: arrivalPhotos.map(({ url }) => ({ loc: url })),
      lastModified: getConfiguredSitemapLastModified("/nove-nadkhodzhennya"),
      changeFrequency: "daily",
      priority: 0.8,
    },
    {
      path: "/telegram",
      lastModified: contentLastModified,
      changeFrequency: "monthly",
      priority: 0.6,
      images: [
        {
          loc: "/telegram/bot-welcome.png",
          title: "Telegram-бот PartsON — каталог автозапчастин у Telegram",
          caption: "Підбір автозапчастин за авто, новинки, акції й замовлення в Telegram",
        },
      ],
    },
    {
      path: "/partnership",
      lastModified: getConfiguredSitemapLastModified("/partnership"),
      changeFrequency: "monthly",
      priority: 0.72,
      images: [{ loc: partnershipImage.url }],
    },
    {
      path: "/authors/partson",
      lastModified: contentLastModified,
      changeFrequency: "monthly",
      priority: 0.58,
    },
    {
      path: "/oferta",
      lastModified: contentLastModified,
      changeFrequency: "yearly",
      priority: 0.4,
    },
    {
      path: "/editorial-policy",
      lastModified: contentLastModified,
      changeFrequency: "monthly",
      priority: 0.56,
    },
  ];
});
