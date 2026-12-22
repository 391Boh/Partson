import "server-only";

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { cache } from "react";

import { carBrands, type CarBrand } from "app/components/carBrands";
import { buildAutoModelPath } from "app/lib/catalog-links";
import { uniqueDirectoryItems } from "app/lib/directory-items";
import { duplicateModelTargets } from "app/lib/auto-model-redirects";
import { buildAutoModelKey } from "app/lib/auto-model-keys";
import { fetchBrandModels, type AutoSeoModelEntry } from "app/lib/auto-seo";
import {
  cleanCarModelForSearch,
  stripRomanNumeralsFromModel,
  stripTrailingChassisCode,
} from "app/lib/car-model-search";
import { fetchCatalogProductsByQuery, fetchFullCatalogProducts, type CatalogProduct } from "app/lib/catalog-server";
import { matchesVehicleFitment, type VehicleSelection } from "app/lib/vehicle-fitment";
import { splitProductFitmentLine } from "app/lib/product-fitment-format";
import { getAllProductSitemapSnapshotEntries } from "app/lib/product-sitemap";
import { inferCategoryForGroupLabel } from "app/lib/category-icons";
import { buildProductImagePath } from "app/lib/product-image-path";
import { buildProductPath, buildVisibleProductName } from "app/lib/product-url";
import { isPublicCatalogProduct } from "app/lib/public-catalog-product";
import { resolveWithTimeout } from "app/lib/resolve-with-timeout";
import { buildPlainSeoSlug, buildSeoSlug } from "app/lib/seo-slug";

const normalizeValue = (value: string | null | undefined) =>
  (value || "").replace(/\s+/g, " ").trim();

export const findCarBrandBySlug = (slug: string): CarBrand | null => {
  const normalizedSlug = normalizeValue(slug).toLowerCase();
  if (!normalizedSlug) return null;

  return (
    carBrands.find((brand) => buildPlainSeoSlug(brand.name) === normalizedSlug) ?? null
  );
};

export type AutoModelListEntry = AutoSeoModelEntry;

export interface AutoModelsPageData {
  brand: string;
  models: AutoModelListEntry[];
}

// cache()-wrapped so generateMetadata (needs models.length for the SEO
// title/description) and the page body can both call this without a second
// 1C round-trip within the same request.
// oneCRequest's own "getauto" timeout is 30s (tuned for an interactive
// request that's fine waiting that long) — during `next build`'s static
// generation, a single page only has a 60s budget total, and this same call
// runs for every brand across generateMetadata and the page body. A 30s hang
// here alone could push a brand's page past the limit and fail the whole
// build. Cap it tighter for this build-time path; a timed-out brand just
// renders with an empty model list (see AutoBrandModelsPage below) instead
// of taking the build down, and picks up real data on the next revalidation.
const MODELS_FOR_BRAND_TIMEOUT_MS = 8000;

const isProductionBuildPhase =
  process.env.NEXT_PHASE === "phase-production-build" ||
  process.env.NEXT_PRIVATE_BUILD_WORKER === "1" ||
  process.env.npm_lifecycle_event === "build";

type BrandModelsLookup =
  | { status: "ok"; data: AutoModelsPageData }
  | { status: "empty" }
  | { status: "unavailable" };

// Separates "1C answered with no models" from "1C failed or timed out" — the
// plain getModelsForBrand below collapses both into null.
const loadModelsForBrand = cache(async (brand: string): Promise<BrandModelsLookup> => {
  const normalizedBrand = normalizeValue(brand);
  if (!normalizedBrand) return { status: "empty" };

  const unavailable = { status: "unavailable" } as const;
  const result = await resolveWithTimeout<BrandModelsLookup>(
    () =>
      fetchBrandModels(normalizedBrand).then(
        (models): BrandModelsLookup =>
          models && models.models.length > 0
            ? { status: "ok", data: { brand: models.brand, models: models.models } }
            : { status: "empty" },
        (): BrandModelsLookup => unavailable
      ),
    unavailable,
    MODELS_FOR_BRAND_TIMEOUT_MS
  );
  return result;
});

export const getModelsForBrand = cache(
  async (brand: string): Promise<AutoModelsPageData | null> => {
    const lookup = await loadModelsForBrand(brand);
    return lookup.status === "ok" ? lookup.data : null;
  }
);

export class AutoModelsUnavailableError extends Error {
  constructor(brand: string) {
    super(`1C getauto unavailable for brand "${brand}"`);
    this.name = "AutoModelsUnavailableError";
  }
}

// The verified-model snapshot (scripts/generate-auto-model-sitemap.ts) keys
// models as "BRAND::Exact model name" — enough to recover a model's name when
// 1C can't be asked. generateStaticParams pre-renders exactly this set.
const findModelInVerifiedSnapshot = async (brand: string, normalizedSlug: string) => {
  const keys = await getVerifiedAutoModelKeys();
  if (!keys) return null;
  const prefix = `${normalizeValue(brand)}::`;
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const model = key.slice(prefix.length);
    if (buildPlainSeoSlug(model) === normalizedSlug) return model;
  }
  return null;
};

// null only when the model is known not to exist (1C answered without it) —
// the model page turns that into a real 404. When 1C fails or times out (seen
// for ~7% of model pages under the parallel load of `next build`), the
// verified snapshot answers instead, so a real, sitemap-listed model is never
// cached as a 404. Outside the snapshot a request-time render throws (5xx,
// retried by crawlers and never stored by ISR); during `next build` a throw
// would fail the whole build, and such a model isn't pre-rendered anyway.
export const findCarModelInBrand = async (
  brand: string,
  modelSlug: string
): Promise<string | null> => {
  const normalizedSlug = normalizeValue(modelSlug).toLowerCase();
  if (!normalizedSlug) return null;

  const lookup = await loadModelsForBrand(brand);
  if (lookup.status === "unavailable") {
    const snapshotModel = await findModelInVerifiedSnapshot(brand, normalizedSlug);
    if (snapshotModel) return snapshotModel;
    if (isProductionBuildPhase) return null;
    throw new AutoModelsUnavailableError(brand);
  }
  const match = lookup.status === "empty" ? null :
    lookup.data.models.find((model) => buildPlainSeoSlug(model.name) === normalizedSlug);
  return match?.name ?? findModelInVerifiedSnapshot(brand, normalizedSlug);
};

/** Production years of a model from the make's 1C model list (null when 1C has none or is unavailable). */
export const getCarModelYears = async (
  brand: string,
  model: string
): Promise<{ yearFrom: number | null; yearTo: number | null } | null> => {
  const lookup = await loadModelsForBrand(brand).catch(() => null);
  if (!lookup || lookup.status !== "ok") return null;
  const entry = lookup.data.models.find((candidate) => candidate.name === model);
  return entry && (entry.yearFrom || entry.yearTo) ? { yearFrom: entry.yearFrom, yearTo: entry.yearTo } : null;
};

// Same restyling-word / roman-numeral / chassis-code cleanup the katalog
// car-selection flow uses (KatalogClientPage.tsx / Data.tsx) — shared so all
// three call sites always agree on what counts as "рестайлинг", a roman
// numeral, or a trailing chassis code instead of three regexes drifting.
export const cleanModelQuery = cleanCarModelForSearch;
const stripRomanNumerals = stripRomanNumeralsFromModel;

export interface AutoModelSubgroupSummary {
  label: string;
  slug: string;
  filterSubcategory: string;
  productCount: number;
}

export interface AutoModelGroupSummary {
  label: string;
  slug: string;
  // Correct params for fetchCatalogProductsByQuery's exact-match `group`/
  // `subcategory` filters — see the long comment on collectModelGroupBreakdown
  // below for why these can't just be "group: label".
  filterGroup: string;
  filterSubcategory?: string;
  // True 1C "Категорія" label when this product actually has one (used for
  // getCategoryIconPath) — kept separate from filterGroup/filterSubcategory
  // since those are chosen for filtering correctness, not display.
  categoryLabel: string;
  productCount: number;
  // Every distinct Підгруппа under this group's dominant filterGroup, mirroring
  // topGroups[].subgroups on the manufacturer page — rendered as chips below
  // the group card. Empty when the group has no genuine subgroup tier.
  subgroups: AutoModelSubgroupSummary[];
}

// Groups that share a real 1C "Категорія" (categoryLabel non-empty) bucketed
// together — mirrors topCategories in app/manufacturers/[slug]/page.tsx so
// the model page can render the same "Категорія → groups" block pattern.
// Groups with no real category (the "promoted" case in resolveGroupFilterParams)
// are never bucketed here; they stay in the flat `groups` list only.
export interface AutoModelCategorySummary {
  slug: string;
  label: string;
  productCount: number;
  groups: AutoModelGroupSummary[];
}

// A product the model's description search actually returned, linked by its
// canonical /product URL. Only public products (real price + photo — the same
// rule that makes a product page indexable) so these links never point at a
// noindex page.
export interface AutoModelProductLink {
  name: string;
  href: string;
  producer: string;
  article: string;
  // Same thumbnail URL the catalog cards request, so the model page exposes
  // the product photo to image search without minting another URL for it.
  // Optional: breakdown snapshots saved before this field existed lack it.
  imageSrc?: string;
}

export interface AutoModelGroupBreakdown {
  groups: AutoModelGroupSummary[];
  categories: AutoModelCategorySummary[];
  totalProducts: number;
  sampleProducts: AutoModelProductLink[];
  // "ok": a complete 1C scan found products. "empty": every query tier was
  // scanned completely and 1C returned nothing — a real absence.
  // "unavailable": a 1C request failed or the time budget ran out, so the
  // absence of groups says nothing about the catalog.
  status: "ok" | "empty" | "unavailable";
  // ISO time of the 1C scan when the data came from the last-good snapshot
  // (see readModelBreakdownSnapshot) instead of this render's own lookup.
  snapshotSavedAt?: string;
  // The words every sample product's name contains: the base model name
  // without generation/chassis code, plus the brand for numeric models,
  // applied on top of the fitment match.
  sampleProductsQuery: string;
  // The search string that actually produced these results — may differ from
  // the raw model name (see getModelGroupBreakdown's tiered fallback) so
  // catalog deep-links can reuse the exact query that worked.
  effectiveQuery: string;
}

const MODEL_GROUP_FALLBACK_COUNT_LIMIT = 120;
// The picker model with its production years: a fitment entry that names no
// generation must be dated within them ("FIAT 124 Spider 03.16-" is not the
// 1966 "124 I").
export const getModelVehicle = cache(async (brand: string, model: string): Promise<VehicleSelection> => {
  const years = await getCarModelYears(brand, model).catch(() => null);
  return {
    brand, model, year: null, volume: null, power: null, gearbox: null, drive: null,
    yearFrom: years?.yearFrom ?? null, yearTo: years?.yearTo ?? null,
  };
});
const MODEL_GROUP_FALLBACK_MAX_PAGES = 40;
const MODEL_GROUP_FALLBACK_MAX_ITEMS = 4800;
// Product links shown on the model page (see AutoModelProductLink). A few
// extra candidates let in-stock items win the limited slots.
const MODEL_SAMPLE_PRODUCT_LIMIT = 12;
const MODEL_SAMPLE_PRODUCT_CANDIDATES = 48;

// Counted products have passed the fitment matcher. Product links are
// stricter still: every query word must appear as a whole word in the
// product's own name, so the reason a product is listed for this model is
// visible to the shopper.
const tokenizeForNameMatch = (value: string | null | undefined) =>
  normalizeValue(value)
    .toLocaleLowerCase("uk-UA")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const productNameMentionsQuery = (name: string | null | undefined, queryTokens: string[]) => {
  if (queryTokens.length === 0) return false;
  const nameTokens = new Set(tokenizeForNameMatch(name));
  return queryTokens.every((token) => nameTokens.has(token));
};

const buildDedupeKey = (item: CatalogProduct) =>
  normalizeValue(item.code) ||
  normalizeValue(item.article) ||
  `${normalizeValue(item.name)}:${normalizeValue(item.producer)}`;

// fetchCatalogProductsByQuery's `group`/`subcategory` params are exact-match
// against 1C's real Группа/Підгруппа fields — but normalizeProduct (catalog-
// server.ts) silently PROMOTES fields when a product has no top-level
// category: category <- raw group, group <- raw subgroup, subGroup <- "".
// So item.group sometimes holds what 1C actually stores as "Підгруппа", one
// level lower than "group" filters expect — sending it back as `group` alone
// then matches nothing (verified live: 0 → 100 results once corrected).
// This reconstructs the right (group, subcategory) pair per item:
//   - subGroup present  -> real 2/3-tier item: (group, subGroup)
//   - subGroup empty but category present -> promoted: (category, group)
//   - neither           -> flat, single-level group: (group, undefined)
const resolveGroupFilterParams = (item: CatalogProduct) => {
  const groupLabel = normalizeValue(item.group);
  const rawSubGroup = normalizeValue(item.subGroup);
  const rawCategory = normalizeValue(item.category);

  if (rawSubGroup) {
    return {
      label: groupLabel,
      filterGroup: groupLabel,
      filterSubcategory: rawSubGroup,
      categoryLabel: rawCategory,
    };
  }
  if (rawCategory) {
    return {
      label: groupLabel,
      filterGroup: rawCategory,
      filterSubcategory: groupLabel,
      // Promoted case: rawCategory is really the true Група value (used above
      // as filterGroup), not a genuine Категорія — no real category to show an icon for.
      categoryLabel: "",
    };
  }
  return { label: groupLabel, filterGroup: groupLabel, filterSubcategory: undefined, categoryLabel: "" };
};

type GroupVariant = {
  filterGroup: string;
  filterSubcategory?: string;
  categoryLabel: string;
  count: number;
};

// The same display label (e.g. "Прокладки двигуна") can legitimately sit
// under two different parents in 1C's real hierarchy — resolveGroupFilterParams
// would then produce two different (filterGroup, filterSubcategory) pairs for
// what looks like one card, causing duplicate labels/slugs in the list (React
// "duplicate key" error). So we bucket by LABEL first (one card per label,
// guaranteeing unique slugs), and track each underlying (filterGroup,
// filterSubcategory) variant with its own count inside that bucket — the
// variant with the most matching products becomes the card's link target.
type CollectedModelBreakdown = Omit<
  AutoModelGroupBreakdown,
  "effectiveQuery" | "status" | "snapshotSavedAt"
> & { complete: boolean };

const collectModelGroupBreakdown = async (
  searchQuery: string,
  brand: string,
  // Products to aggregate instead of paging through 1C (the fitment fallback
  // below hands in the catalog snapshot's matches as one page).
  presetItems?: CatalogProduct[],
  // The picker's model. 1C's description search is a plain substring search:
  // "124" also finds OE numbers (1243241104) and sizes ("124 мм") of parts for
  // other cars. With the vehicle the catalog keeps only products whose fitment
  // line names this make and model — the car filter's own matcher.
  vehicleModel?: string
): Promise<CollectedModelBreakdown> => {
  let cursor = "";
  // A failed page used to be swallowed as "no more items", so a partial or
  // empty scan looked exactly like a complete one.
  let complete = true;
  let cursorField = "";
  const seen = new Set<string>();
  const labelBuckets = new Map<
    string,
    { label: string; productCount: number; variants: Map<string, GroupVariant> }
  >();
  let totalProducts = 0;
  const sampleCandidates: CatalogProduct[] = [];
  // Names say "POLO 94-" / "GALAXY 06-", not "Polo I" / "Galaxy III", so match
  // on the base model with generation numerals and chassis codes removed.
  const baseModelQuery =
    stripTrailingChassisCode(stripRomanNumerals(searchQuery) || searchQuery) ||
    stripRomanNumerals(searchQuery) ||
    searchQuery;
  // A bare number ("80", "308") also matches sizes and counts in names, so a
  // numeric model must appear next to its brand as well.
  const isNumericModel = tokenizeForNameMatch(baseModelQuery).every((token) =>
    /^\d+$/.test(token)
  );
  const sampleProductsQuery = isNumericModel
    ? `${normalizeValue(brand)} ${baseModelQuery}`
    : baseModelQuery;
  const queryTokens = tokenizeForNameMatch(sampleProductsQuery);

  for (let page = 1; page <= MODEL_GROUP_FALLBACK_MAX_PAGES; page += 1) {
    const batch = presetItems ? { items: page === 1 ? presetItems : [], hasMore: false, nextCursor: "", cursorField: "" } : await fetchCatalogProductsByQuery({
      page: cursor ? 1 : page,
      limit: MODEL_GROUP_FALLBACK_COUNT_LIMIT,
      searchQuery,
      searchFilter: "description",
      vehicle: vehicleModel ? await getModelVehicle(brand, vehicleModel) : undefined,
      sortOrder: "none",
      cursor: cursor || undefined,
      cursorField: cursorField || undefined,
      forceAllgoodsSource: true,
      timeoutMs: 2500,
      retries: 0,
      retryDelayMs: 100,
      cacheTtlMs: 1000 * 60 * 20,
    }).catch(() => {
      complete = false;
      return { items: [], hasMore: false, nextCursor: "", cursorField: "" };
    });

    if (batch.items.length === 0) break;

    for (const item of batch.items) {
      const dedupeKey = buildDedupeKey(item);
      if (!dedupeKey || seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      totalProducts += 1;
      if (
        sampleCandidates.length < MODEL_SAMPLE_PRODUCT_CANDIDATES &&
        isPublicCatalogProduct(item) &&
        productNameMentionsQuery(item.name, queryTokens)
      ) {
        sampleCandidates.push(item);
      }

      const resolved = resolveGroupFilterParams(item);
      // A product can match the description search while having no group
      // classification at all in 1C (blank "Група" field) — resolveGroupFilterParams
      // then returns an empty label/filterGroup. Previously these were
      // dropped from the breakdown entirely while still counting toward
      // totalProducts above, so the groups shown never summed to the total
      // the hero stat displayed. Bucket them under "Інше" instead (matching
      // the same catch-all category getCategoryIconPath already falls back
      // to) so every counted product is represented by some card — link
      // target is the plain car search with no group/subcategory filter,
      // since there's no valid classification to filter by.
      const { label, filterGroup, filterSubcategory, categoryLabel } =
        resolved.label && resolved.filterGroup
          ? resolved
          : { label: "Інше", filterGroup: "", filterSubcategory: undefined, categoryLabel: "" };

      const labelKey = label.toLocaleLowerCase("uk-UA");
      let bucket = labelBuckets.get(labelKey);
      if (!bucket) {
        bucket = { label, productCount: 0, variants: new Map() };
        labelBuckets.set(labelKey, bucket);
      }
      bucket.productCount += 1;

      const variantKey = `${filterGroup}::${filterSubcategory ?? ""}`;
      const variant = bucket.variants.get(variantKey);
      if (variant) {
        variant.count += 1;
      } else {
        bucket.variants.set(variantKey, { filterGroup, filterSubcategory, categoryLabel, count: 1 });
      }
    }

    if (!batch.hasMore || !batch.nextCursor) break;
    if (seen.size >= MODEL_GROUP_FALLBACK_MAX_ITEMS) break;
    cursor = batch.nextCursor;
    cursorField = batch.cursorField || "";
  }

  const usedSlugs = new Set<string>();

  const groups = Array.from(labelBuckets.values())
    .map((bucket) => {
      // Prefer a variant that carries a real categoryLabel over a larger-count
      // "promoted" 2-tier variant (categoryLabel === "") for the same label —
      // otherwise a group that genuinely has a category for SOME of its
      // products gets bucketed into "Інше" whenever the 2-tier variant just
      // happens to have more matching items for this particular model, which
      // reads as the same group randomly landing in a different place from
      // one model page to the next.
      const dominantVariant = Array.from(bucket.variants.values()).sort((a, b) => {
        const aHasCategory = a.categoryLabel ? 1 : 0;
        const bHasCategory = b.categoryLabel ? 1 : 0;
        if (aHasCategory !== bHasCategory) return bHasCategory - aHasCategory;
        return b.count - a.count;
      })[0];

      const baseSlug = buildSeoSlug(bucket.label) || "group";
      let slug = baseSlug;
      let suffix = 2;
      while (usedSlugs.has(slug)) {
        slug = `${baseSlug}-${suffix}`;
        suffix += 1;
      }
      usedSlugs.add(slug);

      // Subgroup chips: every variant that shares the dominant filterGroup
      // (variants under a different filterGroup are the "same label, two
      // different parents" edge case from the comment above — they link
      // elsewhere and would mislead as a subgroup of this card) and whose
      // filterSubcategory is a genuine deeper tier, not just a restatement
      // of the group's own label (the "promoted" 2-tier case sets
      // filterSubcategory === label, see resolveGroupFilterParams above).
      const usedSubSlugs = new Set<string>();
      const subgroups = Array.from(bucket.variants.values())
        .filter(
          (variant) =>
            variant.filterGroup === dominantVariant.filterGroup &&
            variant.filterSubcategory &&
            variant.filterSubcategory.toLocaleLowerCase("uk-UA") !==
              bucket.label.toLocaleLowerCase("uk-UA")
        )
        .map((variant) => {
          const subLabel = variant.filterSubcategory as string;
          const subBaseSlug = buildSeoSlug(subLabel) || "subgroup";
          let subSlug = subBaseSlug;
          let subSuffix = 2;
          while (usedSubSlugs.has(subSlug)) {
            subSlug = `${subBaseSlug}-${subSuffix}`;
            subSuffix += 1;
          }
          usedSubSlugs.add(subSlug);

          return {
            slug: subSlug,
            label: subLabel,
            filterSubcategory: subLabel,
            productCount: variant.count,
          };
        })
        .sort((a, b) => b.productCount - a.productCount || a.label.localeCompare(b.label, "uk"));

      // 1C has no real Категорія for this group (2-tier item — see
      // resolveGroupFilterParams' "promoted" case) — guess one from the
      // group's own name (e.g. "Гальмівні колодки" -> "Гальмівна система")
      // instead of dumping it in "Інше" just because 1C never tagged it.
      const categoryLabel =
        dominantVariant.categoryLabel || inferCategoryForGroupLabel(bucket.label);

      return {
        slug,
        label: bucket.label,
        filterGroup: dominantVariant.filterGroup,
        filterSubcategory: dominantVariant.filterSubcategory,
        categoryLabel,
        productCount: bucket.productCount,
        subgroups,
      };
    })
    .sort((a, b) => b.productCount - a.productCount || a.label.localeCompare(b.label, "uk"));

  // Bucket groups that share a real categoryLabel — same idea as
  // collectProducerFallbackStats' topCategories, but built from the already-
  // deduped `groups` list instead of a second pass over raw items (cheaper,
  // and keeps the per-group productCount/slug logic in one place above).
  const categoryBuckets = new Map<
    string,
    { label: string; productCount: number; groups: AutoModelGroupSummary[] }
  >();
  for (const group of groups) {
    if (!group.categoryLabel) continue;

    const catSlug = buildSeoSlug(group.categoryLabel);
    if (!catSlug) continue;

    let bucket = categoryBuckets.get(catSlug);
    if (!bucket) {
      bucket = { label: group.categoryLabel, productCount: 0, groups: [] };
      categoryBuckets.set(catSlug, bucket);
    }
    bucket.productCount += group.productCount;
    bucket.groups.push(group);
  }

  const categories = Array.from(categoryBuckets.entries())
    .map(([slug, bucket]) => ({
      slug,
      label: bucket.label,
      productCount: bucket.productCount,
      groups: bucket.groups,
    }))
    .sort((a, b) => b.productCount - a.productCount || a.label.localeCompare(b.label, "uk"));

  // In-stock first; otherwise keep 1C's order (stable sort).
  const sampleProducts = sampleCandidates
    .slice()
    .sort((a, b) => Number((b.quantity ?? 0) > 0) - Number((a.quantity ?? 0) > 0))
    .slice(0, MODEL_SAMPLE_PRODUCT_LIMIT)
    .map((item) => ({
      name: buildVisibleProductName(item.name || ""),
      href: buildProductPath({
        code: item.code,
        article: item.article,
        name: item.name,
        producer: item.producer,
        group: item.group,
        subGroup: item.subGroup,
        category: item.category,
      }),
      producer: (item.producer || "").trim(),
      article: (item.article || "").trim(),
      imageSrc: buildProductImagePath(item.code, item.article, { catalog: true }),
    }))
    .filter((item) => item.name);

  return { groups, categories, totalProducts, sampleProducts, sampleProductsQuery, complete };
};

// Mirrors collectProducerFallbackStats (app/manufacturers/[slug]/page.tsx) but
// keyed by a free-text description search on the car model instead of an
// exact producer match. Three-tier widening search, same idea as the katalog
// car-selection flow: try the model as-is, then with the roman generation
// numeral stripped ("Golf IV" -> "Golf"), then also with a trailing chassis
// code stripped ("100 IV C4" -> "100 C4" -> "100") — each tier only runs if
// the previous one found literally nothing.
// Each collectModelGroupBreakdown() call can page through up to
// MODEL_GROUP_FALLBACK_MAX_PAGES (40) requests at up to 2.5s apiece, and the
// cascade below can call it up to three times (primary, numeral-stripped,
// chassis-code-stripped tiers) when 1C keeps returning results but never
// finishes early — worst case, no single call ever times out but the total
// still runs past Next's 60s static-generation limit and fails the whole
// build. There was no overall cap on the cascade, only on each individual
// page fetch. Bound the whole thing so a slow/broad model degrades to an
// empty breakdown instead of taking the build down with it.
const MODEL_GROUP_BREAKDOWN_TIMEOUT_MS = 8000;

type BreakdownData = Omit<AutoModelGroupBreakdown, "status" | "snapshotSavedAt">;

// Last successful breakdown per model, so a 1C timeout (routine under the
// parallel load of `next build`: measured ~28% of model pages, while the same
// lookups take 0.2-1s on their own) shows the real catalog data from the last
// complete scan instead of an empty "no products" page cached for 6h. One file
// per model, written atomically — build workers write concurrently.
const MODEL_BREAKDOWN_SNAPSHOT_DIR =
  process.env.AUTO_MODEL_BREAKDOWN_SNAPSHOT_DIR ||
  join(/* turbopackIgnore: true */ process.cwd(), ".cache", "auto-model-breakdowns");
const MODEL_BREAKDOWN_SNAPSHOT_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 14;
// 2: counts come from the fitment matcher. Version-less scans counted every
// description that merely contained the model's text ("124" in an OE number).
const MODEL_BREAKDOWN_SNAPSHOT_VERSION = 2;

const modelBreakdownSnapshotPath = (brand: string, model: string) =>
  join(
    /* turbopackIgnore: true */ MODEL_BREAKDOWN_SNAPSHOT_DIR,
    `${createHash("sha1").update(buildAutoModelKey(normalizeValue(brand), normalizeValue(model))).digest("hex")}.json`
  );

// A complete 1C scan that found no products leaves no breakdown snapshot (an
// empty one must never be served over a later good scan), so the auto sitemap
// could not tell such a model from one never scanned and kept submitting a
// page that answers noindex. This marker records just that answer; a later
// scan with products deletes it.
const modelEmptyMarkerPath = (brand: string, model: string) =>
  modelBreakdownSnapshotPath(brand, model).replace(/\.json$/, ".empty");

const writeModelEmptyMarker = async (brand: string, model: string) => {
  try {
    await mkdir(/* turbopackIgnore: true */ MODEL_BREAKDOWN_SNAPSHOT_DIR, { recursive: true });
    await writeFile(/* turbopackIgnore: true */ modelEmptyMarkerPath(brand, model), new Date().toISOString());
  } catch {
    // Only the sitemap's thin-page filter misses it.
  }
};

const hasRecentModelEmptyMarker = async (brand: string, model: string) => {
  try {
    const info = await stat(/* turbopackIgnore: true */ modelEmptyMarkerPath(brand, model));
    return Date.now() - info.mtimeMs <= MODEL_BREAKDOWN_SNAPSHOT_MAX_AGE_MS;
  } catch {
    return false;
  }
};

export const readModelBreakdownSnapshot = async (
  brand: string,
  model: string,
  maxAgeMs = MODEL_BREAKDOWN_SNAPSHOT_MAX_AGE_MS
): Promise<{ data: BreakdownData; savedAt: string } | null> => {
  try {
    const text = await readFile(/* turbopackIgnore: true */ modelBreakdownSnapshotPath(brand, model), "utf8");
    const parsed = JSON.parse(text) as { version?: number; savedAt?: string; data?: BreakdownData };
    if (parsed.version !== MODEL_BREAKDOWN_SNAPSHOT_VERSION) return null;
    const savedAtMs = parsed.savedAt ? Date.parse(parsed.savedAt) : NaN;
    if (!parsed.data || !Number.isFinite(savedAtMs) || Date.now() - savedAtMs > maxAgeMs) return null;
    if (!Array.isArray(parsed.data.groups) || parsed.data.groups.length === 0) return null;
    return { data: parsed.data, savedAt: parsed.savedAt as string };
  } catch {
    return null;
  }
};

export type RankedAutoModel = AutoModelListEntry & { productCount: number | null };

// One scan per generation is already saved by warm:auto-model-breakdowns.
// Read only local results, in bounded batches, never fan out to 1C on a make page.
export const rankBrandModels = async (brand: string, models: AutoModelListEntry[]) => {
  const unique = uniqueDirectoryItems(models, model => buildAutoModelPath(brand, model.name));
  const ranked: RankedAutoModel[] = [];
  for (let i = 0; i < unique.length; i += 16) {
    const batch = await Promise.all(unique.slice(i, i + 16).map(async model => {
      if (await hasRecentModelEmptyMarker(brand, model.name)) return { ...model, productCount: 0 };
      const report = await readModelBreakdownSnapshot(brand, model.name);
      const total = report?.data.totalProducts;
      const productCount = typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : null;
      return { ...model, productCount };
    }));
    ranked.push(...batch);
  }
  const collator = new Intl.Collator("uk", { numeric: true, sensitivity: "base" });
  return ranked.sort((a, b) =>
    (b.productCount ?? -1) - (a.productCount ?? -1) || collator.compare(a.name, b.name)
  );
};

export const getRankedBrandModels = cache(async (brand: string) => {
  const [data, keys] = await Promise.all([getModelsForBrand(brand), getIndexableAutoModelKeys()]);
  const models = data?.models.filter(({ name }) => canonicalAutoModel(brand, name, keys) === name);
  return rankBrandModels(brand, models ?? []);
});

// The make's model families that fit the most products ("Lanos", "Aveo",
// "Sprinter" — the first word of "Lanos (KLAT)"), counted from the fitment
// lines of product descriptions where the make is explicit: what the brand
// page's description lists, instead of a sentence that only swaps the make
// name. Purely numeric or one/two-letter families ("124", "C", "GT") read
// as codes, so they are skipped unless they mix letters and digits ("X5").
// Read from the product snapshot written at build (generate-seo-counts), so
// the prerendered page already has them; [] when that file has none.
const isCountableModelFamily = (family: string) =>
  /^[A-Za-z]{3,}$/.test(family) || /^(?:[A-Za-z]+\d+|\d+[A-Za-z]+)[A-Za-z\d]*$/.test(family);
const readableFamily = (family: string) =>
  /^[A-Z]{4,}$/.test(family) ? family[0] + family.slice(1).toLowerCase() : family;
const FITMENT_MAKE_ALIASES: Record<string, string> = {
  VW: "VOLKSWAGEN", MB: "MERCEDES-BENZ", MERCEDES: "MERCEDES-BENZ", "MERCEDES BENZ": "MERCEDES-BENZ",
};
export const fitmentMake = (brand: string) => {
  const key = brand.trim().toUpperCase();
  return FITMENT_MAKE_ALIASES[key] ?? key;
};
// make → family → products, from the fitment lines saved at build time.
const fitmentFamiliesByMake = cache(async (): Promise<Map<string, Map<string, number>>> => {
  const byMake = new Map<string, Map<string, number>>();
  const entries = await getAllProductSitemapSnapshotEntries().catch(() => []);
  for (const entry of entries) {
    const fitment = entry.fitment ? splitProductFitmentLine(entry.fitment) : null;
    if (!fitment) continue;
    const seen = new Set<string>();
    for (const group of fitment.groups) {
      const make = fitmentMake(group.brand);
      for (const model of group.models) {
        const family = model.trim().split(/\s+/)[0]?.toUpperCase() || "";
        const key = `${make}::${family}`;
        if (!family || seen.has(key)) continue;
        seen.add(key);
        const families = byMake.get(make) ?? new Map<string, number>();
        families.set(family, (families.get(family) ?? 0) + 1);
        byMake.set(make, families);
      }
    }
  }
  return byMake;
});
export const getPopularModelFamilies = cache(
  async (brand: string, models: readonly AutoModelListEntry[], limit = 4): Promise<string[]> => {
    if (!models.length) return [];
    const counts = (await fitmentFamiliesByMake()).get(fitmentMake(brand));
    if (!counts || counts.size === 0) return [];
    // Keep only families actually listed for this make. Free-text fitment
    // lines sometimes mix other makes into the same group.
    const spelling = new Map<string, string>();
    for (const model of models) {
      const family = model.name.trim().split(/\s+/)[0] || "";
      const key = family.toUpperCase();
      if (family && (!spelling.has(key) || family !== key)) spelling.set(key, family);
    }
    return Array.from(counts)
      .filter(([family]) => spelling.has(family) && isCountableModelFamily(family))
      .sort((left, right) => right[1] - left[1])
      .slice(0, limit)
      .map(([family]) => readableFamily(spelling.get(family) ?? family));
  }
);

const writeModelBreakdownSnapshot = async (brand: string, model: string, data: BreakdownData) => {
  try {
    await mkdir(/* turbopackIgnore: true */ MODEL_BREAKDOWN_SNAPSHOT_DIR, { recursive: true });
    const target = modelBreakdownSnapshotPath(brand, model);
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, JSON.stringify({ version: MODEL_BREAKDOWN_SNAPSHOT_VERSION, savedAt: new Date().toISOString(), brand, model, data }));
    await rename(temp, target);
    await unlink(/* turbopackIgnore: true */ modelEmptyMarkerPath(brand, model)).catch(() => undefined);
  } catch {
    // A read-only or full disk only costs the fallback, never the page.
  }
};

// The fitment matcher reads generations and chassis codes itself, so the
// picker's model needs one scan — no widened text tiers ("Focus II" →
// "Focus"), which only let more name-only hits in.
const collectModelBreakdown = async (
  brand: string,
  cleanedModel: string,
  model: string
): Promise<{ data: BreakdownData; complete: boolean }> => {
  // The in-memory catalog answers in milliseconds and completely; a 1C
  // description search for a numeric model ("3", "124") pages through most of
  // the catalog only to have the matcher drop nearly every hit.
  const fromCatalog = await collectFitmentBreakdown(brand, model, cleanedModel, CATALOG_FIRST_TIMEOUT_MS);
  if (fromCatalog) return { data: fromCatalog, complete: true };
  const { complete, ...rest } = await collectModelGroupBreakdown(cleanedModel, brand, undefined, model);
  return { data: { ...rest, effectiveQuery: cleanedModel }, complete };
};

// A scan younger than this answers the page straight away; one older than
// MODEL_BREAKDOWN_REFRESH_AFTER_MS is refreshed from 1C in the background.
// The live scan pages through 1C for up to 8s, which every first visit to a
// model (and every client navigation into one) used to wait for although the
// nightly sync and earlier visits had already saved the same breakdown.
const MODEL_BREAKDOWN_SERVE_SNAPSHOT_MS = 1000 * 60 * 60 * 24;
const MODEL_BREAKDOWN_REFRESH_AFTER_MS = 1000 * 60 * 60;
const breakdownRefreshes = new Map<string, Promise<void>>();

const refreshModelBreakdownInBackground = (brand: string, model: string, cleanedModel: string) => {
  const key = buildAutoModelKey(brand, model);
  if (breakdownRefreshes.has(key)) return;
  const refresh = resolveWithTimeout(
    () => collectModelBreakdown(brand, cleanedModel, model),
    null,
    MODEL_GROUP_BREAKDOWN_TIMEOUT_MS
  )
    .then(async (lookup) => {
      if (lookup?.complete && lookup.data.totalProducts > 0) {
        await writeModelBreakdownSnapshot(brand, model, lookup.data);
      }
    })
    .catch(() => undefined)
    .finally(() => breakdownRefreshes.delete(key));
  breakdownRefreshes.set(key, refresh);
};

const FITMENT_BREAKDOWN_TIMEOUT_MS = 15_000;
// A warm catalog answers at once; a cold one (right after a restart) is not
// waited for on the first try — the 1C scan runs instead.
const CATALOG_FIRST_TIMEOUT_MS = 4_000;
const fitmentMatchesFromCatalog = async (brand: string, model: string, timeoutMs: number) => {
  const products = await resolveWithTimeout(
    () => fetchFullCatalogProducts().catch(() => null),
    null,
    timeoutMs
  );
  if (!products?.length) return null;
  const vehicle = await getModelVehicle(brand, model);
  return products.filter((product) => matchesVehicleFitment(product.description, vehicle));
};
const collectFitmentBreakdown = async (
  brand: string,
  model: string,
  cleanedModel: string,
  timeoutMs = FITMENT_BREAKDOWN_TIMEOUT_MS
): Promise<BreakdownData | null> => {
  const matches = await fitmentMatchesFromCatalog(brand, model, timeoutMs);
  if (!matches) return null;
  // The catalog is loaded and no fitment line names this model: a real "no
  // products" answer (an empty, noindex page), not an outage.
  if (matches.length === 0) {
    return { groups: [], categories: [], totalProducts: 0, sampleProducts: [], sampleProductsQuery: "", effectiveQuery: cleanedModel };
  }
  const collected = await collectModelGroupBreakdown(cleanedModel, brand, matches);
  return {
    groups: collected.groups,
    categories: collected.categories,
    totalProducts: collected.totalProducts,
    sampleProducts: collected.sampleProducts,
    sampleProductsQuery: collected.sampleProductsQuery,
    effectiveQuery: cleanedModel,
  };
};

// A model page listing only a handful of products is thin: noindex and left
// out of the sitemap (/auto/<make>/<model> pages with fewer products than
// this). 11.12.2026: raised from 3 to 10 — GSC showed product pages
// "Discovered/unknown" while ~1000 model pages with 3–9 products took crawls.
export const MIN_INDEXABLE_MODEL_PRODUCTS = 10;

// A complete empty scan supersedes an older positive breakdown until another
// successful scan clears its marker. No evidence preserves the prior decision.
export const isThinModelBySnapshot = async (brand: string, model: string): Promise<boolean | null> => {
  if (await hasRecentModelEmptyMarker(brand, model)) return true;
  try {
    const text = await readFile(/* turbopackIgnore: true */ modelBreakdownSnapshotPath(brand, model), "utf8");
    const parsed = JSON.parse(text) as { version?: number; data?: { totalProducts?: number } };
    const total = parsed.version === MODEL_BREAKDOWN_SNAPSHOT_VERSION ? parsed.data?.totalProducts : undefined;
    return typeof total === "number" ? total < MIN_INDEXABLE_MODEL_PRODUCTS : null;
  } catch {
    return null;
  }
};

export const getModelGroupBreakdown = cache(
  async (brand: string, model: string): Promise<AutoModelGroupBreakdown> => {
    const cleanedModel = cleanModelQuery(model);
    const emptyData: BreakdownData = {
      groups: [],
      categories: [],
      totalProducts: 0,
      sampleProducts: [],
      sampleProductsQuery: "",
      effectiveQuery: cleanedModel,
    };
    if (!cleanedModel) return { ...emptyData, status: "empty" };

    const recent = await readModelBreakdownSnapshot(brand, model, MODEL_BREAKDOWN_SERVE_SNAPSHOT_MS);
    if (recent) {
      if (Date.now() - Date.parse(recent.savedAt) > MODEL_BREAKDOWN_REFRESH_AFTER_MS) {
        refreshModelBreakdownInBackground(brand, model, cleanedModel);
      }
      return { ...recent.data, status: "ok", snapshotSavedAt: recent.savedAt };
    }

    const lookup = await resolveWithTimeout(
      () => collectModelBreakdown(brand, cleanedModel, model),
      null,
      MODEL_GROUP_BREAKDOWN_TIMEOUT_MS
    );

    if (lookup?.complete && lookup.data.totalProducts > 0) {
      await writeModelBreakdownSnapshot(brand, model, lookup.data);
      return { ...lookup.data, status: "ok" };
    }
    if (lookup?.complete) {
      await writeModelEmptyMarker(brand, model);
      return { ...lookup.data, status: "empty" };
    }

    // Timed out, or some 1C page failed: prefer the last complete scan.
    const snapshot = await readModelBreakdownSnapshot(brand, model);
    if (snapshot) return { ...snapshot.data, status: "ok", snapshotSavedAt: snapshot.savedAt };
    // A partial scan with products is still real data, just possibly short.
    if (lookup && lookup.data.totalProducts > 0) return { ...lookup.data, status: "ok" };
    // 1C too slow and no saved scan (a model new to the sitemap): build the
    // breakdown from the in-memory catalog by the fitment lines — the same
    // matcher the car filter uses — instead of answering crawlers with a 5xx.
    const fromFitment = await collectFitmentBreakdown(brand, model, cleanedModel);
    if (fromFitment) return { ...fromFitment, status: fromFitment.totalProducts > 0 ? "ok" : "empty" };
    return { ...emptyData, status: "unavailable" };
  }
);

export class AutoModelBreakdownUnavailableError extends Error {
  constructor(brand: string, model: string) {
    super(`1C product breakdown unavailable for "${brand} ${model}"`);
    this.name = "AutoModelBreakdownUnavailableError";
  }
}

// A request-time render must not replace a good cached page with an empty one
// because 1C was slow: throwing makes ISR keep serving the previous version and
// retry on the next request (an uncached first render answers 5xx, which
// crawlers retry — never a 404). `next build` can't throw (it would fail the
// whole build), so there the page renders an honest "couldn't load" state.
export const assertModelBreakdownAvailable = (
  breakdown: AutoModelGroupBreakdown,
  brand: string,
  model: string
) => {
  if (breakdown.status === "unavailable" && !isProductionBuildPhase) {
    throw new AutoModelBreakdownUnavailableError(brand, model);
  }
};

// Cheap sibling of getModelGroupBreakdown for build-time sitemap filtering —
// same tiered query widening, but a single limit:1 lookup per tier instead of
// paging through up to 4800 items, since all we need is "does at least one
// product exist", not the full group breakdown. Used by
// scripts/generate-auto-model-sitemap.ts, never called on a real page render.
// A genuinely-empty model resolves fast (1C responds normally, just with
// zero items — no retry triggered), so it doesn't pay for the timeout/retry
// budget below. Only a model that actually errors or times out does, and
// that used to be silently treated as "no products" with a 1500ms timeout
// and zero retries: a single slow 1C response was enough to drop a
// real, product-having model out of the sitemap and out of
// generateStaticParams. That's what caused verified-model counts to swing
// wildly between runs (documented once at ~1100, then measured as low as
// ~170) purely based on 1C latency at run time, not real catalog content.
const HAS_ANY_PRODUCT_TIMEOUT_MS = 4000;

const queryHasAnyProduct = async (searchQuery: string, vehicle?: VehicleSelection): Promise<boolean> => {
  const result = await fetchCatalogProductsByQuery({
    page: 1,
    limit: 1,
    searchQuery,
    searchFilter: "description",
    vehicle,
    sortOrder: "none",
    forceAllgoodsSource: true,
    timeoutMs: HAS_ANY_PRODUCT_TIMEOUT_MS,
    retries: 1,
    retryDelayMs: 300,
    cacheTtlMs: 1000 * 60 * 60 * 12,
  });

  return result.items.length > 0;
};

export const hasAnyModelProducts = async (brand: string, model: string): Promise<boolean> => {
  const cleanedModel = cleanModelQuery(model);
  if (!cleanedModel) return false;
  // A text hit is not fitment ("124" inside an OE number): the matcher decides.
  const matches = await fitmentMatchesFromCatalog(brand, model, FITMENT_BREAKDOWN_TIMEOUT_MS);
  if (matches) return matches.length > 0;
  return queryHasAnyProduct(cleanedModel, await getModelVehicle(brand, model));
};

// turbopackIgnore: process.cwd() isn't a literal, so Turbopack's file tracer
// can't resolve this statically and conservatively traces the entire project
// into every route that imports this module (build warning: "Encountered
// unexpected file in NFT list"). The ignore comment tells it this dynamic
// join is safe — it only ever reads a small local cache file, not something
// that should pull in unrelated project files.
const AUTO_MODEL_SITEMAP_SNAPSHOT_PATH =
  process.env.AUTO_MODEL_SITEMAP_SNAPSHOT_PATH ||
  join(/* turbopackIgnore: true */ process.cwd(), ".cache", "auto-model-sitemap.json");

export { buildAutoModelKey };

// Verification drives navigation. A complete scan with >=10 products is
// required for search. Freeze those decisions at sync time: ISR can write
// newer breakdowns without changing either robots or the sitemap mid-release.
export async function collectIndexableModelKeys(verified: string[], previous: string[] = []) {
  const lastGood = new Set(previous);
  const keys: string[] = [];
  for (let i = 0; i < verified.length; i += 16) {
    const batch = verified.slice(i, i + 16);
    const keep = await Promise.all(batch.map(async (key) => {
      const [brand, model] = key.split("::");
      if (!brand || !model || !carBrands.some(item => item.name === brand)) return false;
      const thin = await isThinModelBySnapshot(brand, model);
      return thin === null ? lastGood.has(key) : !thin;
    }));
    keys.push(...batch.filter((_, j) => keep[j]));
  }
  return keys;
}

const canonicalAutoModel = (brand: string, model: string, indexable?: ReadonlySet<string> | null) => {
  const target = duplicateModelTargets.get(buildAutoModelKey(brand, model));
  return target && indexable?.has(buildAutoModelKey(brand, target)) ? target : model;
};

// Match the original URL even after 1C drops the malformed row.
export function autoModelRedirect(brand: string, slug: string, keys: ReadonlySet<string> | null) {
  for (const [key, target] of duplicateModelTargets) {
    const [make, alias] = key.split("::");
    if (make === brand && buildPlainSeoSlug(alias) === slug && keys?.has(buildAutoModelKey(make, target))) {
      return buildAutoModelPath(make, target);
    }
  }
  return null;
}

type AutoSearchSnapshot = { verified: Set<string>; indexable: Set<string> };
let lastSnapshot: AutoSearchSnapshot | null = null;
let lastSource = "";
const readAutoSearchSnapshot = cache(async () => {
  const text = await readFile(/* turbopackIgnore: true */ AUTO_MODEL_SITEMAP_SNAPSHOT_PATH, "utf8").catch(() => "");
  if (!text || text === lastSource) return lastSnapshot;
  try {
    const data = JSON.parse(text);
    if (!Array.isArray(data.verifiedKeys) || !data.verifiedKeys.length) return lastSnapshot;
    const verified = new Set<string>(data.verifiedKeys.filter((key: unknown) => typeof key === "string"));
    if (data.verifiedCount != null && data.verifiedCount !== verified.size) return lastSnapshot;
    // One-time compatibility for snapshots created before indexableKeys.
    const selected: string[] = Array.isArray(data.indexableKeys)
      ? data.indexableKeys : await collectIndexableModelKeys([...verified]);
    const indexable = new Set(selected.filter(key => verified.has(key)));
    for (const key of duplicateModelTargets.keys()) {
      const [brand, model] = key.split("::");
      if (canonicalAutoModel(brand, model, indexable) !== model) {
        indexable.delete(key);
        verified.delete(key);
      }
    }
    lastSource = text;
    lastSnapshot = { verified, indexable };
  } catch {
    // Never replace a good selection with a partial write.
  }
  return lastSnapshot;
});

export const getVerifiedAutoModelKeys = async () => (await readAutoSearchSnapshot())?.verified ?? null;
export const getIndexableAutoModelKeys = async () => (await readAutoSearchSnapshot())?.indexable ?? null;
