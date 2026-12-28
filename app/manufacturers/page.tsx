import { directorySeoImage, primaryPageImage } from "app/lib/directory-seo-image";
import type { Metadata } from "next";
import { ChevronDown, Factory, PackageSearch, Search, Tags } from "lucide-react";

import CatalogHubHero from "app/components/CatalogHubHero";
import CatalogSeoTextSection from "app/components/CatalogSeoTextSection";
import { catalogPageBackgroundClass } from "app/components/catalog-directory-styles";
import { buildManufacturerPath } from "app/lib/catalog-links";
import { getFullManufacturersDirectoryData } from "app/lib/manufacturers-directory-data";
import { appendSeoContact, buildPageMetadata, pickFittingSeoDescription } from "app/lib/seo-metadata";
import { getSiteUrl } from "app/lib/site-url";
import { safeJsonLd } from "app/lib/safe-json-ld";
import ManufacturersDirectory from "app/manufacturers/ManufacturersDirectory";
import { pluralizeBrandsWord, pluralizeUk } from "app/lib/pluralize-uk";

export const revalidate = 21600;

const catalogShellClass = "page-shell-inline";

const pageDescription = appendSeoContact(
  "Виробники автозапчастин PartsON: бренди, групи товарів, фільтрований каталог і швидкий підбір запчастин за виробником з доставкою по Україні."
);

const buildManufacturersPageDescription = (
  totalBrands: number,
  indexedBrands: number,
  indexedProducts: number,
  topBrands: string[] = []
) => {
  const brandSummary =
    totalBrands > 0
      ? `${totalBrands.toLocaleString("uk-UA")} ${pluralizeBrandsWord(totalBrands)}`
      : "бренди та виробники автозапчастин";
  const productSummary =
    indexedBrands > 0 && indexedProducts > 0
      ? ` і ${indexedProducts.toLocaleString("uk-UA")}+ ${pluralizeUk(indexedProducts, "товар", "товари", "товарів")}`
      : "";

  // Richest variant first; pickFittingSeoDescription keeps the first one that
  // fits whole instead of cutting a sentence off with "…".
  return appendSeoContact(
    pickFittingSeoDescription([
      // Most specific first: the best-stocked brands by name. The total is
      // every product of these brands in 1C (producer-total-counts), priced
      // or not, so the sentence doesn't promise prices for all of them.
      ...(topBrands.length >= 4 && indexedProducts > 0
        ? [`Бренди автозапчастин у PartsON: ${topBrands.slice(0, 4).join(", ")} та ще ${Math.max(0, totalBrands - 4).toLocaleString("uk-UA")}. ${indexedProducts.toLocaleString("uk-UA")}+ ${pluralizeUk(indexedProducts, "товар", "товари", "товарів")} в асортименті брендів, самовивіз у Львові.`]
        : []),
      "Оберіть виробника, щоб переглянути його запчастини за категоріями. Порівняйте асортимент, ціни й наявність та знайдіть потрібний артикул.",
      `Виробники автозапчастин PartsON: ${brandSummary}${productSummary}. Групи товарів кожного бренду, ціни й наявність, доставка по Україні.`,
      `Виробники автозапчастин PartsON: ${brandSummary}. Групи товарів кожного бренду, ціни й наявність, доставка по Україні.`,
    ])
  );
};

export async function generateMetadata(): Promise<Metadata> {
  const { clientProducers, indexedBrands, indexedProducts } =
    await getFullManufacturersDirectoryData();

  return buildPageMetadata({
    title: "Виробники автозапчастин — каталог брендів",
    description: buildManufacturersPageDescription(
      clientProducers.length,
      indexedBrands,
      indexedProducts,
      [...clientProducers].sort((a, b) => b.productCount - a.productCount).map((producer) => producer.label).filter(label => !/^no[ _-]*brand$/iu.test(label))
    ),
    canonicalPath: "/manufacturers",
    keywords: [
      "виробники автозапчастин",
      "бренди автозапчастин",
      "каталог виробників",
      "каталог брендів",
      "автозапчастини за виробником",
      "запчастини за брендом",
      "бренди запчастин україна",
      "виробники запчастин львів",
      "каталог брендів запчастин",
      "купити запчастини виробника",
      "автозапчастини львів",
      "запчастини bosch trw febi lemforder sachs",
      "оригінальні запчастини та аналоги",
    ],
    openGraphTitle: "Бренди автозапчастин | PartsON",
    image: directorySeoImage("manufacturers"),
  });
}

export default async function ManufacturersPage() {
  const siteUrl = getSiteUrl();
  const { clientProducers, hasIndexedCounts } =
    await getFullManufacturersDirectoryData();
  const alphabetical = clientProducers
    .map(({ label, slug }) => ({ slug, label: /^no[ _-]*brand$/iu.test(label) ? "Без бренду" : label }))
    .sort((a, b) => a.label.localeCompare(b.label, "uk"));
  const manufacturersStructuredData = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    primaryImageOfPage: primaryPageImage(siteUrl, directorySeoImage("manufacturers")),
    "@id": `${siteUrl}/manufacturers#collection-page`,
    name: "Бренди автозапчастин PartsON",
    description: pageDescription,
    url: `${siteUrl}/manufacturers`,
    inLanguage: "uk-UA",
    isPartOf: {
      "@type": "WebSite",
      name: "PartsON",
      url: siteUrl,
    },
    about: [
      { "@type": "Thing", name: "виробники автозапчастин" },
      { "@type": "Thing", name: "бренди автозапчастин" },
      { "@type": "Thing", name: "каталог запчастин за виробником" },
    ],
    mainEntity: {
      "@type": "ItemList",
      name: "Список виробників автозапчастин PartsON",
      numberOfItems: clientProducers.length,
      itemListElement: clientProducers.slice(0, 48).map((producer, index) => ({
        "@type": "ListItem",
        position: index + 1,
        url: `${siteUrl}${buildManufacturerPath(producer.slug)}`,
        item: {
          "@type": "Brand",
          name: producer.label,
          url: `${siteUrl}${buildManufacturerPath(producer.slug)}`,
          logo: producer.logoPath ? `${siteUrl}${producer.logoPath}` : undefined,
        },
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
        item: `${siteUrl}/`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: "Виробники",
        item: `${siteUrl}/manufacturers`,
      },
    ],
  };

  return (
    <div className={[catalogPageBackgroundClass, "hub-page"].join(" ")}>
      <div className="relative">

        <div className={`${catalogShellClass} catalog-hub-stage relative flex flex-col py-3 sm:py-4 lg:py-5`}>
          <CatalogHubHero
            current="manufacturers"
            badge="Бренди та виробники"
            icon={Factory}
            title="Виробники автозапчастин"
            description="Знайдіть бренд за назвою або першою літерою. На сторінці виробника можна перевірити ціни та наявність."
          />

        </div>
      </div>

      <ManufacturersDirectory
        items={clientProducers.map(({ label, slug, initials, description, logoPath, productCount }) => ({
          label, slug, initials, description, logoPath, productCount,
        }))}
        hasIndexedCounts={hasIndexedCounts}
      />

      {alphabetical.length > 12 && (
        <div className="page-shell-inline">
          <details className="hub-index">
            <summary>Усі виробники за абеткою <ChevronDown size={18} aria-hidden /></summary>
            <ul>
              {alphabetical.map(({ slug, label }) => (
                <li key={slug}><a href={buildManufacturerPath(slug)}>{label}</a></li>
              ))}
            </ul>
          </details>
        </div>
      )}

      <CatalogSeoTextSection
        badge="Пошук за виробником"
        title="Як вибрати виробника автозапчастин і знайти потрібний товар"
        lead="Сторінка виробника об’єднує його товари, групи та категорії в одному місці, тому знайти потрібну запчастину можна без повторного налаштування каталогу."
        topics={[
          {
            title: "Знайдіть бренд",
            text: "Скористайтеся пошуком або перегляньте сітку виробників і відкрийте окрему сторінку з доступним асортиментом PartsON.",
            icon: Search,
          },
          {
            title: "Перегляньте асортимент",
            text: "Оцініть кількість товарів, груп і категорій бренду, щоб зрозуміти його представленість у каталозі.",
            icon: Tags,
          },
          {
            title: "Перейдіть до товарів",
            text: "Каталог відкриється з уже вибраним виробником — залишається уточнити автомобіль або групу запчастин.",
            icon: PackageSearch,
          },
        ]}
        paragraphs={[
          "Каталог PartsON допомагає порівнювати бренди оригінальних деталей і aftermarket-рішення для легкових та комерційних автомобілів. На сторінках виробників можна перейти до гальмівних колодок, фільтрів, деталей підвіски, компонентів двигуна та інших товарних груп.",
          "Назва бренду не замінює перевірку сумісності. Перед купівлею звірте артикул, характеристики й застосування деталі, а за потреби надішліть VIN менеджеру. Доступні самовивіз у Львові та доставка замовлень по Україні.",
        ]}
        links={[
          { href: "/katalog", label: "Каталог запчастин" },
          { href: "/auto", label: "Підбір по авто" },
          { href: "/groups", label: "Групи товарів" },
        ]}
      />

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(manufacturersStructuredData) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
      />
    </div>
  );
}
