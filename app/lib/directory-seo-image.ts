import { directoryBackground, type DirectorySection } from "app/lib/directory-appearance";
import { formatCarModelName } from "app/lib/catalog-label-format";
import type { AutoModelPhoto } from "app/lib/auto-model-images/read";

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
