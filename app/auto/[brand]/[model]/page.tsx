import { logoSeoImage, modelSeoImage, primaryPageImage } from "app/lib/directory-seo-image";
import { getCarModelMarketAlias } from "app/lib/car-model-aliases";
import DirectoryCollection from "app/components/DirectoryCollection";
import { formatCarModelName } from "app/lib/catalog-label-format";
import CatalogSectionNav from "app/components/CatalogSectionNav";
import DirectoryHeroBackdrop from "app/components/DirectoryHeroBackdrop";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { ChevronDown, ChevronRight, Layers3, PackageSearch, ShieldCheck } from "lucide-react";

import CatalogSeoTextSection from "app/components/CatalogSeoTextSection";
import ModelGroupCard from "app/components/ModelGroupCard";
import OpenChatButton from "app/components/OpenChatButton";
import SmartLink from "app/components/SmartLink";
import AutoModelImage from "app/components/AutoModelImage";
import { getAutoModelPhoto, type AutoModelPhoto } from "app/lib/auto-model-images/read";
import {
  catalogPageBackgroundClass,
  directoryDescriptionClass,
  directoryHeaderClass,
  directoryListCardClass,
  directoryPanelClass,
  directoryPrimaryButtonClass,
  directorySecondaryButtonClass,
  directoryTitleClass,
} from "app/components/catalog-directory-styles";
import { getCategoryIconPath } from "app/lib/category-icons";
import { darkLogoFor } from "app/lib/dark-logo";
import { categoryHueStyle } from "app/lib/category-hue";
import {
  findCarBrandBySlug,
  buildAutoModelKey,
  findCarModelInBrand,
  assertModelBreakdownAvailable,
  autoModelRedirect,
  getIndexableAutoModelKeys,
  getModelGroupBreakdown,
  getVerifiedAutoModelKeys,
  getCarModelYears,
  cleanModelQuery,
  type AutoModelGroupSummary,
  type AutoModelProductLink,
} from "app/lib/auto-directory-data";
import { getModelFitmentProducts } from "app/lib/auto-model-fitment-products";
import { encodeVehicleSelection } from "app/lib/vehicle-fitment";
import {
  buildAutoBrandPath,
  buildAutoModelPath,
  buildCatalogCarSearchPath,
} from "app/lib/catalog-links";
import { formatCarBrandWithCyrillic, getCarBrandCyrillicName } from "app/lib/car-brand-cyrillic";
import { appendSeoContact, buildPageMetadata } from "app/lib/seo-metadata";
import { buildPlainSeoSlug } from "app/lib/seo-slug";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { getSiteUrl } from "app/lib/site-url";
import { pluralizeUk as pluralize } from "app/lib/pluralize-uk";

// The model's own photo when there is one; otherwise the make's logo card,
// never the /opengraph-image card, which robots.txt closes to search bots.
const modelPageImage = (brand: string, model: string, photo: Parameters<typeof modelSeoImage>[2]) => {
  if (photo) return modelSeoImage(brand, model, photo);
  const logo = findCarBrandBySlug(buildPlainSeoSlug(brand))?.logo;
  return logoSeoImage(logo, `${brand} ${displayModel(model)} — логотип ${brand}`);
};

export const revalidate = 21600;
export const dynamicParams = true;

// Default covers the full verified set (currently ~1113, see .env.example)
// plus headroom, so every model page the sitemap advertises actually gets
// pre-rendered at build by default — no env var required. Override via
// SEO_AUTO_MODEL_STATIC_PARAMS_LIMIT if build time or 1C load ever needs
// this dialed back.
const AUTO_MODEL_STATIC_PARAMS_LIMIT_DEFAULT = 1500;

const parsePositiveInt = (value: string | undefined, fallbackValue: number) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallbackValue;
  return Math.floor(numeric);
};

// Only pre-renders models already verified (via scripts/generate-auto-model-sitemap.ts)
// to have real matching products — the exact same set auto-sitemap.xml
// advertises to Google, so build-time pre-rendering never covers pages the
// sitemap doesn't. Each one still costs a real getModelGroupBreakdown scan
// (up to 40 paged 1C calls) at build time, far heavier than a manufacturer or
// group page.
export async function generateStaticParams() {
  const limit = parsePositiveInt(
    process.env.SEO_AUTO_MODEL_STATIC_PARAMS_LIMIT,
    AUTO_MODEL_STATIC_PARAMS_LIMIT_DEFAULT
  );
  if (limit <= 0) return [];

  const verifiedKeys = await getIndexableAutoModelKeys();
  if (!verifiedKeys) return [];

  const params: Array<{ brand: string; model: string }> = [];
  for (const key of verifiedKeys) {
    if (params.length >= limit) break;

    const separatorIndex = key.indexOf("::");
    if (separatorIndex <= 0) continue;

    const brand = key.slice(0, separatorIndex);
    const model = key.slice(separatorIndex + 2);
    if (!brand || !model) continue;

    params.push({ brand: buildPlainSeoSlug(brand), model: buildPlainSeoSlug(model) });
  }

  return params;
}

interface AutoModelPageParams {
  brand: string;
  model: string;
}

interface AutoModelPageProps {
  params: Promise<AutoModelPageParams>;
}

const formatCount = (value: number) => value.toLocaleString("uk-UA");

// Shared once here so the SEO description, hero copy, and JSON-LD never
// silently drift into three slightly different sentences. The title (below)
// leads with "{brand} {model} — N груп запчастин" — this description
// deliberately opens with "Оригінали та аналоги..." instead of repeating
// that same "N груп запчастин для {brand} {model}" clause, so Google's
// title+snippet pair reads as two distinct sentences, not an echo. Only
// claims "у наявності" when groupsCount is actually > 0 — the same live
// count verified by hasAnyModelProducts for the sitemap, never a generic
// promise.
type ModelSeoFacts = {
  years: { yearFrom: number | null; yearTo: number | null } | null;
  products: number;
  groups: number;
  // Largest car systems first ("деталі двигуна", "деталі підвіски").
  systems: string[];
};

const CURRENT_YEAR = new Date().getFullYear();

// "2004–2014", "з 2019" (still produced), "" when 1C has no years.
const formatModelYears = (years: ModelSeoFacts["years"]) => {
  if (!years?.yearFrom) return "";
  if (!years.yearTo || years.yearTo >= CURRENT_YEAR) return `з ${years.yearFrom}`;
  return years.yearFrom === years.yearTo ? `${years.yearFrom}` : `${years.yearFrom}–${years.yearTo}`;
};

const lowerFirst = (value: string) => (/^[А-ЯІЇЄҐ][а-яіїєґ']/.test(value) ? value[0].toLocaleLowerCase("uk") + value.slice(1) : value);

const formatSystems = (systems: string[], limit = 3) => {
  const names = systems.slice(0, limit).map(lowerFirst);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} та ${names[names.length - 1]}` : names[0] ?? "";
};

// Title: the query ("запчастини opel astra h") first, then years and the
// count that makes the result worth clicking.
// The car list comes from 1C in Russian spelling ("Рестайлинг"); names stay
// as keys for URLs and searches, only the text people read is Ukrainian.
const displayModel = (model: string) => formatCarModelName(model);

// " | PartsON" is appended by the layout; Google cuts titles past ~65 chars,
// so the count and then "ціни" give way before the model and years do.
const MODEL_TITLE_MAX_LENGTH = 65 - " | PartsON".length;
// People search generations in digits ("focus 2", "golf 4", "т5" aside):
// Keep these alternatives in keywords without repeating the model in snippets.
const ROMAN_GENERATIONS: Record<string, number> = { II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
const arabicModelAlias = (display: string) => {
  const match = display.match(/^(.+?)\s+(II|III|IV|V|VI|VII|VIII|IX|X)(?=\s|$)/u);
  if (!match || /\d$/u.test(match[1])) return "";
  return `${match[1]} ${ROMAN_GENERATIONS[match[2]]}`;
};

// Market generation name ("A7", "Camry 70", "J11") — how people search.
const marketModelAlias = (brand: string, model: string) => getCarModelMarketAlias(brand, displayModel(model));

// Only add a distinct chassis code. Repeating the model as "Octavia III
// (Octavia 3)" would displace the production years or price information.
const generationCode = (brand: string, model: string) => {
  const alias = marketModelAlias(brand, model);
  return alias && !alias.includes(" ") && !displayModel(model).split(/\s+/u).includes(alias) ? alias : "";
};

const buildModelTitle = (brand: string, model: string, facts: ModelSeoFacts) => {
  const years = formatModelYears(facts.years);
  const code = generationCode(brand, model);
  const aliasVariants = code ? [code, ""] : [""];
  const build = (alias: string) =>
    `Запчастини ${brand} ${displayModel(model)}${alias ? ` (${alias})` : ""}${years ? ` ${years}` : ""}`;
  const name = build("");
  const candidates = aliasVariants.flatMap((alias) => {
    const head = build(alias);
    return facts.products > 0
      ? [`${head}: ціни, ${formatCount(facts.products)} ${pluralize(facts.products, "товар", "товари", "товарів")}`, `${head}: ціни`, head]
      : [`${head}: підбір і ціни`, head];
  });
  return candidates.find((title) => title.length <= MODEL_TITLE_MAX_LENGTH) ?? name;
};

const buildModelGroupsDescription = (brand: string, model: string, facts: ModelSeoFacts) => {
  const years = formatModelYears(facts.years);
  // The description has room for the name people type ("Golf 6"), which
  // the title leaves out to keep the years.
  const note = [marketModelAlias(brand, model), years].filter(Boolean).join(", ");
  const car = `${formatCarBrandWithCyrillic(brand)} ${displayModel(model)}${note ? ` (${note})` : ""}`;
  if (facts.products === 0) {
    return `Запчастини для ${car}: підбір деталей за моделлю та VIN, оригінали й аналоги з цінами в каталозі PartsON. Доставка по Україні, самовивіз у Львові.`;
  }
  // Two systems keep the delivery note inside the 160-character snippet.
  const systems = formatSystems(facts.systems, 2);
  return `Запчастини для ${car}: ${formatCount(facts.products)} ${pluralize(facts.products, "товар", "товари", "товарів")} у ${formatCount(facts.groups)} ${pluralize(facts.groups, "групі", "групах", "групах")}${systems ? ` — ${systems}` : ""}. Ціни, фото, оригінали й аналоги. Доставка по Україні та самовивіз у Львові.`;
};

async function resolveBrandAndModel(params: Promise<AutoModelPageParams>) {
  const { brand: brandSlug, model: modelSlug } = await params;
  const brandEntry = findCarBrandBySlug(brandSlug);
  if (!brandEntry) return null;

  const indexable = await getIndexableAutoModelKeys();
  const redirect = autoModelRedirect(brandEntry.name, modelSlug, indexable);
  if (redirect) permanentRedirect(redirect);
  const model = await findCarModelInBrand(brandEntry.name, modelSlug);
  if (!model) return null;

  return { brand: brandEntry.name, brandEntry, model, indexable };
}

export async function generateMetadata({ params }: AutoModelPageProps): Promise<Metadata> {
  const resolved = await resolveBrandAndModel(params);

  if (!resolved) {
    return {
      title: "Модель не знайдено",
      robots: { index: false, follow: false },
    };
  }

  const { brand, model, indexable: indexableKeys } = resolved;
  // getModelGroupBreakdown is React cache()-wrapped, so calling it here and
  // again in the page body for the same (brand, model) is deduped within the
  // same request — no extra 1C round-trip, just a richer, accurate description.
  const [breakdown, years, modelPhoto] = await Promise.all([
    getModelGroupBreakdown(brand, model),
    getCarModelYears(brand, model),
    getAutoModelPhoto(brand, model),
  ]);
  assertModelBreakdownAvailable(breakdown, brand, model);
  const { groups } = breakdown;
  const indexable = indexableKeys?.has(buildAutoModelKey(brand, model)) ?? false;
  const brandLower = brand.toLowerCase();
  const modelLower = model.toLowerCase();
  const seoFacts: ModelSeoFacts = {
    years,
    products: breakdown.totalProducts,
    groups: groups.length,
    systems: breakdown.categories.map((category) => category.label),
  };
  const title = buildModelTitle(brand, model, seoFacts);
  const description = appendSeoContact(buildModelGroupsDescription(brand, model, seoFacts));
  const yearsText = formatModelYears(years);
  const cyrillicBrand = getCarBrandCyrillicName(brand)?.toLocaleLowerCase("uk");

  return buildPageMetadata({
    title,
    description,
    canonicalPath: buildAutoModelPath(brand, model),
    index: indexable,
    keywords: [
      `запчастини ${brandLower} ${modelLower}`,
      `${brandLower} ${modelLower} запчастини`,
      `запчастини на ${brandLower} ${modelLower}`,
      `автозапчастини ${brandLower} ${modelLower}`,
      `купити запчастини ${brandLower} ${modelLower}`,
      `каталог запчастин ${brandLower} ${modelLower}`,
      `оригінальні запчастини ${brandLower} ${modelLower}`,
      `запчастини ${brandLower} ${modelLower} ціна`,
      `запчастини ${brandLower} ${modelLower} львів`,
      ...(yearsText ? [`запчастини ${brandLower} ${modelLower} ${yearsText}`] : []),
      ...(cyrillicBrand ? [`запчастини ${cyrillicBrand} ${modelLower}`] : []),
      ...(arabicModelAlias(displayModel(model)) ? [`запчастини ${brandLower} ${arabicModelAlias(displayModel(model)).toLowerCase()}`] : []),
      ...(marketModelAlias(brand, model)
        ? [`запчастини ${brandLower} ${marketModelAlias(brand, model).toLowerCase()}`]
        : []),
      "підбір автозапчастин за моделлю",
    ],
    openGraphTitle: `${title} | PartsON`,
    image: modelPageImage(brand, model, modelPhoto),
  });
}

export default async function AutoModelGroupsPage({ params }: AutoModelPageProps) {
  const resolved = await resolveBrandAndModel(params);

  if (!resolved) {
    notFound();
  }

  const { brand, brandEntry, model } = resolved;
  const [breakdown, fitmentProducts, verifiedKeys, years] = await Promise.all([
    getModelGroupBreakdown(brand, model),
    getModelFitmentProducts(brand, model),
    getVerifiedAutoModelKeys(),
    getCarModelYears(brand, model),
  ]);
  const brandModels = Array.from(verifiedKeys ?? [])
    .map((key) => key.split("::"))
    .filter(([keyBrand, keyModel]) => keyBrand === brand && Boolean(keyModel))
    .map(([, keyModel]) => keyModel);
  // The other generations of this model family ("Astra F … Astra K") with
  // products, for the hero's generation switcher.
  const familyName = model.trim().split(/\s+/)[0] || model;
  const familyKey = familyName.toLocaleLowerCase("uk");
  const generationModels = Array.from(
    new Set([
      ...brandModels.filter(
        (candidate) => candidate.trim().split(/\s+/)[0]?.toLocaleLowerCase("uk") === familyKey
      ),
      model,
    ])
  )
    .sort((a, b) => a.localeCompare(b, "uk", { numeric: true }))
    .slice(0, 16);
  assertModelBreakdownAvailable(breakdown, brand, model);
  const {
    groups,
    categories,
    totalProducts,
    sampleProducts,
    sampleProductsQuery,
    effectiveQuery,
    status: breakdownStatus,
  } = breakdown;
  // Groups with no real Категорія (categoryLabel === "") never make it into
  // `categories` (see getModelGroupBreakdown's category-bucketing pass) —
  // including "Інше" (see the analogous fix in auto-directory-data.ts).
  // Rendered as a trailing flat section below the category blocks so every
  // group is still shown somewhere, keeping the sum of visible groups equal
  // to totalProducts instead of silently dropping some when other groups do
  // have real categories.
  const uncategorizedGroups = groups.filter((group) => !group.categoryLabel);
  const uncategorizedProductCount = uncategorizedGroups.reduce(
    (sum, group) => sum + group.productCount,
    0
  );
  // Catalog links reuse the exact query that produced these results (model
  // name with "рестайлинг"/roman numerals/chassis code stripped as needed) —
  // linking with the raw, un-cleaned model name here would send the user to
  // a different, possibly empty, search than the one the counts came from.
  const searchTerm = cleanModelQuery(model) || effectiveQuery || model;
  // Catalog links select this car, so the catalog lists what the counts
  // here counted: products whose fitment names the model.
  const catalogVehicle = encodeVehicleSelection({ brand, model, yearFrom: years?.yearFrom, yearTo: years?.yearTo });
  // Name matches that the verified-fitment block already shows are not repeated.
  const fitmentHrefs = new Set(fitmentProducts.items.map((product) => product.href));
  const nameMatchProducts = sampleProducts.filter((product) => !fitmentHrefs.has(product.href));

  // Flight can reference this object across all cards instead of repeating
  // the encoded vehicle selection for each group.
  const catalogFilter = { searchTerm, catalogVehicle };
  const renderModelGroupCard = (group: AutoModelGroupSummary, categoryLabel: string) => (
    <ModelGroupCard
      key={group.slug}
      group={group}
      categoryLabel={categoryLabel}
      icon={getCategoryIconPath(group.categoryLabel || categoryLabel || group.filterGroup || group.label)}
      catalogFilter={catalogFilter}
    />
  );

  // One make system per row; it opens to its groups. Native <details> keeps
  // every group link in the server HTML and works before hydration.
  const renderCategoryAccordion = (
    key: string,
    label: string,
    iconLabel: string,
    categoryGroups: AutoModelGroupSummary[],
    productCount: number,
    open: boolean
  ) => (
    <details key={key} className="model-category group/cat" open={open} style={categoryHueStyle(iconLabel)}>
      <summary className="model-category-summary">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[12px] border border-sky-100 bg-sky-50">
          <Image
            src={getCategoryIconPath(iconLabel)}
            alt=""
            aria-hidden
            width={28}
            height={28}
            className="h-7 w-7 object-contain"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[17px] font-bold leading-snug text-slate-900 [overflow-wrap:anywhere]">{label}</span>
          <span className="mt-0.5 block text-[13px] font-medium tabular-nums text-slate-500">
            {formatCount(categoryGroups.length)} {pluralize(categoryGroups.length, "група", "групи", "груп")}
            {" · "}
            {formatCount(productCount)} {pluralize(productCount, "товар", "товари", "товарів")}
          </span>
        </span>
        <ChevronDown
          size={20}
          aria-hidden="true"
          className="shrink-0 text-slate-500 transition-transform duration-200 group-open/cat:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="grid grid-cols-1 gap-3 px-3 pb-3 sm:grid-cols-2 sm:gap-4 sm:px-4 sm:pb-4 lg:px-5 lg:pb-5">
        {categoryGroups.map((group) => renderModelGroupCard(group, iconLabel))}
      </div>
    </details>
  );

  const renderProductList = (products: AutoModelProductLink[]) => (
    <ul className="grid grid-cols-1 gap-2.5 px-4 py-4 sm:grid-cols-2 sm:px-5 sm:py-5 xl:grid-cols-3">
      {products.map((product) => (
        <li key={product.href} className="min-w-0">
          <SmartLink
            href={product.href}
            className={`${directoryListCardClass} flex h-full min-w-0 items-center gap-3 px-3 py-3 transition-colors duration-200 hover:border-sky-200 sm:px-4`}
          >
            {product.imageSrc ? (
              <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-100 bg-white">
                {/* Catalog thumbnail URL without fallback=404: a
                    stale miss redirects to the placeholder image
                    instead of rendering a broken icon. */}
                <Image
                  src={product.imageSrc}
                  alt={[product.name, product.producer, product.article]
                    .filter(Boolean)
                    .join(" — ")}
                  width={64}
                  height={64}
                  loading="lazy"
                  unoptimized
                  className="h-full w-full object-contain text-[0px] text-transparent"
                />
              </span>
            ) : null}
            <span className="flex min-w-0 flex-col gap-1">
              <span className="text-[14px] font-semibold leading-snug text-slate-900 [overflow-wrap:anywhere]">
                {product.name}
              </span>
              {product.producer || product.article ? (
                <span className="text-[12px] font-medium text-slate-500 [overflow-wrap:anywhere]">
                  {[product.producer, product.article].filter(Boolean).join(" · ")}
                </span>
              ) : null}
            </span>
          </SmartLink>
        </li>
      ))}
    </ul>
  );

  const modelPhoto = await getAutoModelPhoto(brand, model);
  const siteUrl = getSiteUrl();
  const brandPath = buildAutoBrandPath(brand);
  const modelPath = buildAutoModelPath(brand, model);
  const allProductsPath = buildCatalogCarSearchPath(searchTerm, undefined, undefined, catalogVehicle);
  // Matches the query shape ("запчастини audi a4"), same as the empty-state heading.
  const marketAlias = marketModelAlias(brand, model);
  const title = `Запчастини ${brand} ${displayModel(model)}${marketAlias ? ` (${marketAlias})` : ""}`;
  const yearsText = formatModelYears(years);
  const pageDescription = buildModelGroupsDescription(brand, model, {
    years,
    products: totalProducts,
    groups: groups.length,
    systems: categories.map((category) => category.label),
  });
  const topSystems = formatSystems(categories.map((category) => category.label));

  // The car of this exact generation: beside the heading from 640px, above
  // it on phones (in place of the make's logo, which the make switcher above
  // already shows). Purely a picture: no caption, no link, no hover.
  const renderHeroPhoto = (photo: AutoModelPhoto) => (
    <figure className="model-hero-photo">
      <AutoModelImage
        variant="hero"
        photo={photo}
        priority
        alt={`${brand} ${displayModel(model)}${yearsText ? `, ${yearsText}` : ""}`}
        sizes="(min-width: 1280px) 520px, (min-width: 640px) 42vw, 72vw"
        fallback={
          // eslint-disable-next-line @next/next/no-img-element -- static make logo as the fallback picture
          <img src={darkLogoFor(brandEntry.logo) ?? brandEntry.logo} alt="" width={120} height={80} decoding="async" />
        }
      />
    </figure>
  );

  // Attribution the photo's licence asks for, at the foot of the page rather
  // than under the picture.
  const renderPhotoCredit = (photo: AutoModelPhoto | null) => {
    const credit = photo?.credit;
    if (!credit) return null;
    const author = credit.author || "автор невідомий";
    return (
      <p className="model-photo-credit">
        Фото {brand} {displayModel(model)}:{" "}
        {credit.pageUrl ? (
          <a href={credit.pageUrl} target="_blank" rel="noopener nofollow">{author}</a>
        ) : author}
        {credit.license ? (
          <>
            {", "}
            {credit.licenseUrl ? (
              <a href={credit.licenseUrl} target="_blank" rel="noopener nofollow license">{credit.license}</a>
            ) : credit.license}
          </>
        ) : null}
        {" · Wikimedia Commons, фон прибрано."}
      </p>
    );
  };

  const renderHeroNav = () => (
    <div className="model-hero-nav relative z-[1]">
      <nav aria-label="Навігаційні хлібні крихти" className="model-hero-crumbs">
        <ol>
          <li>
            <Link href="/">Головна</Link>
            <ChevronRight size={14} aria-hidden="true" />
          </li>
          <li>
            <Link href="/auto">Підбір по авто</Link>
            <ChevronRight size={14} aria-hidden="true" />
          </li>
          <li>
            <Link href={brandPath}>{brand}</Link>
            <ChevronRight size={14} aria-hidden="true" />
          </li>
          <li>
            <span aria-current="page">{displayModel(model)}</span>
          </li>
        </ol>
      </nav>

      {generationModels.length > 1 ? (
        <nav aria-label={`Покоління ${brand} ${familyName}`} className="model-gen-nav">
          <span className="model-gen-label">Покоління {familyName}</span>
          <ul>
            {generationModels.map((generationModel) => {
              const label = generationModel.trim().slice(familyName.length).trim() || generationModel;
              return (
                <li key={generationModel}>
                  {generationModel === model ? (
                    <span aria-current="page">{label}</span>
                  ) : (
                    <SmartLink href={buildAutoModelPath(brand, generationModel)} title={`${brand} ${generationModel}`}>
                      {label}
                    </SmartLink>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
    </div>
  );

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Головна", item: `${siteUrl}/` },
      { "@type": "ListItem", position: 2, name: "Підбір по авто", item: `${siteUrl}/auto` },
      { "@type": "ListItem", position: 3, name: brand, item: `${siteUrl}${brandPath}` },
      { "@type": "ListItem", position: 4, name: model, item: `${siteUrl}${modelPath}` },
    ],
  };

  // No matching groups — skip the full hero/stats/groups-panel layout (there's
  // nothing for it to show) in favor of a compact, honest "not in the catalog
  // yet" message with a way forward, instead of an elaborate page built
  // around empty numbers. No collectionJsonLd either — an ItemList with zero
  // items isn't useful structured data.
  if (groups.length === 0) {
    // Other models of this make that do have products: the useful next step
    // from an empty model page.
    const siblingModels = brandModels
      .filter((keyModel) => keyModel !== model)
      .sort((a, b) => a.localeCompare(b, "uk", { numeric: true }))
      .slice(0, 24);

    return (
      <div className={`${catalogPageBackgroundClass} directory-detail-page min-h-screen py-5 sm:py-7`}>
        <script
          id="auto-model-page-breadcrumb-jsonld"
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
        />

        <div className="directory-detail-shell">
          <div key={`${brand}/${model}`} className="space-y-4 sm:space-y-5">
            <section className="directory-detail-hero model-hero relative overflow-hidden rounded-[30px] border border-white/90 bg-[radial-gradient(circle_at_5%_0%,rgba(14,165,233,0.14),transparent_37%),radial-gradient(circle_at_95%_4%,rgba(20,184,166,0.13),transparent_39%),linear-gradient(138deg,rgba(255,255,255,0.995)_0%,rgba(247,251,254,0.98)_56%,rgba(241,249,247,0.95)_100%)] p-4 shadow-[0_30px_72px_rgba(15,23,42,0.10),0_8px_26px_rgba(14,165,233,0.055)] ring-1 ring-slate-200/60 sm:p-6 lg:p-8">
          <DirectoryHeroBackdrop tone="auto" />
          <CatalogSectionNav current="auto" />

              {renderHeroNav()}

              <div className={`relative grid items-stretch gap-4${modelPhoto ? " model-hero-body model-hero-body--photo" : ""}`}>
                <div className="rounded-[24px] border border-white/85 bg-white/74 p-5 shadow-[0_18px_42px_rgba(15,23,42,0.065)] ring-1 ring-sky-100/65 sm:p-7">
                  <div className="directory-detail-identity grid gap-5 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
                    <div className="directory-hub-tile">
                      <Image
                        src={darkLogoFor(brandEntry.logo) ?? brandEntry.logo}
                        alt={`Логотип марки автомобіля ${brand}`}
                        width={96}
                        height={96}
                        sizes="(min-width: 640px) 120px, 80px"
                        priority
                        unoptimized={brandEntry.logo.endsWith(".svg") && !darkLogoFor(brandEntry.logo)}
                      />
                    </div>

                    <div className="min-w-0">
                      <h1 className="directory-heading-hero text-[2rem] leading-[1.1] text-slate-950 sm:text-[2.45rem]">
                        Запчастини для {brand} {displayModel(model)}
                      </h1>
                      <p className="model-hero-lead mt-3 max-w-2xl text-sm font-medium leading-6 text-slate-600 sm:text-[15px]">
                        {breakdownStatus === "unavailable"
                          ? "Зараз не вдалося завантажити товари для цієї моделі. Перегляньте загальний каталог або напишіть у чат — допоможемо підібрати деталь."
                          : "Для цієї моделі поки немає окремо підтверджених товарів. Це не означає, що потрібної деталі немає: перегляньте загальний каталог або напишіть у чат — допоможемо уточнити сумісність."}
                      </p>

                      <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
                        <SmartLink
                          href="/katalog"
                          prefetchOnViewport
                          className={directoryPrimaryButtonClass}
                        >
                          <PackageSearch size={16} className="mr-1.5 shrink-0" />
                          Відкрити каталог
                        </SmartLink>
                        <OpenChatButton
                          message={`Добрий день! Допоможіть підібрати запчастини для ${brand} ${displayModel(model)}.`}
                          title={`Написати в чат щодо ${brand} ${displayModel(model)}`}
                          label="Написати в чат"
                          className={directorySecondaryButtonClass}
                        />
                      </div>
                    </div>
                  </div>
                </div>
                {modelPhoto ? renderHeroPhoto(modelPhoto) : null}
              </div>
            </section>

            <section className={directoryPanelClass} aria-labelledby="auto-model-empty-next">
              <div className={directoryHeaderClass}>
                <div className="max-w-3xl">
                  <h2 id="auto-model-empty-next" className={directoryTitleClass}>
                    {siblingModels.length > 0
                      ? `Моделі ${brand}, для яких є запчастини`
                      : "Як підібрати деталь"}
                  </h2>
                  <p className={directoryDescriptionClass}>
                    {siblingModels.length > 0
                      ? `Можливо, ваш ${brand} у каталозі значиться іншим поколінням або модифікацією. Оберіть модель зі списку, знайдіть деталь за артикулом або напишіть номер VIN у чат.`
                      : "Знайдіть деталь за назвою чи артикулом у каталозі або напишіть номер VIN у чат — підберемо сумісну."}
                  </p>
                </div>
              </div>

              {siblingModels.length > 0 ? (
                <ul className="flex flex-wrap gap-2 px-4 py-4 sm:px-5 sm:py-5">
                  {siblingModels.map((siblingModel) => (
                    <li key={siblingModel}>
                      <SmartLink
                        href={buildAutoModelPath(brand, siblingModel)}
                        className="inline-flex min-h-11 items-center rounded-[12px] border border-slate-200/90 bg-white px-3.5 py-2 text-[14px] font-semibold text-slate-800 transition-colors duration-200 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
                      >
                        {siblingModel}
                      </SmartLink>
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="flex flex-col gap-2 border-t border-slate-100 px-4 py-4 text-[14px] font-semibold sm:flex-row sm:flex-wrap sm:gap-x-6 sm:px-5">
                <SmartLink href={brandPath} className="text-sky-800 underline decoration-sky-300 underline-offset-4 hover:decoration-sky-700">
                  Усі моделі {brand}
                </SmartLink>
                <SmartLink href="/groups" className="text-sky-800 underline decoration-sky-300 underline-offset-4 hover:decoration-sky-700">
                  Каталог за групами запчастин
                </SmartLink>
              </div>
            </section>
            {renderPhotoCredit(modelPhoto)}
          </div>
        </div>
      </div>
    );
  }

  const listedProducts = [...fitmentProducts.items, ...nameMatchProducts]
    .filter((product) => product.href.startsWith("/product/"))
    .slice(0, 30);
  const collectionJsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${siteUrl}${modelPath}#collection-page`,
    name: title,
    description: pageDescription,
    url: `${siteUrl}${modelPath}`,
    inLanguage: "uk-UA",
    isPartOf: { "@type": "WebSite", name: "PartsON", url: siteUrl },
    primaryImageOfPage: primaryPageImage(siteUrl, modelPageImage(brand, model, modelPhoto)),
    // The group cards open filtered /katalog?search= URLs, which robots.txt
    // keeps out of the index: the list Google reads names the product pages
    // shown here instead (verified fitment first), which it can crawl.
    ...(listedProducts.length > 0
      ? {
          mainEntity: {
            "@type": "ItemList",
            name: `Запчастини для ${brand} ${displayModel(model)}`,
            numberOfItems: listedProducts.length,
            itemListElement: listedProducts.map((product, index) => ({
              "@type": "ListItem",
              position: index + 1,
              name: product.name,
              url: `${siteUrl}${product.href}`,
            })),
          },
        }
      : {}),
    about: groups.slice(0, 20).map((group) => ({ "@type": "Thing", name: group.label })),
  };

  return (
    <div className={`${catalogPageBackgroundClass} directory-detail-page min-h-screen py-5 sm:py-7`}>
      <script
        id="auto-model-page-breadcrumb-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
      />
      <script
        id="auto-model-page-collection-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(collectionJsonLd) }}
      />

      <div className="directory-detail-shell">
        <div key={`${brand}/${model}`} className="space-y-4 sm:space-y-5">
          <section className="directory-detail-hero model-hero relative overflow-hidden rounded-[30px] border border-white/90 bg-[radial-gradient(circle_at_5%_0%,rgba(14,165,233,0.13),transparent_36%),radial-gradient(circle_at_95%_4%,rgba(20,184,166,0.12),transparent_38%),linear-gradient(138deg,rgba(255,255,255,0.99)_0%,rgba(247,251,254,0.97)_56%,rgba(242,249,248,0.94)_100%)] p-4 shadow-[0_30px_72px_rgba(15,23,42,0.10),0_8px_26px_rgba(14,165,233,0.055)] ring-1 ring-slate-200/60 sm:p-5 lg:p-6">
          <DirectoryHeroBackdrop tone="auto" />
          <CatalogSectionNav current="auto" />

            {renderHeroNav()}

            <div className={modelPhoto ? "model-hero-body model-hero-body--photo" : undefined}>
            <div className="relative max-w-3xl">
              <div className="directory-detail-identity grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
                <div className="directory-hub-tile">
                  <Image
                    src={darkLogoFor(brandEntry.logo) ?? brandEntry.logo}
                    alt={`Логотип марки автомобіля ${brand}`}
                    width={96}
                    height={96}
                    sizes="(min-width: 640px) 120px, 80px"
                    priority
                    unoptimized={brandEntry.logo.endsWith(".svg") && !darkLogoFor(brandEntry.logo)}
                  />
                </div>

                <div className="min-w-0">
                  <h1 className="directory-heading-hero text-[2rem] leading-[1.1] text-slate-950 sm:text-[2.45rem]">
                    {title}
                    {yearsText ? <span className="model-hero-years"> {yearsText}</span> : null}
                  </h1>
                  <p className="model-hero-lead mt-3 max-w-4xl text-sm leading-6 text-slate-600 sm:text-[15px]">
                    У каталозі PartsON для {formatCarBrandWithCyrillic(brand)} {displayModel(model)} —{" "}
                    <strong>
                      {formatCount(totalProducts)} {pluralize(totalProducts, "товар", "товари", "товарів")}
                    </strong>{" "}
                    у{" "}
                    <strong>
                      {formatCount(groups.length)} {pluralize(groups.length, "групі", "групах", "групах")}
                    </strong>
                    {topSystems ? `: ${topSystems}` : ""}.
                    {fitmentProducts.total > 0 ? (
                      <>
                        {" "}
                        <strong>{formatCount(fitmentProducts.total)}</strong>{" "}
                        {pluralize(fitmentProducts.total, "деталь має", "деталі мають", "деталей мають")} сумісність із {displayModel(model)},
                        підтверджену в описі.
                      </>
                    ) : null}{" "}
                    Оригінали й аналоги з фото та цінами, підбір за VIN, доставка по Україні й самовивіз у Львові.
                  </p>

                </div>
              </div>
            </div>
            {modelPhoto ? renderHeroPhoto(modelPhoto) : null}
            </div>
          </section>

          <section className={directoryPanelClass} aria-labelledby="auto-model-groups-title">
            <div className={directoryHeaderClass}>
              <div className="max-w-4xl">
                <h2 id="auto-model-groups-title" className={directoryTitleClass}>
                  Каталог запчастин {brand} {displayModel(model)} за системами авто
                </h2>
                <p className={directoryDescriptionClass}>
                  Відкрийте систему авто й оберіть групу — каталог одразу відфільтрується під {displayModel(model)}.
                </p>
              </div>
            </div>

            {categories.length > 0 ? (
              <DirectoryCollection labels={[...categories.map(category => [category.label, ...category.groups.map(group => group.label)].join(" ")), ...(uncategorizedGroups.length ? ["Інше " + uncategorizedGroups.map(group => group.label).join(" ")] : [])]} className="model-categories" placeholder="Пошук системи або групи запчастин">
                {categories.map((category, categoryIndex) =>
                  renderCategoryAccordion(
                    `${category.slug}:${categoryIndex}`,
                    category.label,
                    category.label,
                    category.groups,
                    category.productCount,
                    categoryIndex === 0
                  )
                )}
                {uncategorizedGroups.length > 0
                  ? renderCategoryAccordion(
                      "uncategorized",
                      "Інше",
                      "Інше",
                      uncategorizedGroups,
                      uncategorizedProductCount,
                      false
                    )
                  : null}
              </DirectoryCollection>
            ) : (
              // categories.length === 0 here always implies groups.length > 0
              // — the groups.length === 0 case returns early above.
              <DirectoryCollection labels={groups.map(group => group.label)} className="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-2 sm:gap-4 sm:px-5 sm:py-5" placeholder="Пошук групи запчастин">
                {groups.map((group) =>
                  renderModelGroupCard(group, group.categoryLabel || group.filterGroup || group.label)
                )}
              </DirectoryCollection>
            )}
          </section>

          {fitmentProducts.items.length > 0 ? (
            <section className={directoryPanelClass} aria-labelledby="auto-model-fitment-title">
              <div className={directoryHeaderClass}>
                <div className="max-w-4xl">
                  <h2 id="auto-model-fitment-title" className={directoryTitleClass}>
                    Деталі з підтвердженою сумісністю для {brand} {displayModel(model)}
                  </h2>
                  <p className={directoryDescriptionClass}>
                    У застосуванні цих деталей вказано {brand} {displayModel(model)}
                    {fitmentProducts.total > fitmentProducts.items.length
                      ? ` — показано ${fitmentProducts.items.length} з ${formatCount(fitmentProducts.total)}`
                      : ""}
                    . Рік і двигун звірте на сторінці товару.
                  </p>
                </div>
              </div>
              {renderProductList(fitmentProducts.items)}
            </section>
          ) : null}


          {nameMatchProducts.length > 0 ? (
            <section className={directoryPanelClass} aria-labelledby="auto-model-products-title">
              <div className={directoryHeaderClass}>
                <div className="max-w-4xl">
                  <h2 id="auto-model-products-title" className={directoryTitleClass}>
                    Товари з «{sampleProductsQuery}» у назві
                  </h2>
                  <p className={directoryDescriptionClass}>
                    Це пошукові збіги за назвою моделі, а не перевірена сумісність із {brand}{" "}
                    {displayModel(model)}: у назві може бути інше покоління чи модифікація. Перед
                    замовленням звірте деталь за артикулом або VIN.
                  </p>
                </div>
              </div>
              {renderProductList(nameMatchProducts)}
            </section>
          ) : null}

          <CatalogSeoTextSection
            contained={false}
            badge={`Підбір для ${brand} ${displayModel(model)}`}
            title={`Запчастини для ${brand} ${displayModel(model)}: від групи до точної деталі`}
            lead={`Для ${brand} ${displayModel(model)} знайдено ${formatCount(totalProducts)} товарів у ${formatCount(groups.length)} групах. Оберіть систему автомобіля, щоб відкрити вже звужений каталог.`}
            topics={[
              {
                title: "Групи для моделі",
                text: "Категорії вище ведуть до товарів із готовим фільтром за маркою, моделлю та потрібною групою деталей.",
                icon: Layers3,
              },
              {
                title: "Ціни й асортимент",
                text: "У результатах можна порівняти доступні позиції, виробників, артикули та характеристики.",
                icon: PackageSearch,
              },
              {
                title: "Контроль сумісності",
                text: "Модель звужує пошук, але рік, двигун і комплектація теж важливі — перевірте деталь за артикулом або VIN.",
                icon: ShieldCheck,
              },
            ]}
            paragraphs={[
              `Каталог для ${brand} ${displayModel(model)} побудований від загальних систем автомобіля до конкретних підгруп. Така структура допомагає швидше перейти до гальмівної системи, деталей двигуна, підвіски, електрики чи іншого потрібного розділу.`,
              "Кількість знайдених товарів показує поточне наповнення каталогу. Перед оформленням замовлення звірте OEM-номер, технічні параметри та застосовність деталі до конкретної модифікації автомобіля.",
            ]}
            links={[
              { href: allProductsPath, label: `Усі товари для ${displayModel(model)}` },
              { href: brandPath, label: `Інші моделі ${brand}` },
              { href: "/groups", label: "Усі групи запчастин" },
            ]}
          />
          {renderPhotoCredit(modelPhoto)}
        </div>
      </div>
    </div>
  );
}
