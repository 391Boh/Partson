import { directorySeoImage, primaryPageImage } from "app/lib/directory-seo-image";
import type { Metadata } from "next";
import { CarFront, ShieldCheck, Truck } from "lucide-react";

import AutoBrandsDirectoryClient from "app/auto/AutoBrandsDirectoryClient";
import CatalogHubHero from "app/components/CatalogHubHero";
import CatalogSeoTextSection from "app/components/CatalogSeoTextSection";
import { catalogPageBackgroundClass } from "app/components/catalog-directory-styles";
import { carBrands } from "app/components/carBrands";
import { buildAutoBrandPath } from "app/lib/catalog-links";
import { appendSeoContact, buildPageMetadata } from "app/lib/seo-metadata";
import { getSiteUrl } from "app/lib/site-url";
import { safeJsonLd } from "app/lib/safe-json-ld";

export const revalidate = 21600;

const title = "Автозапчастини за маркою та моделлю авто";
// The heading includes the selection action;
// CatalogDirectoryLoading shows the same words so nothing swaps on arrival.
const heroTitleAccent = "за маркою і моделлю";
const heroTitle = `Підбір автозапчастин ${heroTitleAccent}`;
const description = appendSeoContact(
  "Підбір запчастин за маркою, моделлю та роком випуску авто. Знайдіть потрібне покоління, порівняйте ціни та перевірте сумісність за VIN."
);

export const metadata: Metadata = buildPageMetadata({
  title,
  description,
  canonicalPath: "/auto",
  keywords: [
    "підбір автозапчастин по авто",
    "підбір автозапчастин за маркою авто",
    "марки авто",
    "моделі авто",
    "запчастини по авто",
    "підбір по марці авто",
    "запчастини по моделі авто",
    "каталог запчастин по авто",
    "підбір деталей по автомобілю",
    "запчастини audi bmw volkswagen toyota",
    "автозапчастини по vin",
    "автозапчастини львів",
  ],
  openGraphTitle: `${title} | PartsON`,
  image: directorySeoImage("auto"),
});

export default function AutoPage() {
  const siteUrl = getSiteUrl();
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    primaryImageOfPage: primaryPageImage(siteUrl, directorySeoImage("auto")),
    "@id": `${siteUrl}/auto#collection-page`,
    name: title,
    description,
    url: `${siteUrl}/auto`,
    inLanguage: "uk-UA",
    isPartOf: {
      "@type": "WebSite",
      name: "PartsON",
      url: siteUrl,
    },
    about: [
      { "@type": "Thing", name: "підбір автозапчастин по авто" },
      { "@type": "Thing", name: "марки авто" },
      { "@type": "Thing", name: "каталог автозапчастин" },
    ],
    potentialAction: {
      "@type": "SearchAction",
      target: `${siteUrl}/katalog?tab=auto&brand={car_brand}`,
      "query-input": "required name=car_brand",
    },
    mainEntity: {
      "@type": "ItemList",
      name: "Марки авто для підбору запчастин",
      numberOfItems: carBrands.length,
      itemListElement: carBrands.slice(0, 48).map((brand, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: brand.name,
        description: `Підбір автозапчастин для ${brand.name} у каталозі PartsON.`,
        url: `${siteUrl}${buildAutoBrandPath(brand.name)}`,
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
        name: "Підбір по авто",
        item: `${siteUrl}/auto`,
      },
    ],
  };

  return (
    <div className={`${catalogPageBackgroundClass} hub-page overflow-hidden pb-6 sm:pb-8 lg:pb-10`}>
      <script
        id="auto-page-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />
      <script
        id="auto-page-breadcrumb-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }}
      />

      <div className="relative">

        <div className="page-shell-inline catalog-hub-stage relative flex flex-col py-3 sm:py-4 lg:py-5">
        <CatalogHubHero
          current="auto"
          badge="Підбір по авто"
          icon={CarFront}
          title={heroTitle}
          titleAccent={heroTitleAccent}
          description="Оберіть марку й покоління авто, щоб знайти запчастини. Сумісність можна уточнити за VIN."
        />

        </div>
      </div>

      <AutoBrandsDirectoryClient items={carBrands} />

      <CatalogSeoTextSection
        badge="Точний підбір автозапчастин"
        title="Як підібрати автозапчастини за маркою, моделлю та VIN"
        lead="Вибір автомобіля звужує пошук. Щоб замовити саме вашу деталь, додатково звірте покоління, двигун і каталожний номер."
        topics={[
          {
            title: "Оберіть марку і модель",
            text: "Знайдіть автомобіль у списку або через пошук — ви побачите групи деталей, пов’язані з вибраною моделлю.",
            icon: CarFront,
          },
          {
            title: "Перевірте за VIN",
            text: "Модель має кілька модифікацій? Надішліть VIN-код або артикул старої деталі менеджеру — ми звіримо сумісність перед замовленням.",
            icon: ShieldCheck,
          },
          {
            title: "Оформіть замовлення",
            text: "Перегляньте каталог з уже підготовленим авто-фільтром, актуальними цінами й наявністю — заберіть у Львові або оформіть доставку по Україні.",
            icon: Truck,
          },
        ]}
        paragraphs={[
          "Почніть із марки та моделі автомобіля, далі оберіть потрібну групу: гальмівна система, підвіска, двигун, фільтри, електрика або інший вузол. У каталозі відображаються актуальні ціни, наявність і доступні виробники.",
        ]}
        links={[
          { href: "/katalog", label: "Відкрити каталог" },
          { href: "/groups", label: "Групи запчастин" },
          { href: "/inform/about", label: "Магазин у Львові" },
        ]}
      />

    </div>
  );
}
