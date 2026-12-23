import { directoryBackground, type DirectorySection } from "app/lib/directory-appearance";
import { formatCarModelName } from "app/lib/catalog-label-format";
import type { AutoModelPhoto } from "app/lib/auto-model-images/read";
import { SEO_LOGO_CARD_SIZE, SEO_LOGO_CARDS } from "app/generated/seo-logo-cards";

type PageImage = { url: string; alt: string; width?: number; height?: number };

const captions: Record<DirectorySection, string> = {
  auto: "Підбір автозапчастин за маркою та моделлю автомобіля",
  groups: "Категорії автозапчастин у каталозі PartsON",
  manufacturers: "Виробники автозапчастин у каталозі PartsON",
};

export function directorySeoImage(section: DirectorySection) {
  return { url: directoryBackground(section).src, width: 1920, height: 768, alt: captions[section] };
}

export function modelSeoImage(brand: string, model: string, photo?: AutoModelPhoto | null) {
  if (!photo) return null;
  return {
    url: photo.srcLarge,
    width: photo.width,
    height: photo.height,
    alt: `${brand} ${formatCarModelName(model)}`,
  };
}

// The raster card made from a logo file (scripts/generate-seo-logo-cards.mjs):
// what Google shows as a brand page's thumbnail. SVG logos and the
// /*/opengraph-image cards (closed to search bots) cannot serve as one.
const normalizeLogoPath = (logoPath: string) => {
  const slash = logoPath.lastIndexOf("/");
  const name = logoPath.slice(slash + 1);
  try {
    return `${logoPath.slice(0, slash + 1)}${encodeURIComponent(decodeURIComponent(name))}`;
  } catch {
    return logoPath;
  }
};

export function logoSeoImage(logoPath: string | null | undefined, alt: string): PageImage | null {
  if (!logoPath) return null;
  const url = SEO_LOGO_CARDS[normalizeLogoPath(logoPath)];
  return url ? { url, ...SEO_LOGO_CARD_SIZE, alt } : null;
}

// Preserve the directory's popularity order, even for numeric model names.
export function brandSeoImage(brand: string, models: { name: string }[], photos: Record<string, AutoModelPhoto>) {
  const first = models.find(({ name }) => photos[name]);
  return first ? modelSeoImage(brand, first.name, photos[first.name]) : null;
}

export function primaryPageImage(siteUrl: string, image?: PageImage | null) {
  if (!image) return undefined;
  const url = new URL(image.url, siteUrl).href;
  return {
    "@type": "ImageObject",
    url,
    contentUrl: url,
    width: image.width,
    height: image.height,
    caption: image.alt,
  };
}
