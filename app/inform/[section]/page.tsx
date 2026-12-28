import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { informationToc } from "../sections";
import InformationPageClient from "../InformationPageClient";
import {
  INFORMATION_UPDATED_AT,
  getInformationMetadata,
  getInformationPath,
  informationPageImage,
  getInformationSection,
  informationSections,
} from "../section-config";
import { CRITICAL_CSS_PRECEDENCE, resolveCriticalCssHref } from "app/lib/critical-css";
import { primaryPageImage } from "app/lib/directory-seo-image";
import { getSiteUrl } from "app/lib/site-url";
import { safeJsonLd } from "app/lib/safe-json-ld";

interface InformationSectionPageProps {
  params: Promise<{
    section: string;
  }>;
}

export const revalidate = 86400;
export const dynamicParams = false;

export function generateStaticParams() {
  return informationSections.map((section) => ({ section: section.key }));
}

export async function generateMetadata({
  params,
}: InformationSectionPageProps): Promise<Metadata> {
  const { section } = await params;
  const resolvedSection = getInformationSection(section);

  if (!resolvedSection) {
    return {};
  }

  return getInformationMetadata(resolvedSection.key);
}

export default async function InformationSectionPage({
  params,
}: InformationSectionPageProps) {
  const { section } = await params;
  const resolvedSection = getInformationSection(section);

  if (!resolvedSection) {
    notFound();
  }

  const siteUrl = getSiteUrl();
  const primaryImageOfPage = primaryPageImage(siteUrl, informationPageImage(resolvedSection.key));
  const url = siteUrl + getInformationPath(resolvedSection.key);
  const pageId = url + (resolvedSection.key === "about" ? "#about" : "#webpage");
  const breadcrumb = {
    "@type": "BreadcrumbList",
    "@id": url + "#breadcrumbs",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Головна", item: siteUrl },
      { "@type": "ListItem", position: 2, name: resolvedSection.title, item: url },
    ],
  };
  const store = { "@id": `${siteUrl}#local-business` };
  const page = {
    "@type": resolvedSection.key === "about" ? "AboutPage" : resolvedSection.key === "location" ? "ContactPage" : "WebPage",
    "@id": pageId,
    name: resolvedSection.seoTitle,
    headline: resolvedSection.pageHeading,
    publisher: { "@id": `${siteUrl}#organization` },
    description: resolvedSection.seoDescription,
    url,
    inLanguage: "uk-UA",
    primaryImageOfPage,
    dateModified: resolvedSection.updatedAt ?? INFORMATION_UPDATED_AT,
    isPartOf: { "@id": `${siteUrl}#website` },
    breadcrumb: { "@id": breadcrumb["@id"] },
    relatedLink: resolvedSection.related.map(key => siteUrl + getInformationPath(key)),
    hasPart: informationToc(resolvedSection.key).map(({ id, label }) =>
      id === "faq" ? { "@id": url + "#faq" } : {
        "@type": "WebPageElement", name: label, url: url + "#" + id,
      }
    ),
  };
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": url + "#faq",
    url: url + "#faq",
    name: `Часті запитання — ${resolvedSection.title}`,
    isPartOf: { "@id": pageId },
    inLanguage: "uk-UA",
    mainEntity: resolvedSection.faqs.map((faq, index) => ({
      "@id": `${url}#faq-${index + 1}`,
      url: `${url}#faq-${index + 1}`,
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.answer,
      },
    })),
  };
  const genericInformationSchema =
    resolvedSection.key !== "about" && resolvedSection.key !== "diagnostics"
      ? {
          "@context": "https://schema.org",
          "@graph": [
            breadcrumb,
            {
              ...page,
              ...(resolvedSection.key === "delivery" && { mainEntity: { "@id": url + "#delivery-service" } }),
              ...(resolvedSection.key === "location" && { mainEntity: store }),
              about: store,
            },
          ],
        }
      : null;
  const deliverySchema =
    resolvedSection.key === "delivery"
      ? {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "Service",
              "@id": `${siteUrl}/inform/delivery#delivery-service`,
              url,
              image: primaryImageOfPage,
              name: "Доставка автозапчастин у Львові та по Україні",
              serviceType: "Доставка автозапчастин",
              description:
                "Доставка автозапчастин PartsON у Львові, самовивіз з вул. Перфецького, 8 та відправлення у кожне місто України Новою Поштою, Укрпоштою або Meest.",
              provider: {
                "@type": "AutoPartsStore",
                "@id": `${siteUrl}#local-business`,
                name: "PartsON",
                url: siteUrl,
                telephone: "+380634211851",
                address: {
                  "@type": "PostalAddress",
                  streetAddress: "вул. Перфецького, 8",
                  addressLocality: "Львів",
                  addressCountry: "UA",
                },
              },
              areaServed: [
                { "@type": "City", name: "Львів" },
                { "@type": "City", name: "Київ" },
                { "@type": "City", name: "Харків" },
                { "@type": "City", name: "Одеса" },
                { "@type": "City", name: "Дніпро" },
                { "@type": "Country", name: "Україна" },
              ],
              availableChannel: [
                {
                  "@type": "ServiceChannel",
                  name: "Самовивіз у Львові",
                  serviceLocation: {
                    "@type": "Place",
                    name: "PartsON Львів",
                    address: {
                      "@type": "PostalAddress",
                      streetAddress: "вул. Перфецького, 8",
                      addressLocality: "Львів",
                      addressCountry: "UA",
                    },
                  },
                },
                {
                  "@type": "ServiceChannel",
                  name: "Відправлення перевізниками по Україні",
                },
              ],
            },
          ],
        }
      : null;
  const aboutSchema =
    resolvedSection.key === "about"
      ? {
          "@context": "https://schema.org",
          "@graph": [
            breadcrumb,
            {
              ...page,
              mainEntity: {
                "@type": "AutoPartsStore",
                "@id": `${siteUrl}#local-business`,
                name: "PartsON",
                url: siteUrl,
                image: `${siteUrl}/storefront/photos/partson-store-1.jpg`,
                logo: `${siteUrl}/google-logo-partson-v3.png`,
                telephone: "+380634211851",
                email: "romaniukbboogg@gmail.com",
                address: {
                  "@type": "PostalAddress",
                  streetAddress: "вул. Перфецького, 8",
                  addressLocality: "Львів",
                  addressCountry: "UA",
                },
                areaServed: [
                  {
                    "@type": "City",
                    name: "Львів",
                  },
                  {
                    "@type": "Country",
                    name: "Україна",
                  },
                ],
                makesOffer: [
                  {
                    "@type": "Offer",
                    itemOffered: {
                      "@type": "Service",
                      name: "Підбір автозапчастин за VIN, артикулом і кодом",
                    },
                  },
                  {
                    "@type": "Offer",
                    itemOffered: {
                      "@type": "Service",
                      name: "Оригінальні автозапчастини та перевірені аналоги",
                    },
                  },
                ],
              },
            },
          ],
        }
      : null;
  const diagnosticsSchema =
    resolvedSection.key === "diagnostics"
      ? {
          "@context": "https://schema.org",
          "@graph": [
            breadcrumb,
            {
              ...page,
              mainEntity: {
                "@id": `${siteUrl}/inform/diagnostics#computer-diagnostics`,
              },
            },
            {
              "@type": "Service",
              "@id": `${siteUrl}/inform/diagnostics#computer-diagnostics`,
              url,
              image: primaryImageOfPage,
              name: "Комп'ютерна діагностика авто у Львові",
              alternateName: [
                "OBD діагностика авто",
                "Автодіагностика Львів",
                "Діагностика Check Engine",
                "Діагностика електроніки авто",
              ],
              serviceType: "Комп'ютерна діагностика автомобіля",
              description:
                "Комп'ютерна OBD-II/EOBD діагностика авто у Львові: Check Engine, ECU, ABS, ESP, SRS Airbag, АКПП, розшифрування кодів помилок, перевірка перед купівлею, виїзна діагностика та підбір автозапчастин після перевірки.",
              areaServed: [
                {
                  "@type": "City",
                  name: "Львів",
                },
                {
                  "@type": "AdministrativeArea",
                  name: "Львівська область",
                },
              ],
              provider: {
                "@type": "AutoRepair",
                "@id": `${siteUrl}/inform/diagnostics#workshop`,
                parentOrganization: { "@id": `${siteUrl}#organization` },
                name: "PartsON",
                url: siteUrl,
                image: primaryImageOfPage,
                telephone: "+380934804261",
                address: {
                  "@type": "PostalAddress",
                  streetAddress: "вул. Перфецького, 8",
                  addressLocality: "Львів",
                  addressCountry: "UA",
                },
              },
              availableChannel: [
                {
                  "@type": "ServiceChannel",
                  name: "Запис телефоном",
                  servicePhone: {
                    "@type": "ContactPoint",
                    telephone: "+380934804261",
                    contactType: "customer support",
                    availableLanguage: ["uk", "uk-UA"],
                  },
                },
                {
                  "@type": "ServiceChannel",
                  name: "Запис через форму на сайті",
                  serviceUrl: `${siteUrl}/inform/diagnostics`,
                },
              ],
              serviceOutput: [
                "Зчитування кодів помилок",
                "Розшифрування несправностей",
                "Перевірка параметрів у реальному часі",
                "Рекомендації щодо ремонту і підбору запчастин",
              ],
              offers: {
                "@type": "Offer",
                url: `${siteUrl}/inform/diagnostics`,
                availability: "https://schema.org/InStock",
                priceSpecification: {
                  "@type": "PriceSpecification",
                  priceCurrency: "UAH",
                  description:
                    "Вартість діагностики узгоджується після уточнення авто та симптомів.",
                },
              },
            },
          ],
        }
      : null;

  // Info pages' own critical CSS (see app/lib/critical-css.ts): React hoists
  // this small render-blocking <link> into <head>, and the root layout's
  // loader then fetches the full site stylesheet without blocking first
  // paint. Without the file the full stylesheet stays render-blocking.
  const criticalCssHref = resolveCriticalCssHref("inform");

  return (
    <>
      {criticalCssHref ? (
        <link rel="stylesheet" href={criticalCssHref} precedence={CRITICAL_CSS_PRECEDENCE} />
      ) : null}
      {genericInformationSchema ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(genericInformationSchema) }}
        />
      ) : null}
      {deliverySchema ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(deliverySchema) }}
        />
      ) : null}
      {aboutSchema ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(aboutSchema) }}
        />
      ) : null}
      {diagnosticsSchema ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(diagnosticsSchema) }}
        />
      ) : null}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(faqSchema) }}
      />
      <InformationPageClient
        initialSectionKey={resolvedSection.key}
      />
    </>
  );
}
