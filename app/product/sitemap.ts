import { resolveMerchantFeedImages } from "app/lib/merchant-feed-images";
import type { MetadataRoute } from "next";
import { fetchConfirmedEuroRate } from "app/lib/catalog-server";

import { getMerchantGalleryImages } from "app/lib/google-merchant-feed";
import { buildProductPhotoPath } from "app/lib/product-image-variant-path";
import { buildProductPath } from "app/lib/product-url";
import {
  getPricedProductEntriesBySitemapId,
  getPricedProductSitemapIds,
} from "app/lib/product-sitemap";
import { getProductSitemapLastModified } from "app/lib/product-sitemap-lastmod";
import { getConfiguredSitemapLastModified } from "app/lib/sitemap-dates";
import { getSiteUrl } from "app/lib/site-url";

export const revalidate = 3600;

export async function generateSitemaps() {
  try {
    return await getPricedProductSitemapIds();
  } catch (error) {
    console.error("Failed to generate product sitemap ids", error);
    return [];
  }
}

function normalize(value?: string | null): string {
  return (value ?? "").trim();
}

// Next's metadata sitemap serializer writes image URLs verbatim, so escape
// query separators here to keep the generated image sitemap valid XML.
function escapeXmlUrl(value: string): string {
  return value.replace(/&/g, "&amp;");
}

// The extra photos uploaded to a product's gallery (Firestore). Read once for
// all sitemap chunks per revalidation instead of once per chunk.
let galleryImagesPromise: Promise<Map<string, string[]>> | null = null;
let galleryImagesLoadedAt = 0;
const GALLERY_IMAGES_TTL_MS = 30 * 60 * 1000;

const getGalleryImages = () => {
  if (!galleryImagesPromise || Date.now() - galleryImagesLoadedAt > GALLERY_IMAGES_TTL_MS) {
    galleryImagesLoadedAt = Date.now();
    galleryImagesPromise = getMerchantGalleryImages().catch(() => new Map<string, string[]>());
  }
  return galleryImagesPromise;
};

export default async function sitemap(props: {
  id: Promise<string | number>;
}): Promise<MetadataRoute.Sitemap> {
  const siteUrl = getSiteUrl();
  const id = String(await props.id);
  const lastModified = getConfiguredSitemapLastModified();

  let entries: Awaited<ReturnType<typeof getPricedProductEntriesBySitemapId>> = [];

  try {
    entries = await getPricedProductEntriesBySitemapId(id);
  } catch (error) {
    // Rethrow: an outage must not be cached as an empty file for an hour.
    // ISR keeps serving the last good version of this partition instead.
    console.error(`Failed to build product sitemap for id "${id}"`, error);
    throw error;
  }

  const [euroRate, galleryImages] = await Promise.all([
    fetchConfirmedEuroRate().catch(() => null),
    getGalleryImages(),
  ]);
  const productLastModified = await getProductSitemapLastModified(entries, { euroRate, galleryImages }).catch(() => new Map<string, string>());

  const items: MetadataRoute.Sitemap = entries
    .map((entry) => {
      const normalizedCode = normalize(entry.code);

      if (!normalizedCode) {
        return null;
      }

      const productInput = {
        code: normalizedCode,
        article: entry.article ?? undefined,
        name: entry.name ?? undefined,
        producer: entry.producer ?? undefined,
        group: entry.group ?? undefined,
        subGroup: entry.subGroup ?? undefined,
        category: entry.category ?? undefined,
      };
      const productPath = buildProductPath(productInput);
      // Same order as the page: the 1C photo, then the gallery ones; a
      // product whose only photos are its own gallery uploads lists those.
      const photos = resolveMerchantFeedImages({
        siteUrl,
        hasCatalogPhoto: entry.hasPhoto === true,
        catalogPhotoPath: buildProductPhotoPath(productInput),
        gallery: galleryImages.get(normalizedCode),
      });
      const productImages = photos
        ? [photos.imageLink, ...photos.additionalImageLinks].map(escapeXmlUrl)
        : undefined;

      return {
        url: `${siteUrl}${productPath}`,
        lastModified: productLastModified.get(normalizedCode) ?? lastModified,
        changeFrequency: "weekly" as const,
        priority: 0.65,
        images: productImages,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  return items;
}
