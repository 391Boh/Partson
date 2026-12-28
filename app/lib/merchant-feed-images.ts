import { PRODUCT_IMAGE_FALLBACK_PATH } from "./product-image-constants";

const toAbsoluteImageUrl = (siteUrl: string, value: string) => {
  const url = (value || "").trim();
  if (url.startsWith("/") && !url.startsWith("//")) {
    return url.split("?")[0] === PRODUCT_IMAGE_FALLBACK_PATH ? "" : `${siteUrl}${url}`;
  }
  return /^https:\/\//i.test(url) ? url : "";
};

/**
 * Merchant Center needs a photo of this very product. The 1C photo
 * (ФайлКартинки, ЕстьФото) comes first; without it the product's own gallery
 * uploads (productGallery/{code}) are its photos too — the product page shows
 * and marks up the first of them as the primary image. Neither present: no
 * item, never a shared placeholder.
 */
export function resolveMerchantFeedImages(options: {
  siteUrl: string;
  hasCatalogPhoto: boolean;
  catalogPhotoPath: string;
  gallery?: readonly string[];
}): { imageLink: string; additionalImageLinks: string[] } | null {
  const gallery = [...new Set((options.gallery ?? []).map((url) => toAbsoluteImageUrl(options.siteUrl, url)).filter(Boolean))];
  const catalogPhoto = options.hasCatalogPhoto && options.catalogPhotoPath
    ? toAbsoluteImageUrl(options.siteUrl, options.catalogPhotoPath)
    : "";
  const images = catalogPhoto ? [catalogPhoto, ...gallery.filter((url) => url !== catalogPhoto)] : gallery;
  if (!images.length) return null;
  // Up to 10 additional images are accepted.
  return { imageLink: images[0], additionalImageLinks: images.slice(1, 11) };
}
