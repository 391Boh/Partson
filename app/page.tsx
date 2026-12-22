import { homeImage } from "app/lib/landing-page-images";
import { primaryPageImage } from "app/lib/directory-seo-image";
import type { Metadata } from "next";

import { CRITICAL_CSS_PRECEDENCE, resolveCriticalCssHref } from "app/lib/critical-css";
import { buildPageMetadata } from "app/lib/seo-metadata";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { getSiteUrl } from "app/lib/site-url";
import { buildStorePhotosJsonLd } from "app/lib/store-photos-jsonld";
import HomePageContent from "./components/HomePageContent";
import AdvantagesSection from "./components/AdvantagesSection";
import HomeDeferredStack from "./components/HomeDeferredStack";
import HomeHighlightsSection from "./components/HomeHighlightsSection";
import HomeNewArrivalsBanner from "./components/HomeNewArrivalsBanner";
import HomeCatalogLinks from "./components/HomeCatalogLinks";
import HomeWinterSection from "./components/HomeWinterSection";
import { isWinterSeason } from "app/lib/home-winter";
import { getHomePickerData } from "app/lib/home-picker-data";

// The root page shares the root layout's segment, so the layout's
// "%s | PartsON" title template doesn't apply here — name the brand directly.
const homeTitle = "Автозапчастини Львів — магазин PartsON на Перфецького, 8";
const homeDescription = "Автомагазин PartsON у Львові. Підберемо запчастини за маркою, моделлю та VIN. Самовивіз на вул. Перфецького, 8 і доставка Новою поштою по Україні.";

export const revalidate = 86400;

export const metadata: Metadata = {
  ...buildPageMetadata({
  title: homeTitle,
  description: homeDescription,
  canonicalPath: "/",
  keywords: [
    "автозапчастини львів",
    "купити автозапчастини у львові",
    "магазин запчастин",
    "магазин автозапчастин львів",
    "магазин автозапчастин перфецького",
    "доставка автозапчастин львів",
    "каталог автозапчастин",
    "каталог запчастин онлайн",
    "купити автозапчастини",
    "підбір автозапчастин за кодом",
    "підбір запчастин за vin",
    "автозапчастини за артикулом",
    "оригінальні автозапчастини",
    "аналоги автозапчастин",
    "автозапчастини з доставкою",
    "автозапчастини україна",
  ],
  openGraphTitle: homeTitle,
  image: homeImage,
  }),
};

export default async function HomePage() {
  // The car, category and maker pickers render on the server: the page is
  // static (ISR), so the category tree and a trimmed maker list (~50 KB in
  // all) are read once per regeneration and the pickers arrive in the HTML
  // with no loading preview. If either source fails, that picker falls back
  // to loading in the browser (HomeDeferredStack).
  const siteUrl = getSiteUrl();
  const pickerData = await getHomePickerData();
  // Only the page's critical stylesheet blocks first paint:
  // React hoists this render-blocking <link> into <head>, and the root
  // layout's stylesheet loader sees it and fetches the full stylesheet
  // without blocking first paint. Without the file the full stylesheet stays
  // render-blocking, as on every other page.
  const criticalCssHref = resolveCriticalCssHref("home");

  return (
    <HomePageContent>
      {criticalCssHref ? (
        <link rel="stylesheet" href={criticalCssHref} precedence={CRITICAL_CSS_PRECEDENCE} />
      ) : null}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd([
          buildStorePhotosJsonLd(siteUrl),
          {
            "@context": "https://schema.org",
            "@type": "WebPage",
            "@id": `${siteUrl}#homepage`,
            url: siteUrl,
            name: homeTitle,
            description: homeDescription,
            inLanguage: "uk-UA",
            isPartOf: { "@id": `${siteUrl}#website` },
            mainEntity: { "@id": `${siteUrl}#local-business` },
            primaryImageOfPage: primaryPageImage(siteUrl, homeImage),
          },
        ]) }}
      />
      <HomeHighlightsSection />
      {isWinterSeason() ? <HomeWinterSection /> : <HomeNewArrivalsBanner />}
      <HomeDeferredStack initialProductTree={pickerData.productTree} initialSyncedBrands={pickerData.syncedBrands} />
      <div className="home-section-stage home-section-stage-static">
        <AdvantagesSection />
      </div>
      <HomeCatalogLinks />
    </HomePageContent>
  );
}
