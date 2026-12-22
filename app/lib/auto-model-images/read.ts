import "server-only";

import { stat } from "node:fs/promises";
import { join } from "node:path";

import { buildAutoModelKey } from "app/lib/auto-model-keys";
import { getAutoModelImagesDir, readManifest, type AutoModelImageRecord } from "app/lib/auto-model-images/store";

/** What a card or a model header needs: two sizes and the credit line. */
export interface AutoModelPhoto {
  src: string;
  srcMedium?: string;
  srcLarge: string;
  width: number;
  height: number;
  version: string;
  credit: { author: string; license: string; licenseUrl?: string; pageUrl?: string } | null;
}

export const AUTO_MODEL_IMAGE_ROUTE = "/auto-model-images";

const toPhoto = (record: AutoModelImageRecord): AutoModelPhoto | null => {
  const current = record.current;
  if (record.status !== "published" || !current) return null;
  const small = current.variants["480"];
  const medium = current.variants["800"];
  const large = current.variants["1200"];
  if (!small?.file || !large?.file) return null;
  const { source } = current;
  return {
    src: `${AUTO_MODEL_IMAGE_ROUTE}/${small.file}`,
    ...(medium?.file ? { srcMedium: `${AUTO_MODEL_IMAGE_ROUTE}/${medium.file}` } : {}),
    srcLarge: `${AUTO_MODEL_IMAGE_ROUTE}/${large.file}`,
    width: large.width,
    height: large.height,
    version: current.id,
    credit: source.author || source.license
      ? { author: source.author ?? "", license: source.license ?? "", licenseUrl: source.licenseUrl, pageUrl: source.pageUrl }
      : null,
  };
};

// The manifest is re-read only when its file changes: one stat per render.
let cached: { mtimeMs: number; dir: string; photos: Map<string, AutoModelPhoto> } | null = null;

async function loadPhotos(): Promise<Map<string, AutoModelPhoto>> {
  const dir = getAutoModelImagesDir();
  const info = await stat(join(dir, "manifest.json")).catch(() => null);
  if (!info) return new Map();
  if (cached && cached.dir === dir && cached.mtimeMs === info.mtimeMs) return cached.photos;
  try {
    const manifest = await readManifest(dir);
    const photos = new Map<string, AutoModelPhoto>();
    for (const record of Object.values(manifest.records)) {
      const photo = toPhoto(record);
      if (photo) photos.set(record.key, photo);
    }
    cached = { mtimeMs: info.mtimeMs, dir, photos };
    return photos;
  } catch {
    // A broken manifest must never break the catalog: keep the last good one.
    return cached?.photos ?? new Map();
  }
}

/** Published photos of a make's models in one read, keyed by exact 1C model name. */
export async function getAutoModelPhotosForBrand(brand: string, models: string[]): Promise<Record<string, AutoModelPhoto>> {
  const photos = await loadPhotos();
  const result: Record<string, AutoModelPhoto> = {};
  for (const model of models) {
    const photo = photos.get(buildAutoModelKey(brand, model));
    if (photo) result[model] = photo;
  }
  return result;
}

export async function getAutoModelPhoto(brand: string, model: string): Promise<AutoModelPhoto | null> {
  return (await loadPhotos()).get(buildAutoModelKey(brand, model)) ?? null;
}

/** A single manifest lookup for the whole sitemap, with no per-model disk reads. */
export async function getAutoModelPhotoUrls(keys: Iterable<string>) {
  const photos = await loadPhotos();
  const urls = new Map<string, string>();
  for (const key of keys) {
    const photo = photos.get(key);
    if (photo) urls.set(key, photo.srcLarge);
  }
  return urls;
}
