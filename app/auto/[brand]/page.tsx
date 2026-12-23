import { brandSeoImage, logoSeoImage, primaryPageImage } from "app/lib/directory-seo-image";
import type { Metadata } from "next";
import { formatCarModelName, formatCatalogLabel } from "app/lib/catalog-label-format";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, CarFront, ChevronDown, Layers3, Search, ShieldCheck } from "lucide-react";

import ModelsDirectoryClient from "app/auto/[brand]/ModelsDirectoryClient";
import Image from "next/image";
import CatalogHubHero from "app/components/CatalogHubHero";
import { darkLogoFor } from "app/lib/dark-logo";
import CatalogSeoTextSection from "app/components/CatalogSeoTextSection";
import ProductImageWithFallback from "app/components/ProductImageWithFallback";
import SmartLink from "app/components/SmartLink";
import { getAutoBrandFeaturedProducts, getAutoBrandPopularGroups } from "app/lib/auto-brand-popular";
import { pluralizeModels, pluralizeProducts } from "app/lib/pluralize-uk";
import { carBrands } from "app/components/carBrands";
import { findCarBrandBySlug, getRankedBrandModels, getPopularModelFamilies, type RankedAutoModel } from "app/lib/auto-directory-data";
import { getAutoModelPhotosForBrand } from "app/lib/auto-model-images/read";
import { buildCarBrandInfoParagraph } from "app/lib/car-brand-info";
import { formatCarBrandWithCyrillic, getCarBrandCyrillicName } from "app/lib/car-brand-cyrillic";
import { buildAutoBrandPath, buildAutoModelPath } from "app/lib/catalog-links";
import { appendSeoContact, buildFirstFittingSeoTitle, buildPageMetadata } from "app/lib/seo-metadata";
import { buildPlainSeoSlug } from "app/lib/seo-slug";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { getSiteUrl } from "app/lib/site-url";

export const revalidate = 21600;
export const dynamicParams = true;

// Every brand page is in auto-sitemap.xml and the list itself is static data
// (no 1C call needed to enumerate it) — cheap to pre-render in full, so the
// default covers all of it (see .env.example for the current real count).
const AUTO_BRAND_STATIC_PARAMS_LIMIT_DEFAULT = 100;

const parsePositiveInt = (value: string | undefined, fallbackValue: number) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallbackValue;
  return Math.floor(numeric);
};
export async function generateStaticParams() {
  const limit = parsePositiveInt(
    process.env.SEO_AUTO_BRAND_STATIC_PARAMS_LIMIT,
    AUTO_BRAND_STATIC_PARAMS_LIMIT_DEFAULT
  );
  if (limit <= 0) return [];

  return carBrands.slice(0, limit).map((brand) => ({ brand: buildPlainSeoSlug(brand.name) }));
}

interface AutoBrandPageParams {
  brand: string;
}

interface AutoBrandPageProps {
  params: Promise<AutoBrandPageParams>;
}

// A make's search result shows its logo; the most popular model's photo
// stands in only when the logo has no raster card.
const brandPageImage = (
  brand: { name: string; logo: string },
  models: { name: string }[],
  photos: Parameters<typeof brandSeoImage>[2]
) => logoSeoImage(brand.logo, `Логотип ${brand.name}`) ?? brandSeoImage(brand.name, models, photos);

const buildBrandModelsDescription = async (brand: string, models: RankedAutoModel[]) => {
  const withProducts = models.filter(model => model.productCount);
  const families = await getPopularModelFamilies(brand, withProducts, 3);
  const examples = families.join(", ") || (withProducts.length ? formatCarModelName(withProducts[0].name) : "");
  const make = formatCarBrandWithCyrillic(brand);
  const subject = examples
    ? `Запчастини для ${make} — ${examples}${withProducts.length > Math.max(families.length, 1) ? " та інші моделі" : ""}.`
    : `Каталог запчастин ${make}.`;
  return appendSeoContact(`${subject} Підбір за поколінням і роком випуску, ціни та наявність. Самовивіз у Львові й доставка по Україні.`);
};

export async function generateMetadata({ params }: AutoBrandPageProps): Promise<Metadata> {
  const { brand: brandSlug } = await params;
  const brand = findCarBrandBySlug(brandSlug);

  if (!brand) {
    return {
      title: "Марку не знайдено",
      robots: { index: false, follow: false },
    };
  }

  const models = await getRankedBrandModels(brand.name);
  const modelsCount = models.length;
  const brandLower = brand.name.toLowerCase();
  // Shoppers search both "запчастини skoda" and "запчастини шкода", so the
  // title carries the Ukrainian spelling when it fits. Tails go from most to
  // least descriptive; buildFirstFittingSeoTitle keeps the longest one that
  // stays clear of Google truncation.
  const modelsTail =
    modelsCount > 0
      ? `: ${modelsCount.toLocaleString("uk-UA")} ${pluralizeModels(modelsCount)}`
      : " за моделлю";
  // "купити у Львові" carries the buying + local intent people search with
  // ("купити запчастини пежо", "запчастини мерседес львів"), so it outranks
  // the model count when both do not fit.
  const titleTails = [`${modelsTail}, купити у Львові`, " — купити у Львові", modelsTail, ""];
  const cyrillicName = getCarBrandCyrillicName(brand.name);
  const cyrillicTitle = cyrillicName
    ? buildFirstFittingSeoTitle(`Запчастини ${brand.name} (${cyrillicName})`, titleTails)
    : "";
  const title =
    cyrillicTitle && cyrillicTitle !== `Запчастини ${brand.name} (${cyrillicName})`
      ? cyrillicTitle
      : buildFirstFittingSeoTitle(`Запчастини ${brand.name}`, titleTails);
  const [description, photos] = await Promise.all([
    buildBrandModelsDescription(brand.name, models),
    getAutoModelPhotosForBrand(brand.name, models.map(model => model.name)),
  ]);

  return buildPageMetadata({
    title,
    description,
    canonicalPath: buildAutoBrandPath(brand.name),
    keywords: [
      `моделі ${brandLower}`,
      ...(cyrillicName
        ? [`запчастини ${cyrillicName.toLocaleLowerCase("uk-UA")}`, `${cyrillicName.toLocaleLowerCase("uk-UA")} запчастини`]
        : []),
      `${brandLower} модельний ряд`,
      `${brandLower} роки випуску`,
      `запчастини ${brandLower}`,
      `запчастини на ${brandLower}`,
      `автозапчастини ${brandLower}`,
      `купити запчастини ${brandLower}`,
      `каталог ${brandLower}`,
      "моделі авто",
      "підбір автозапчастин за моделлю",
    ],
    openGraphTitle: `${title} | PartsON`,
    image: brandPageImage(brand, models, photos),
  });
}

export default async function AutoBrandModelsPage({ params }: AutoBrandPageProps) {
  const { brand: brandSlug } = await params;
  const brand = findCarBrandBySlug(brandSlug);

  if (!brand) {
    notFound();
  }

  const [models, popularGroups, featuredProducts] = await Promise.all([
    getRankedBrandModels(brand.name),
    getAutoBrandPopularGroups(brand.name),
    getAutoBrandFeaturedProducts(brand.name),
  ]);
  // One manifest read for the whole make, passed down with the list.
  const photos = await getAutoModelPhotosForBrand(brand.name, models.map(model => model.name));
  const modelPhotos = Object.fromEntries(
    Object.entries(photos).map(
      ([name, { src, srcMedium, srcLarge, width, height }]) => [name, { src, ...(srcMedium ? { srcMedium } : {}), srcLarge, width, height }]
    )
  );
  const brandInfoParagraph = buildCarBrandInfoParagraph(brand.name);

  const siteUrl = getSiteUrl();
  // The heading names the search intent ("запчастини …"), the model list
  // below it already says "моделі".
  const title = `Запчастини ${brand.name} за моделлю`;
  const brandPath = buildAutoBrandPath(brand.name);
  const pageDescription = await buildBrandModelsDescription(brand.name, models);

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Головна", item: `${siteUrl}/` },
      { "@type": "ListItem", position: 2, name: "Підбір по авто", item: `${siteUrl}/auto` },
      { "@type": "ListItem", position: 3, name: brand.name, item: `${siteUrl}${brandPath}` },
    ],
  };

  const collectionJsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${siteUrl}${brandPath}#collection-page`,
    name: title,
    description: pageDescription,
    url: `${siteUrl}${brandPath}`,
    inLanguage: "uk-UA",
    isPartOf: { "@type": "WebSite", name: "PartsON", url: siteUrl },
    primaryImageOfPage: primaryPageImage(siteUrl, brandPageImage(brand, models, photos)),
    about: {
      "@type": "Brand",
      name: brand.name,
      ...(getCarBrandCyrillicName(brand.name) ? { alternateName: getCarBrandCyrillicName(brand.name) } : {}),
      logo: primaryPageImage(siteUrl, logoSeoImage(brand.logo, `Логотип ${brand.name}`)),
    },
    mainEntity: {
      "@type": "ItemList",
      name: `Моделі ${brand.name} для підбору автозапчастин`,
      numberOfItems: models.length,
      itemListElement: models.map((model, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: `${brand.name} ${formatCarModelName(model.name)}`,
        url: `${siteUrl}${buildAutoModelPath(brand.name, model.name)}`,
      })),
    },
  };

  return (
    <div className="catalog-directory-page make-page relative overflow-hidden pb-6 text-slate-900 sm:pb-8 lg:pb-10">
      <script
        id="auto-brand-page-breadcrumb-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
      />
      <script
        id="auto-brand-page-collection-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(collectionJsonLd) }}
      />

      <div className="page-shell-inline catalog-hub-stage relative flex flex-col">
        <CatalogHubHero
          current="auto"
          badge={`Марка: ${brand.name}`}
          icon={CarFront}
          title={title}
          titleAccent="за моделлю"
          media={
            <Image
              src={darkLogoFor(brand.logo) ?? brand.logo}
              alt={`Логотип марки автомобіля ${brand.name}`}
              width={120}
              height={120}
              sizes="(min-width: 640px) 120px, 80px"
              priority
              unoptimized={brand.logo.endsWith(".svg") && !darkLogoFor(brand.logo)}
            />
          }
          description={models[0]?.productCount
            ? "Оберіть покоління за назвою та роком випуску. Спочатку показуємо моделі з найбільшим вибором запчастин."
            : "Оберіть модель і рік випуску або перевірте сумісність деталі за VIN."}
          breadcrumb={
            <nav aria-label="Навігаційні хлібні крихти">
              <ol className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
                <li className="inline-flex items-center gap-2">
                  <Link href="/" className="transition hover:text-slate-800">Головна</Link>
                </li>
                <li className="inline-flex items-center gap-2">
                  <span aria-hidden="true">/</span>
                  <Link href="/auto" className="transition hover:text-slate-800">Підбір по авто</Link>
                </li>
                <li className="inline-flex items-center gap-2">
                  <span aria-hidden="true">/</span>
                  <span aria-current="page" className="text-slate-700">{brand.name}</span>
                </li>
              </ol>
            </nav>
          }
        />
      </div>

      <ModelsDirectoryClient key={brand.name} brand={brand.name} brandLogo={brand.logo} models={models} photos={modelPhotos} />

      {models.length > 6 && (
        <details className="page-shell-inline make-index">
          <summary>Усі моделі {brand.name} за абеткою <ChevronDown size={18} aria-hidden="true" /></summary>
          <ul>
            {models.toSorted((a, b) => a.name.localeCompare(b.name, "uk", { numeric: true, sensitivity: "base" })).map(model => (
              <li key={model.name}>
                <a href={buildAutoModelPath(brand.name, model.name)}>{formatCarModelName(model.name)}</a>
              </li>
            ))}
          </ul>
        </details>
      )}

      {popularGroups.length > 0 && (
        <section className="page-shell-inline make-section" aria-labelledby="auto-brand-groups-title">
          <h2 id="auto-brand-groups-title">Популярні запчастини для {brand.name}</h2>
          <ul className="make-list">
            {popularGroups.map(group => (
              <li key={`${group.section}::${formatCatalogLabel(group.label)}`}>
                <SmartLink href={group.href} className="make-link make-row">
                  <span>
                    {formatCatalogLabel(group.label)}
                    {group.section && group.section !== group.label && <small>{formatCatalogLabel(group.section)}</small>}
                  </span>
                  <span className="make-count">{group.count.toLocaleString("uk-UA")} {pluralizeProducts(group.count)}</span>
                  <ArrowRight className="make-arrow" size={18} aria-hidden="true" />
                </SmartLink>
              </li>
            ))}
          </ul>
        </section>
      )}

      {featuredProducts.items.length > 0 && (
        <section className="page-shell-inline make-section" aria-labelledby="auto-brand-products-title">
          <h2 id="auto-brand-products-title">Запчастини {brand.name} в наявності</h2>
          <p>На складі у Львові. Перевірте сумісність із вашою моделлю за описом або VIN.</p>
          <ul className="make-list">
            {featuredProducts.items.map(product => (
              <li key={product.href}>
                <SmartLink href={product.href} className="make-link make-row">
                  {product.imageSrc && (
                    <ProductImageWithFallback
                      stableSrc={product.imageSrc} alt="" width={64} height={64} loading="lazy"
                      zoomEnabled={false} unoptimized variant="catalog" className="make-product-image size-16 shrink-0"
                    />
                  )}
                  <span>
                    {product.name}
                    {(product.producer || product.article) && <small>{[product.producer, product.article].filter(Boolean).join(" · ")}</small>}
                  </span>
                  <ArrowRight className="make-arrow" size={18} aria-hidden="true" />
                </SmartLink>
              </li>
            ))}
          </ul>
        </section>
      )}

      <CatalogSeoTextSection
        badge={`Запчастини для ${brand.name}`}
        title={`Як підібрати запчастини для ${brand.name} за моделлю`}
        lead={`У різних поколінь ${brand.name} з однаковою назвою можуть відрізнятися двигуни, підвіска та гальма. Звірте роки випуску й код кузова перед вибором деталей.`}
        topics={[
          {
            title: "Оберіть модель",
            text: "Знайдіть назву моделі через пошук або перегляньте весь список у зручному порядку.",
            icon: Search,
          },
          {
            title: "Відкрийте групу",
            text: "На сторінці моделі товари розподілені за системами та групами, тому каталог простіше звузити.",
            icon: Layers3,
          },
          {
            title: "Перевірте деталь",
            text: "Перед замовленням зіставте артикул і характеристики. Якщо є сумнів, уточніть сумісність за VIN.",
            icon: ShieldCheck,
          },
        ]}
        paragraphs={[
          ...(brandInfoParagraph ? [brandInfoParagraph] : []),
          ...(popularGroups.length >= 3 ? [
            `Найбільший вибір запчастин для ${brand.name} у групах ${popularGroups.slice(0, 3)
              .map(group => `«${formatCatalogLabel(group.label)}»`).join(", ")}.`,
          ] : []),
        ]}
        links={models[0]?.productCount ? models.slice(0, 3).filter(model => model.productCount).map(model => ({
          href: buildAutoModelPath(brand.name, model.name),
          label: `${brand.name} ${formatCarModelName(model.name)}`,
        })) : [{ href: "/katalog", label: "Каталог запчастин" }]}
      />

      {Object.keys(modelPhotos).length > 0 ? (
        <p className="page-shell-inline model-photo-credit">
          Фото моделей {brand.name} — Wikimedia Commons (CC BY-SA, CC BY, CC0), фон прибрано. Автор і ліцензія кожного фото вказані на сторінці моделі.
        </p>
      ) : null}
    </div>
  );
}
