import DirectoryCollection from "app/components/DirectoryCollection";
import CatalogSectionNav from "app/components/CatalogSectionNav";
import HeroTitleText from "app/components/HeroTitleText";
import DirectoryHeroBackdrop from "app/components/DirectoryHeroBackdrop";
import { cache } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { ArrowRight, Factory, FolderTree, PackageSearch } from "lucide-react";

import CatalogPrefetchLink from "app/components/CatalogPrefetchLink";
import CatalogSeoTextSection from "app/components/CatalogSeoTextSection";
import {
  directoryCompactMetricAccentClass,
  directoryPrimaryButtonClass,
} from "app/components/catalog-directory-styles";
import {
  getCatalogSeoFacetsWithTimeout,
} from "app/lib/catalog-seo";
import {
  buildCatalogCategoryPath,
  buildGroupItemPath,
  buildManufacturerPath,
} from "app/lib/catalog-links";
import { getBrandLogoMap, getProducerInitials, resolveProducerLogo } from "app/lib/brand-logo";
import { resolveCatalogSeoFacetsWithFallback } from "app/lib/catalog-count-fallback";
import { getCategoryIconPath } from "app/lib/category-icons";
import { categoryHueStyle } from "app/lib/category-hue";
import { buildSeoGroupLookup, resolveGroupSeoCounts } from "app/lib/group-seo";
import { getGroupProductPreview } from "app/lib/group-product-image";
import {
  pluralizeManufacturers,
  pluralizeProducts,
  pluralizeSubgroups,
  pluralizeUk,
} from "app/lib/pluralize-uk";
import { getAllProductSitemapEntries } from "app/lib/product-sitemap";
import { resolveRenamedGroupRedirect } from "app/lib/group-rename-redirects";
import { getProductTreeDataset } from "app/lib/product-tree";
import { buildVisibleCatalogGroupName, isAccessoriesCatalogGroup } from "app/lib/catalog-group-label";

// Display only: slugs and 1C filters keep the raw 1C label.
const buildVisibleGroupName = buildVisibleCatalogGroupName;
import { getGroupSeoCopy } from "app/lib/seo-copy";
import {
  appendSeoContactLast,
  buildAdaptiveSeoTitle,
  buildFirstFittingSeoTitle,
  buildPageMetadata,
  lowerFirstSeoWord,
  pickFittingSeoDescription,
} from "app/lib/seo-metadata";
import { buildPlainSeoSlug } from "app/lib/seo-slug";
import { getSiteUrl } from "app/lib/site-url";
import { safeJsonLd } from "app/lib/safe-json-ld";

export const revalidate = 3600;
export const dynamicParams = true;
// Default covers the real top-level group count (14, see .env.example) plus
// headroom, so every group page in the sitemap pre-renders at build by
// default.
const GROUP_STATIC_PARAMS_LIMIT_DEFAULT = 20;
const GROUP_STATIC_PARAMS_FALLBACK_TIMEOUT_MS = 4500;
const GROUP_PAGE_SEO_FACETS_TIMEOUT_MS = 500;
interface GroupPageParams {
  slug: string;
}

interface GroupPageProps {
  params: Promise<GroupPageParams>;
}

type GroupPageData = {
  label: string;
  slug: string;
  legacySlug?: string;
  productCount: number;
  /** False when 1C counts were unavailable: then 0 means "unknown", not "empty". */
  countsKnown: boolean;
  subgroupsCount: number;
  subgroups: Array<{
    label: string;
    slug: string;
    productCount: number;
    children: Array<{
      label: string;
      slug: string;
      productCount: number;
    }>;
  }>;
  topProducers: Array<{ label: string; slug: string }>;
  /**
   * Set when the slug names a lower tier (Група/Підгрупа) of the 3-level
   * tree: that page lives at /groups/<section>/<item>, so the flat URL
   * redirects there instead of rendering a second indexable copy.
   */
  redirectPath?: string;
};

const parsePositiveInt = (value: string | undefined, fallbackValue: number) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallbackValue;
  return Math.floor(numeric);
};

const normalizeValue = (value: string | null | undefined) =>
  (value || "").replace(/\s+/g, " ").trim();

const formatCount = (value: number) =>
  Number.isFinite(value) && value > 0 ? value.toLocaleString("uk-UA") : "0";

const sameLabel = (left: string, right: string) =>
  normalizeValue(left).localeCompare(normalizeValue(right), "uk", { sensitivity: "accent" }) === 0;

// /groups/<slug> used to render every catalog group flat ("akumulyatory-6q4qkj").
// Since the tree became Розділ → Група → Підгрупа, groups below the top tier
// have their page at /groups/<section>/<item>; find it by slug or label.
const findNestedGroupPath = (
  dataset: Awaited<ReturnType<typeof getProductTreeDataset>> | null,
  slug: string,
  label?: string
) => {
  if (!dataset) return null;
  const matches = (entry: { label: string; slug: string; legacySlug?: string }) =>
    entry.slug === slug ||
    entry.legacySlug === slug ||
    buildPlainSeoSlug(entry.label) === slug ||
    Boolean(label && sameLabel(entry.label, label));
  for (const section of dataset.groups) {
    const subgroup = section.subgroups.find(matches);
    if (subgroup) return buildGroupItemPath(section.slug, subgroup.slug);
  }
  for (const section of dataset.groups) {
    for (const subgroup of section.subgroups) {
      const child = subgroup.children.find(matches);
      if (child) return buildGroupItemPath(section.slug, child.slug);
    }
  }
  return null;
};

const getGroupBySlug = cache(async (slug: string): Promise<GroupPageData | null> => {
  // Same independent dataset/facets shape as the sibling [itemSlug] page —
  // see its `Promise.all([dataset, rawGroupSeoFacets])` below.
  const [dataset, rawSeoFacets] = await Promise.all([
    getProductTreeDataset().catch(() => null),
    getCatalogSeoFacetsWithTimeout(GROUP_PAGE_SEO_FACETS_TIMEOUT_MS),
  ]);
  const seoFacets = await resolveCatalogSeoFacetsWithFallback(
    rawSeoFacets,
    getAllProductSitemapEntries
  );
  let countsKnown = seoFacets.totalProductCount > 0;
  const group = dataset?.groups.find(
    (item) => item.slug === slug || item.legacySlug === slug
  );
  // /groups/[slug] pages render 1C's top-level "Категорія" tier — match
  // against each producer's topCategories, not topGroups (one tier lower,
  // e.g. "Гальмівні колодки" under "Гальмівна система"). topCategories slugs
  // carry a disambiguation hash suffix the plain group-page slug doesn't
  // (e.g. "detali-dvyhuna-nzpal4" vs "detali-dvyhuna"), so the exact-slug
  // checks are a fallback — the buildPlainSeoSlug(label) comparison is what
  // actually matches in practice.
  const resolveTopProducers = (resolvedSlug: string, legacySlug?: string) =>
    seoFacets.producers
      .flatMap((producer) => {
        const matchingCategory = producer.topCategories?.find(
          (pc) =>
            pc.slug === resolvedSlug ||
            (legacySlug && pc.slug === legacySlug) ||
            buildPlainSeoSlug(pc.label) === resolvedSlug
        );
        if (!matchingCategory) return [];
        return [{ label: producer.label, slug: producer.slug, _count: matchingCategory.productCount }];
      })
      .sort((a, b) => b._count - a._count)
      .slice(0, 28)
      .map(({ label, slug: producerSlug }) => ({ label, slug: producerSlug }));

  if (!group) {
    const seoGroup = seoFacets.groups.find(
      (item) => item.slug === slug || buildPlainSeoSlug(item.label) === slug
    );
    if (!seoGroup) return null;

    const redirectPath = findNestedGroupPath(dataset, slug, seoGroup.label) ?? undefined;

    return {
      redirectPath,
      label: seoGroup.label,
      slug: seoGroup.slug,
      legacySlug: undefined,
      productCount: seoGroup.productCount,
      countsKnown,
      subgroupsCount: seoGroup.subgroups.length,
      subgroups: seoGroup.subgroups.map((subgroup) => ({
        label: subgroup.label,
        slug: subgroup.slug,
        productCount: subgroup.productCount,
        children: [],
      })),
      topProducers: resolveTopProducers(seoGroup.slug),
    };
  }

  const counts = resolveGroupSeoCounts(group, buildSeoGroupLookup(seoFacets.groups));
  countsKnown = countsKnown && counts.countsKnown;
  const subgroups = group.subgroups.map((subgroup) => ({
    label: subgroup.label,
    slug: subgroup.slug,
    productCount: counts.subgroupProductCounts.get(subgroup.slug) ?? 0,
    children: (Array.isArray(subgroup.children) ? subgroup.children : []).map((child) => ({
      label: child.label,
      slug: child.slug,
      productCount: counts.childProductCounts.get(child.slug) ?? 0,
    })),
  }));
  // Same rule as the /groups directory: with real counts, list only nodes
  // that hold public products; empty ones stay reachable by URL (noindex).
  const listedSubgroups = countsKnown
    ? subgroups.flatMap((subgroup) =>
        subgroup.productCount > 0
          ? [{ ...subgroup, children: subgroup.children.filter((child) => child.productCount > 0) }]
          : []
      )
    : subgroups;

  return {
    label: group.label,
    slug: group.slug,
    legacySlug: group.legacySlug,
    productCount: counts.productCount,
    countsKnown,
    subgroupsCount: countsKnown ? listedSubgroups.length : counts.subgroupsCount,
    subgroups: listedSubgroups,
    topProducers: resolveTopProducers(group.slug, group.legacySlug),
  };
});

// Some category labels run long even after buildVisibleProductName strips
// the parenthetical alt-name (e.g. "Підвіска двигуна і коробки передач") —
// buildAdaptiveSeoTitle drops the decorative suffix rather than risk a
// Google-truncated title once the layout's " | PartsON" template is added.
const buildGroupTitle = (label: string) =>
  buildAdaptiveSeoTitle(buildVisibleGroupName(label), isAccessoriesCatalogGroup(label) ? " — каталог товарів" : " — каталог запчастин");

// The <title> targets the commercial query ("амортизація купити", "… ціна",
// "… львів"); the on-page H1 keeps the calmer buildGroupTitle wording.
const buildGroupSeoTitle = (label: string) =>
  buildFirstFittingSeoTitle(buildVisibleGroupName(label), isAccessoriesCatalogGroup(label) ? [
    " — купити, ціни у Львові", " — купити, ціни", " — каталог",
  ] : [
    " — купити запчастини, ціни у Львові",
    " — купити запчастини, ціни",
    " — запчастини, ціни",
    " — каталог запчастин",
  ]);

const SEO_DESCRIPTION_TAILS = [
  ". Ціни, наявність у Львові, підбір за артикулом і VIN, доставка по Україні.",
  ". Ціни, наявність у Львові, підбір за VIN, доставка по Україні.",
  ". Ціни й наявність у Львові, доставка по Україні.",
  ". Ціни й наявність у Львові.",
] as const;

type GroupDescriptionSubgroup = { label: string; productCount: number };

// Names the biggest subgroups so the snippet carries the part names people
// actually search for ("амортизатор підвіски", "опора амортизатора") instead
// of only the umbrella category.
const buildGroupDescription = (
  label: string,
  productCount: number,
  subgroups: GroupDescriptionSubgroup[]
) => {
  const visibleLabel = buildVisibleGroupName(label);
  if (isAccessoriesCatalogGroup(label)) {
    return "Автоаксесуари, автохімія та інструмент у PartsON. Освіжувачі, догляд, освітлення й приладдя для ремонту. Ціни, самовивіз у Львові та доставка по Україні.";
  }
  const productLabel =
    productCount > 0
      ? `${productCount.toLocaleString("uk-UA")} ${pluralizeProducts(productCount)}`
      : "актуальні товари";
  const rankedSubgroups = subgroups
    .filter((subgroup) => subgroup.productCount > 0)
    .sort((a, b) => b.productCount - a.productCount)
    .map((subgroup) => lowerFirstSeoWord(buildVisibleGroupName(subgroup.label)));
  const buildSubgroupClause = (namedCount: number) => {
    const named = rankedSubgroups.slice(0, namedCount);
    if (!named.length) return "";
    const restCount = rankedSubgroups.length - named.length;
    return ` — ${named.join(", ")}${restCount > 0 ? ` та ще ${restCount.toLocaleString("uk-UA")} ${pluralizeUk(restCount, "група", "групи", "груп")}` : ""}`;
  };

  // Richest first: up to three named subgroups with the full service tail,
  // then fewer names / shorter tails until the snippet fits uncut.
  return appendSeoContactLast(
    pickFittingSeoDescription(
      [3, 2, 1, 0].flatMap((namedCount) =>
        SEO_DESCRIPTION_TAILS.map(
          (tail) => `${visibleLabel} у PartsON: ${productLabel}${buildSubgroupClause(namedCount)}${tail}`
        )
      )
    )
  );
};

const buildGroupHeroDescription = (
  label: string,
  productCount: number,
  _subgroupsCount: number,
  hasSubgroups: boolean
) => {
  const visibleLabel = buildVisibleGroupName(label);

  if (isAccessoriesCatalogGroup(label)) {
    return "Товари для салону, догляду за авто, ремонту й гаража. Оберіть категорію, порівняйте виробників, характеристики та комплектацію.";
  }

  if (hasSubgroups) {
    return `Оберіть групу запчастин у категорії «${visibleLabel}». Далі можна переглянути товари, порівняти виробників, ціну та наявність.`;
  }

  if (productCount > 0) {
    return `Відкрийте товари розділу «${visibleLabel}», щоб порівняти характеристики та обрати потрібну запчастину.`;
  }

  return `Сторінка групи ${visibleLabel} веде у відповідний розділ каталогу PartsON і допомагає швидко знайти потрібні автозапчастини у Львові з доставкою по Україні.`;
};

const buildGroupHeroDetails = (
  label: string,
  hasSubgroups: boolean
) => {
  const visibleLabel = buildVisibleGroupName(label);

  if (isAccessoriesCatalogGroup(label)) {
    return "Для інструмента звірте робочі розміри, для електротоварів — живлення й роз’єми, а для модельних аксесуарів — застосування до авто.";
  }

  if (hasSubgroups) {
    return "Перед замовленням перевірте артикул, сторону встановлення та застосування до вашої модифікації автомобіля.";
  }

  return `Перегляньте ${visibleLabel.toLocaleLowerCase("uk-UA")} у каталозі, порівняйте ціни та виробників. Звірте артикул і характеристики перед замовленням.`;
};

const buildGroupPagePath = (slug: string) => `/groups/${encodeURIComponent(slug)}`;

const dedupeStaticParams = <T extends { slug: string; itemSlug?: string }>(
  params: T[]
) => {
  const seen = new Set<string>();
  return params.filter((entry) => {
    const key = entry.itemSlug ? `${entry.slug}/${entry.itemSlug}` : entry.slug;
    if (!entry.slug || seen.has(key)) return false;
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

export async function generateStaticParams() {
  const limit = parsePositiveInt(
    process.env.SEO_GROUP_STATIC_PARAMS_LIMIT,
    GROUP_STATIC_PARAMS_LIMIT_DEFAULT
  );
  if (limit <= 0) return [];

  const dataset = await getProductTreeDataset().catch(() => null);
  const treeParams =
    dataset?.groups.flatMap((group) =>
      buildStaticSlugCandidates(
        group.slug,
        group.legacySlug,
        buildPlainSeoSlug(group.label)
      ).map((slug) => ({ slug }))
    ) ?? [];

  try {
    const seoFacets = await getCatalogSeoFacetsWithTimeout(
      GROUP_STATIC_PARAMS_FALLBACK_TIMEOUT_MS
    );
    return dedupeStaticParams(
      [
        ...treeParams,
        ...seoFacets.groups.flatMap((group) => [
          { slug: group.slug },
          { slug: buildPlainSeoSlug(group.label) },
        ]),
      ]
    ).slice(0, limit);
  } catch {
    return dedupeStaticParams(treeParams).slice(0, limit);
  }
}

export async function generateMetadata({ params }: GroupPageProps): Promise<Metadata> {
  const { slug } = await params;
  const group = await getGroupBySlug(slug);

  if (group?.redirectPath) {
    return {
      alternates: { canonical: group.redirectPath },
      robots: { index: false, follow: true },
    };
  }

  if (!group) {
    return {
      title: "Групу не знайдено",
      robots: {
        index: false,
        follow: false,
      },
    };
  }

  const description = buildGroupDescription(
    group.label,
    group.productCount,
    group.subgroups
  );
  const canonicalPath = buildGroupPagePath(group.slug);

  return buildPageMetadata({
    title: buildGroupSeoTitle(group.label),
    description,
    canonicalPath,
    keywords: [
      group.label,
      `${group.label} автозапчастини`,
      `купити ${group.label}`,
      `каталог ${group.label}`,
      `запчастини ${group.label} львів`,
      `${group.label} доставка україна`,
      `підбір ${group.label}`,
      `ціна ${group.label}`,
      "групи автозапчастин",
    ],
    openGraphTitle: `${buildVisibleGroupName(group.label)} — каталог ${isAccessoriesCatalogGroup(group.label) ? "товарів" : "автозапчастин"} | PartsON`,
    // The segment's opengraph-image/twitter-image card (1200×630) supplies
    // og/twitter images; explicit ones here would override it.
    image: null,
    // A group may legitimately have no generated product preview; its
    // category icon still represents it. A group with no public products
    // stays navigable (noindex, follow) like an empty model page; unknown
    // counts keep it indexable (fail open).
    index: !(group.countsKnown && group.productCount === 0),
    follow: true,
  });
}

export default async function GroupDetailPage({ params }: GroupPageProps) {
  const { slug } = await params;
  const group = await getGroupBySlug(slug);
  if (!group) {
    // The group may have been renamed from the admin panel.
    const renamedPath = await resolveRenamedGroupRedirect([slug]);
    if (renamedPath) permanentRedirect(renamedPath);
    notFound();
  }
  if (group.redirectPath) {
    permanentRedirect(group.redirectPath);
  }
  if (slug !== group.slug) {
    permanentRedirect(buildGroupPagePath(group.slug));
  }

  const siteUrl = getSiteUrl();
  const pagePath = buildGroupPagePath(group.slug);
  const catalogLink = buildCatalogCategoryPath(group.label, null, {
    expandHierarchy: true,
  });

  const logoMap = group.topProducers.length > 0
    ? await getBrandLogoMap().catch(() => new Map<string, string>())
    : new Map<string, string>();
  const producersWithLogos = group.topProducers.map((producer) => ({
    ...producer,
    logoPath: resolveProducerLogo(producer.label, logoMap) ?? null,
    initials: getProducerInitials(producer.label),
  }));
  const canonicalPageUrl = `${siteUrl}${pagePath}`;
  const categoryIconPath = getCategoryIconPath(group.label);
  const productPreview = getGroupProductPreview({ categoryLabel: group.label });
  const primaryImagePath = productPreview?.url || categoryIconPath;
  const primaryImageUrl = `${siteUrl}${primaryImagePath}`;
  const primaryImageAlt =
    productPreview?.alt || `Категорія автозапчастин «${buildVisibleGroupName(group.label)}»`;
  const visibleGroupLabel = buildVisibleGroupName(group.label);
  const hasSubgroups = group.subgroups.length > 0;
  const description = buildGroupDescription(
    group.label,
    group.productCount,
    group.subgroups
  );
  const pageTitle = buildGroupTitle(group.label);
  const pageDescription = buildGroupHeroDescription(
    group.label,
    group.productCount,
    group.subgroupsCount,
    hasSubgroups
  );
  const seoCopy = getGroupSeoCopy(group.label, group.productCount, {
    producers: group.topProducers.map((producer) => producer.label),
    topGroups: [...group.subgroups]
      .sort((a, b) => b.productCount - a.productCount)
      .map((subgroup) => ({ label: buildVisibleGroupName(subgroup.label), productCount: subgroup.productCount })),
    groupsCount: group.subgroups.length,
  });

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${canonicalPageUrl}#collection-page`,
    name: pageTitle,
    url: canonicalPageUrl,
    description,
    image: {
      "@type": "ImageObject",
      url: primaryImageUrl,
      contentUrl: primaryImageUrl,
      width: productPreview?.width ?? 512,
      height: productPreview?.height ?? 512,
      caption: primaryImageAlt,
    },
    primaryImageOfPage: {
      "@type": "ImageObject",
      url: primaryImageUrl,
      contentUrl: primaryImageUrl,
      width: productPreview?.width ?? 512,
      height: productPreview?.height ?? 512,
      caption: primaryImageAlt,
    },
    inLanguage: "uk-UA",
    about: {
      "@type": "Thing",
      name: group.label,
    },
    isPartOf: {
      "@type": "WebSite",
      name: "PartsON",
      url: siteUrl,
    },
    mainEntity: {
      "@type": "ItemList",
      itemListElement: group.subgroups.slice(0, 120).map((subgroup, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: subgroup.label,
        url: `${siteUrl}${buildGroupItemPath(group.slug, subgroup.slug)}`,
      })),
    },
  };

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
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
        name: buildVisibleGroupName(group.label),
        item: canonicalPageUrl,
      },
    ],
  };

  return (
    <div className="catalog-directory-page directory-detail-page directory-detail-shell cat-hued py-5 sm:py-7" style={categoryHueStyle(group.label)}>
      <div key={group.slug} className="space-y-4 sm:space-y-5">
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
                  <span className="text-slate-700">{visibleGroupLabel}</span>
                </li>
              </ol>
            </nav>

          </div>

          <div className="relative grid max-w-4xl gap-5">
            <div className="directory-detail-identity grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
              <div className="flex h-24 w-36 items-center justify-center overflow-hidden rounded-[24px] border border-white/90 bg-white/86 p-2 shadow-[0_18px_42px_rgba(15,23,42,0.09),0_0_0_6px_rgba(20,184,166,0.06)] ring-1 ring-teal-100/80 sm:h-28 sm:w-44 sm:p-3">
                {/* The system's own illustration reads at a glance; a random
                    product photo from it did not. */}
                <Image
                  src={categoryIconPath}
                  alt={primaryImageAlt}
                  width={160}
                  height={160}
                  sizes="(min-width: 640px) 120px, 80px"
                  className="h-full w-full object-contain"
                  priority
                />
              </div>

              <div className="min-w-0">


                <h1 className="directory-heading-hero mt-3 text-[2rem] leading-[1.1] text-slate-950 sm:text-[2.45rem]">
                  <HeroTitleText title={pageTitle} />
                </h1>
                <p className="mt-3 max-w-4xl text-sm leading-6 text-slate-600 sm:text-[15px]">
                  {pageDescription}{" "}
                  У категорії —{" "}
                  <strong>
                    {group.countsKnown
                      ? <>{formatCount(group.productCount)} {pluralizeUk(group.productCount, "товар", "товари", "товарів")}</>
                      : "товари в каталозі"}
                  </strong>
                  {group.subgroupsCount > 0 ? (
                    <>
                      {" "}у{" "}
                      <strong>
                        {formatCount(group.subgroupsCount)} {pluralizeUk(group.subgroupsCount, "групі", "групах", "групах")}
                      </strong>
                    </>
                  ) : null}
                  .
                </p>
                {/* The pre-order check ("артикул, сторона, застосування") is
                    covered once, in the guide at the foot of the page. */}

                <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <CatalogPrefetchLink
                      href={catalogLink}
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

      {group.subgroups.length > 0 && (
        <section className="directory-panel directory-section-list mt-6" aria-labelledby="group-sections-title">
          <header className="directory-panel-header">
            <h2 id="group-sections-title" className="directory-heading text-2xl text-slate-900">{isAccessoriesCatalogGroup(group.label) ? "Категорії автотоварів" : "Групи запчастин"}</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">Оберіть групу, а за потреби уточніть підгрупу.</p>
          </header>
          {/* One card per group, subgroups listed inside it. Columns instead of
              a grid: a group with many subgroups grows on its own and never
              stretches the cards next to it. */}
          <DirectoryCollection labels={group.subgroups.map(subgroup => [subgroup.label, ...subgroup.children.map(child => child.label)].join(" "))} className="cat-groups" placeholder="Пошук групи або підгрупи" pageSize={12}>
            {group.subgroups.map((subgroup) => {
              const subgroupName = buildVisibleGroupName(subgroup.label);
              const subgroupPreview = getGroupProductPreview({
                categoryLabel: group.label,
                itemLabel: subgroup.label,
              });
              const childCount = subgroup.children.length;

              return (
                <article
                  key={subgroup.slug}
                  className={`cat-group${childCount > 0 ? " cat-group--parent" : ""}`}
                >
                  <CatalogPrefetchLink
                    href={buildGroupItemPath(group.slug, subgroup.slug)}
                    prefetchOnViewport
                    className="cat-group-head"
                  >
                    <span className="cat-group-thumb">
                      {subgroupPreview ? (
                        <Image
                          src={subgroupPreview.url}
                          alt=""
                          aria-hidden
                          width={48}
                          height={48}
                          sizes="48px"
                        />
                      ) : (
                        <FolderTree className="h-5 w-5" aria-hidden />
                      )}
                    </span>
                    <span className="cat-group-text">
                      <span className="cat-group-title">{subgroupName}</span>
                      <span className="cat-group-meta">
                        {group.countsKnown
                          ? <>{formatCount(subgroup.productCount)} {pluralizeProducts(subgroup.productCount)}</>
                          : "Переглянути товари"}
                        {childCount > 0 && (
                          <>
                            <span aria-hidden className="cat-group-meta-dot" />
                            {formatCount(childCount)} {pluralizeSubgroups(childCount)}
                          </>
                        )}
                      </span>
                    </span>
                    <span className="cat-group-arrow" aria-hidden>
                      <ArrowRight className="h-4 w-4" />
                    </span>
                  </CatalogPrefetchLink>
                  {childCount > 0 && (
                    <ul className="cat-group-children" aria-label={`Підгрупи: ${subgroupName}`}>
                      {subgroup.children.map((child) => (
                        <li key={child.slug}>
                          <CatalogPrefetchLink
                            href={buildGroupItemPath(group.slug, child.slug)}
                            className="cat-subgroup"
                          >
                            <span className="cat-subgroup-name">{buildVisibleGroupName(child.label)}</span>
                            {group.countsKnown && <span className="cat-subgroup-count">{formatCount(child.productCount)}</span>}
                          </CatalogPrefetchLink>
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              );
            })}
          </DirectoryCollection>
        </section>
      )}

      {producersWithLogos.length > 0 && (
        <section className="mt-6 overflow-hidden rounded-[22px] border border-slate-200/80 bg-white/96 shadow-[0_8px_28px_rgba(15,23,42,0.06)]">
          <div className="flex items-center justify-between gap-3 border-b border-slate-100/80 px-4 py-3 sm:px-5">
            <div>
              <p className="directory-kicker text-[10px] uppercase text-teal-700">
                Виробники цієї групи
              </p>
              <h2 className="directory-heading mt-0.5 text-slate-900">
                Бренди {visibleGroupLabel}
              </h2>
            </div>
            <span className={directoryCompactMetricAccentClass}>
              {producersWithLogos.length} {pluralizeManufacturers(producersWithLogos.length)}
            </span>
          </div>
          <div className="flex flex-wrap gap-2 p-4 sm:p-5">
            {producersWithLogos.map((producer) => (
              <Link
                key={producer.slug}
                href={buildManufacturerPath(producer.slug)}
                className="group/brand inline-flex items-center gap-2 rounded-[14px] border border-slate-200/75 bg-[linear-gradient(145deg,#ffffff_0%,#f6fafc_62%,#f0f9f7_100%)] px-3 py-2 shadow-[0_3px_10px_rgba(15,23,42,0.045)] transition-[border-color,box-shadow,background-color] duration-300 hover:border-teal-300/75 hover:bg-[linear-gradient(145deg,#ffffff_0%,#eaf8fb_56%,#e1f8f1_100%)] hover:shadow-[0_9px_22px_rgba(13,148,136,0.11)]"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-cyan-200/70 bg-[linear-gradient(145deg,#ffffff_0%,#e7f5fb_54%,#def7f0_100%)] shadow-[0_6px_16px_rgba(14,165,233,0.08),inset_0_1px_0_white] transition-[border-color,box-shadow] duration-300 group-hover/brand:border-teal-300 group-hover/brand:shadow-[0_9px_20px_rgba(13,148,136,0.12)]">
                  {producer.logoPath ? (
                    <Image
                      src={producer.logoPath}
                      alt=""
                      aria-hidden
                      width={32}
                      height={32}
                      sizes="32px"
                      className="h-5 w-auto max-w-[26px] object-contain"
                      style={{ imageRendering: "auto" }}
                      unoptimized={producer.logoPath.endsWith(".svg")}
                    />
                  ) : (
                    <span className="text-[9px] font-semibold leading-none text-slate-500">
                      {producer.initials}
                    </span>
                  )}
                </span>
                <span className="text-[12px] font-semibold text-slate-700 transition-colors duration-200 group-hover/brand:text-teal-700">
                  {producer.label}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <CatalogSeoTextSection
        contained={false}
        badge="Навігація по групі"
        title={seoCopy.title}
        lead={seoCopy.intro}
        topics={[
          {
            title: "Структура групи",
            text: hasSubgroups
              ? `Оберіть потрібний напрям серед ${group.subgroupsCount.toLocaleString("uk-UA")} ${pluralizeUk(group.subgroupsCount, "підгрупи", "підгруп", "підгруп")}, щоб звузити каталог.`
              : "Перейдіть безпосередньо до товарів цієї групи та уточніть параметри у каталозі.",
            icon: FolderTree,
          },
          {
            title: "Виробники й аналоги",
            text: producersWithLogos.length > 0
              ? "Порівнюйте пропозиції різних брендів у межах однієї групи товарів."
              : "Використовуйте фільтр виробника, щоб зіставити доступні варіанти й аналоги.",
            icon: Factory,
          },
          {
            title: "Точний підбір",
            text: buildGroupHeroDetails(group.label, hasSubgroups),
            icon: PackageSearch,
          },
        ]}
        paragraphs={seoCopy.paragraphs}
        links={[
          { href: catalogLink, label: `Товари ${visibleGroupLabel}` },
          { href: "/groups", label: "Усі групи" },
          isAccessoriesCatalogGroup(group.label)
            ? { href: "/manufacturers", label: "Усі виробники" }
            : { href: "/auto", label: "Підбір за авто" },
        ]}
      />

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
      />
    </div>
  );
}
