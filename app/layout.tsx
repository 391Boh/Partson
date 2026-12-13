import { adminLayoutHintBootstrap } from "app/lib/admin-layout-hint";
import { telegramWebAppBootstrap } from "app/lib/telegram-webapp-bootstrap";
import { TELEGRAM_BOT_URL } from "app/lib/telegram-deeplink";
import { FACEBOOK_PAGE_URL } from "app/lib/social-links";
import { partnerPriceHintBootstrap } from "app/lib/partner-price-hint";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Script from "next/script";
import ClientWrapper from "./client-wrapper";
import RouteStylesheet from "./components/RouteStylesheet";
import LayoutHost from "./components/LayoutHost";
import { WebVitalsReporter } from "./components/WebVitalsReporter";
import AnalyticsRuntime from "./components/AnalyticsRuntime";
import DeferredFooter from "./components/DeferredFooter";
import { trimSeoDescription } from "./lib/seo-metadata";
import { getSiteUrl } from "./lib/site-url";
import { safeJsonLd } from "./lib/safe-json-ld";
import { AI_DISCOVERY_LINKS } from "./lib/ai-discovery";
import { FONT_FACE_CSS } from "./lib/font-faces";
import { CRITICAL_CSS_PRECEDENCE, resolveDeferredStylesheetHref, resolveHomeStylesheetHref } from "./lib/critical-css";

// The global stylesheet is intentionally NOT `import`-ed here. A plain
// `import "./globals.css"` gets turned by Next.js/React 19 into an
// auto-injected, render-blocking `<link rel="stylesheet" data-precedence>`
// tag — and App Router has no supported way to defer or critical-inline
// that (experimental.optimizeCss only ever wired into the legacy Pages
// Router). Instead scripts/build-static-css.mjs compiles it standalone into
// a plain static file with an immutable production URL. Keep it synchronous
// so layout and typography are stable on the first paint.
const resolveGlobalStylesheetHref = (): string => {
  if (process.env.NODE_ENV === "production") {
    try {
      const manifestPath = path.join(process.cwd(), "public", "styles", "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { href?: string };
      if (manifest.href) return manifest.href;
    } catch (error) {
      console.error(
        "[layout] public/styles/manifest.json missing or invalid — did `npm run build:css` run before `next build`?",
        error
      );
    }
    return "/styles/site.css";
  }

  // Dev: cache-bust on every request using the watcher's last rebuild time,
  // so a Tailwind rebuild is never masked by a stale browser cache.
  try {
    const devCssPath = path.join(process.cwd(), "public", "styles", "dev-site.css");
    const mtimeMs = statSync(devCssPath).mtimeMs;
    return `/styles/dev-site.css?t=${Math.floor(mtimeMs)}`;
  } catch {
    return "/styles/dev-site.css";
  }
};

// Inline, so it runs while <head> is parsed. window.__partsonCssReady lets
// client code that would otherwise mount unstyled (HomeDeferredStack) wait
// for the full stylesheet — see app/lib/full-stylesheet.ts.
const buildStylesheetLoaderScript = (href: string, homeHref: string | null = null) => {
  const hrefJson = homeHref
    ? `(window.location.pathname==="/"?${JSON.stringify(homeHref)}:${JSON.stringify(href)})`
    : JSON.stringify(href);
  const criticalSelector = JSON.stringify(
    `link[rel="stylesheet"][data-precedence="${CRITICAL_CSS_PRECEDENCE}"]`
  );
  return `(function(){var h=${hrefJson},d=document,w=window;if(d.querySelector(${criticalSelector})){var started=false,failed=false,attempt=0,priority="low",active=null,resolve,reject;function reset(){started=false;failed=false;attempt=0;w.__partsonCssReady=new Promise(function(r,j){resolve=r;reject=j});w.__partsonCssReady.catch(function(){})}function load(){if(started||failed)return;started=true;var l=d.createElement("link");active=l;l.rel="stylesheet";l.href=h;l.media="print";l.fetchPriority=priority;l.onload=function(){l.onload=l.onerror=null;l.media="all";resolve()};l.onerror=function(){l.onload=l.onerror=null;l.remove();active=null;started=false;if(attempt++<2)w.setTimeout(load,250*attempt);else{failed=true;reject(new Error("Не вдалося завантажити оформлення сторінки"))}};d.head.appendChild(l)}w.__partsonEnsureCss=function(){priority="high";if(failed)reset();if(active)active.fetchPriority=priority;load()};reset();if(d.readyState==="loading"&&(w.location.pathname==="/"||w.location.pathname.indexOf("/product/")===0))d.addEventListener("DOMContentLoaded",load,{once:true});else load()}else{d.write('<link rel="stylesheet" href="'+h+'">')}})();`;
};

const siteUrl = getSiteUrl();
const siteUrlObject = (() => {
  try {
    return new URL(siteUrl);
  } catch {
    return new URL("http://localhost:3000");
  }
})();

const organizationId = `${siteUrl}#organization`;
const localBusinessId = `${siteUrl}#local-business`;
const organizationLogoUrl = `${siteUrl}/google-logo-partson-v3.png`;

const parseNumericEnv = (value: string | undefined) => {
  if (!value) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

const storeLatitude = parseNumericEnv(process.env.NEXT_PUBLIC_STORE_LAT);
const storeLongitude = parseNumericEnv(process.env.NEXT_PUBLIC_STORE_LNG);
const googleBusinessProfileUrl = (process.env.NEXT_PUBLIC_GBP_URL || "").trim();
const socialLinks = (process.env.NEXT_PUBLIC_SOCIAL_LINKS || "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
// The store's Google Maps listing (place CID from its Maps URL). Used as the
// map link and as a sameAs fallback so the local-business entity links to its
// Google listing even where NEXT_PUBLIC_GBP_URL isn't configured.
const STORE_GOOGLE_MAPS_URL = "https://maps.google.com/?cid=11517394092669341405";
// The Telegram bot is an official channel of the store, so it belongs to the
// entity's profiles too.
const sameAsLinks = Array.from(
  new Set([googleBusinessProfileUrl || STORE_GOOGLE_MAPS_URL, ...socialLinks, TELEGRAM_BOT_URL, FACEBOOK_PAGE_URL].filter(Boolean))
);
const googleTagManagerId = (() => {
  const rawId = (
    process.env.NEXT_PUBLIC_GOOGLE_TAG_MANAGER_ID ||
    process.env.GOOGLE_TAG_MANAGER_ID ||
    ""
  )
    .trim()
    .toUpperCase();

  return /^GTM-[A-Z0-9]+$/.test(rawId) ? rawId : "";
})();
const googleAnalyticsId = (() => {
  const rawId = (
    process.env.NEXT_PUBLIC_GOOGLE_ANALYTICS_ID ||
    process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ||
    process.env.GOOGLE_ANALYTICS_ID ||
    ""
  )
    .trim()
    .toUpperCase();

  return /^G-[A-Z0-9]+$/.test(rawId) ? rawId : "";
})();
const plerdySiteHash = (process.env.NEXT_PUBLIC_PLERDY_SITE_HASH || "").trim();
const plerdySuid = (process.env.NEXT_PUBLIC_PLERDY_SUID || "").trim();
const analyticsEnabledInCurrentEnvironment =
  process.env.NODE_ENV === "production" ||
  process.env.NEXT_PUBLIC_ANALYTICS_ENABLE_IN_DEVELOPMENT === "1";
// GTM is the preferred single loader. The direct Google tag is a working
// fallback for installations that only provide a GA4 Measurement ID.
const analyticsMode = !analyticsEnabledInCurrentEnvironment
  ? "disabled"
  : googleTagManagerId
    ? "gtm"
    : googleAnalyticsId
      ? "gtag"
      : "disabled";
const analyticsEnabled = analyticsMode !== "disabled";
const analyticsConsentBootstrap = `
  (function(w,d){
    w.dataLayer=w.dataLayer||[];
    w.gtag=w.gtag||function(){w.dataLayer.push(arguments);};
    w.__PARTSON_ANALYTICS_MODE__=${JSON.stringify(analyticsMode)};
    var analyticsMatch=d.cookie.match(/(?:^|;\\s*)partson_analytics_consent=([^;]*)/);
    var advertisingMatch=d.cookie.match(/(?:^|;\\s*)partson_advertising_consent=([^;]*)/);
    var analyticsChoice=analyticsMatch?decodeURIComponent(analyticsMatch[1]):'';
    var advertisingChoice=advertisingMatch?decodeURIComponent(advertisingMatch[1]):'';
    var analyticsGranted=analyticsChoice==='granted';
    var advertisingGranted=advertisingChoice==='granted';
    var validAnalyticsChoice=analyticsChoice==='granted'||analyticsChoice==='denied';
    var validAdvertisingChoice=advertisingChoice==='granted'||advertisingChoice==='denied';
    d.documentElement.setAttribute(
      'data-analytics-consent',
      validAnalyticsChoice?analyticsChoice:'unset'
    );
    d.documentElement.setAttribute(
      'data-advertising-consent',
      validAdvertisingChoice?advertisingChoice:'unset'
    );
    d.documentElement.setAttribute(
      'data-consent-preferences',
      validAnalyticsChoice&&validAdvertisingChoice?'complete':'unset'
    );
    w.gtag('consent','default',{
      analytics_storage:analyticsGranted?'granted':'denied',
      ad_storage:advertisingGranted?'granted':'denied',
      ad_user_data:advertisingGranted?'granted':'denied',
      ad_personalization:advertisingGranted?'granted':'denied',
      functionality_storage:'granted',
      security_storage:'granted',
      wait_for_update:500
    });
    w.gtag('set','ads_data_redaction',!advertisingGranted);
    // The banner is in the server HTML, so visitors tap it before hydration;
    // React would then hydrate synchronously inside that tap (~1 s INP on
    // phones). Until the banner hydrates, record the choice here: same
    // cookies, hidden by the data-consent-preferences rule. On hydration the
    // banner reads the cookies and updates Google consent as for a returning
    // visitor.
    // React also hydrates synchronously on pointer/touch down, so those stop
    // here too (their default actions, and so the click, still happen).
    var consentButton=function(e){
      if(d.documentElement.getAttribute('data-consent-hydrated'))return null;
      return e.target&&e.target.closest&&e.target.closest('[data-consent-action]');
    };
    ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend'].forEach(function(type){
      d.addEventListener(type,function(e){if(consentButton(e))e.stopImmediatePropagation();},{capture:true,passive:true});
    });
    d.addEventListener('click',function(e){
      var root=d.documentElement;
      var button=consentButton(e);
      if(!button)return;
      e.preventDefault();
      e.stopImmediatePropagation();
      var choice=button.getAttribute('data-consent-action')==='all'?'granted':'denied';
      var tail='; Path=/; Max-Age=15552000; SameSite=Lax'+(w.location.protocol==='https:'?'; Secure':'');
      d.cookie='partson_analytics_consent='+choice+tail;
      d.cookie='partson_advertising_consent='+choice+tail;
      root.setAttribute('data-analytics-consent',choice);
      root.setAttribute('data-advertising-consent',choice);
      root.setAttribute('data-consent-preferences','complete');
    },true);
  })(window,document);
`;

const rootDescription = trimSeoDescription(
  `PartsON — автозапчастини у Львові: великий асортимент, підбір за VIN, кодом чи артикулом, оригінали та аналоги, доставка по Україні.`
);
const rootSocialDescription = trimSeoDescription(
  `Автозапчастини у Львові — каталог PartsON з підбором за VIN, кодом та артикулом, великим асортиментом і доставкою по Україні.`
);

export const metadata: Metadata = {
  metadataBase: siteUrlObject,
  title: {
    default: "PartsON - Магазин автозапчастин",
    template: "%s | PartsON",
  },
  description: rootDescription,
  applicationName: "PartsON",
  category: "auto parts",
  keywords: [
    "автозапчастини",
    "автозапчастини львів",
    "каталог автозапчастин",
    "магазин запчастин",
    "магазин автозапчастин перфецького",
    "доставка автозапчастин львів",
    "купити запчастини",
    "виробники автозапчастин",
    "PartsON",
  ],
  // No site-wide canonical: every segment inherits it, so a page without its
  // own canonical (404s, new routes) would declare itself a copy of "/".
  // Pages set their canonical through buildPageMetadata.
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-video-preview": -1,
      "max-snippet": -1,
    },
  },
  verification: {
    google: process.env.GOOGLE_SITE_VERIFICATION || undefined,
    other: {
      // Meta Business portfolio "PartsOn": domain verification for partson.shop.
      "facebook-domain-verification": "wr43uee305igwdfth4zfbfwes9vt2n",
    },
  },
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon-partson-v3-48.png", type: "image/png", sizes: "48x48" },
      { url: "/favicon-partson-v3-192.png", type: "image/png", sizes: "192x192" },
      { url: "/favicon-partson-v3-512.png", type: "image/png", sizes: "512x512" },
    ],
    shortcut: [{ url: "/favicon-partson-v3.ico", type: "image/x-icon" }],
    apple: [{ url: "/apple-touch-partson-v3.png", type: "image/png", sizes: "180x180" }],
  },
  openGraph: {
    type: "website",
    locale: "uk_UA",
    url: siteUrl,
    siteName: "PartsON",
    title: "PartsON - Магазин автозапчастин",
    description: rootSocialDescription,
    images: [
      {
        url: "/opengraph-partson-v4.jpg",
        width: 1200,
        height: 630,
        alt: "PartsON - автозапчастини",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "PartsON - Магазин автозапчастин",
    description: rootSocialDescription,
    images: [{ url: "/opengraph-partson-v4.jpg", width: 1200, height: 630, alt: "PartsON - автозапчастини" }],
  },
};

const websiteJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  "@id": `${siteUrl}#website`,
  name: "PartsON",
  url: siteUrl,
  inLanguage: "uk-UA",
  description:
    "PartsON — каталог автозапчастин із пошуком за назвою, артикулом, кодом, виробником і автомобілем.",
  publisher: { "@id": organizationId },
  hasPart: [
    {
      "@type": "CollectionPage",
      name: "Каталог автозапчастин",
      url: `${siteUrl}/katalog`,
    },
    {
      "@type": "CollectionPage",
      name: "Групи автозапчастин",
      url: `${siteUrl}/groups`,
    },
    {
      "@type": "CollectionPage",
      name: "Виробники автозапчастин",
      url: `${siteUrl}/manufacturers`,
    },
    {
      "@type": "CollectionPage",
      name: "Підбір за автомобілем",
      url: `${siteUrl}/auto`,
    },
  ],
  potentialAction: {
    "@type": "SearchAction",
    target: {
      "@type": "EntryPoint",
      urlTemplate: `${siteUrl}/katalog?search={search_term_string}`,
    },
    "query-input": "required name=search_term_string",
  },
};


const organizationJsonLd = {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": organizationId,
  additionalType: "https://schema.org/AutoPartsStore",
  name: "PartsON",
  url: siteUrl,
  logo: {
    "@type": "ImageObject",
    url: `${organizationLogoUrl}`,
    width: 600,
    height: 600,
  },
  // No `image`: on every page it offered the PartsON logo as the picture of
  // product and car pages. `logo` above is what Google uses for the brand.
  sameAs: sameAsLinks.length > 0 ? sameAsLinks : undefined,
  description:
    "Інтернет-магазин автозапчастин PartsON з каталогом, підбором деталей та доставкою по Україні.",
  areaServed: {
    "@type": "Country",
    name: "Україна",
  },
  knowsAbout: [
    "автозапчастини",
    "підбір запчастин за VIN",
    "пошук запчастин за артикулом",
    "оригінальні запчастини та аналоги",
    "доставка автозапчастин по Україні",
  ],
  email: "romaniukbboogg@gmail.com",
  telephone: "+380634211851",
  address: {
    "@type": "PostalAddress",
    streetAddress: "вул. Перфецького, 8",
    addressLocality: "Львів",
    addressRegion: "Львівська область",
    postalCode: "79000",
    addressCountry: "UA",
  },
  openingHoursSpecification: [
    {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
      opens: "08:00",
      closes: "19:00",
    },
    {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: ["Saturday"],
      opens: "08:00",
      closes: "18:00",
    },
    {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: ["Sunday"],
      opens: "08:00",
      closes: "16:00",
    },
  ],
  contactPoint: [
    {
      "@type": "ContactPoint",
      contactType: "customer support",
      telephone: "+380634211851",
      email: "romaniukbboogg@gmail.com",
      availableLanguage: ["uk", "ru"],
    },
  ],
};

const localBusinessJsonLd = {
  "@context": "https://schema.org",
  "@type": "AutoPartsStore",
  "@id": localBusinessId,
  name: "PartsON",
  url: siteUrl,
  // Store photos only on the homepage (app/lib/store-photos-jsonld.ts):
  // here they were attached to every product page.
  logo: `${organizationLogoUrl}`,
  description:
    "Магазин автозапчастин у Львові на вул. Перфецького, 8: підбір деталей за VIN та артикулом, оригінали й аналоги, самовивіз і доставка по Україні.",
  priceRange: "$$",
  currenciesAccepted: "UAH",
  paymentAccepted: "Готівка, банківська картка, післяплата, безготівковий розрахунок",
  hasMap: STORE_GOOGLE_MAPS_URL,
  // The shop serves Lviv in person (pickup) and the whole country by post.
  areaServed: [
    { "@type": "City", name: "Львів" },
    { "@type": "AdministrativeArea", name: "Львівська область" },
    { "@type": "Country", name: "Україна" },
  ],
  telephone: "+380634211851",
  email: "romaniukbboogg@gmail.com",
  parentOrganization: { "@id": organizationId },
  sameAs: sameAsLinks.length > 0 ? sameAsLinks : undefined,
  address: {
    "@type": "PostalAddress",
    streetAddress: "вул. Перфецького, 8",
    addressLocality: "Львів",
    addressRegion: "Львівська область",
    postalCode: "79000",
    addressCountry: "UA",
  },
  geo:
    storeLatitude != null && storeLongitude != null
      ? {
          "@type": "GeoCoordinates",
          latitude: storeLatitude,
          longitude: storeLongitude,
        }
      : undefined,
  openingHoursSpecification: [
    {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
      opens: "08:00",
      closes: "19:00",
    },
    {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: ["Saturday"],
      opens: "08:00",
      closes: "18:00",
    },
    {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: ["Sunday"],
      opens: "08:00",
      closes: "16:00",
    },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const globalStylesheetHref = resolveGlobalStylesheetHref();

  return (
    <html lang="uk" data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        {AI_DISCOVERY_LINKS.map((link) => (
          <link key={link.href} rel={link.rel} href={link.href} type="text/plain" title={link.title} />
        ))}
        <meta name="partson-deferred-css" content={resolveDeferredStylesheetHref() ?? undefined} />
        <style id="partson-font-faces" dangerouslySetInnerHTML={{ __html: FONT_FACE_CSS }} />
        {/* Global stylesheet loader. Pages that load their own critical
            CSS (the homepage — see app/lib/critical-css.ts; React hoists that
            <link> above this script) get the full stylesheet without
            blocking first paint: media="print" keeps it out of the render-
            blocking set, onload switches it on. Every other page gets the
            same plain parser-inserted, render-blocking <link> as before
            (document.write keeps it parser-inserted — a DOM-appended
            media="all" link would block anyway but racily, the FOUC risk the
            earlier async attempt ran into). Window/admin styles load
            separately on intent, outside the storefront stylesheet. */}
        <script
          dangerouslySetInnerHTML={{
            __html: buildStylesheetLoaderScript(globalStylesheetHref, resolveHomeStylesheetHref()),
          }}
        />
        <script dangerouslySetInnerHTML={{ __html: partnerPriceHintBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: adminLayoutHintBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: telegramWebAppBootstrap }} />
        {/* A JSX <link> here makes React hoist an unconditional preload,
            competing with the critical stylesheet even when JS is enabled. */}
        <noscript dangerouslySetInnerHTML={{ __html: `<link rel="stylesheet" href="${globalStylesheetHref}">` }} />
        <link
          rel="preload"
          href="/fonts/exo2-ui-v1.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        {/* Always rendered: it hides the consent banner before paint for
            returning visitors, and the banner mounts even with analytics off. */}
        <Script
          id="partson-analytics-consent-default"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: analyticsConsentBootstrap }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(websiteJsonLd) }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(organizationJsonLd) }}
        />
      </head>
      <body>
        <AnalyticsRuntime
          enabled={analyticsEnabled}
          mode={analyticsMode === "gtm" ? "gtm" : "gtag"}
          googleTagManagerId={googleTagManagerId}
          googleAnalyticsId={googleAnalyticsId}
          plerdySiteHash={plerdySiteHash}
          plerdySuid={plerdySuid}
        />
        <WebVitalsReporter />
        <div className="page-scale-root">
          <ClientWrapper>
            <RouteStylesheet href={globalStylesheetHref} />
            <LayoutHost>{children}</LayoutHost>
          </ClientWrapper>
          <DeferredFooter />
        </div>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(localBusinessJsonLd) }}
        />
      </body>
    </html>
  );
}
