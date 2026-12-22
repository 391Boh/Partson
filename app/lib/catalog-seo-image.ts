import "server-only";
import { cache } from "react";

import { getCategoryIconPath } from "app/lib/category-icons";
import { getGroupProductPreview } from "app/lib/group-product-image";
import { buildProductPhotoPath } from "app/lib/product-image-variant-path";
import { getAllProductSitemapSnapshotEntries, type ProductSitemapEntry } from "app/lib/product-sitemap";
import { buildVisibleProductName } from "app/lib/product-url";

const normalize = (value?: string) => (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
type Group = { categoryLabel: string; parentLabel?: string; itemLabel?: string };

// One local snapshot pass for an entire sitemap. Keep the full hierarchy:
// two different groups can both contain a leaf called "Інше".
export const getCatalogPhotos = cache(async () => {
  const manufacturers = new Map<string, ProductSitemapEntry>();
  const groups = new Map<string, ProductSitemapEntry>();
  const entries = await getAllProductSitemapSnapshotEntries().catch(() => []);
  // A catalog page also lists order-only products. Prefer an available
  // example, keeping the first photographed item when the whole range is on order.
  const choose = (map: Map<string, ProductSitemapEntry>, key: string, entry: ProductSitemapEntry) => {
    const previous = map.get(key);
    if (!previous || (previous.quantity <= 0 && entry.quantity > 0)) map.set(key, entry);
  };
  for (const entry of entries) {
    if (!entry.code || !entry.name || !entry.hasPhoto) continue;
    const maker = normalize(entry.producer);
    if (maker) choose(manufacturers, maker, entry);
    const category = normalize(entry.category);
    const group = normalize(entry.group);
    const levels = [category, group !== category ? group : "", normalize(entry.subGroup)].filter(Boolean);
    for (let depth = 1; depth <= levels.length; depth++) {
      const key = levels.slice(0, depth).join("::");
      choose(groups, key, entry);
    }
  }

  const photo = (entry?: ProductSitemapEntry) => entry?.name
    ? { url: buildProductPhotoPath(entry), alt: buildVisibleProductName(entry.name) }
    : null;

  return {
    manufacturer: (label: string) => photo(manufacturers.get(normalize(label))),
    group: (options: Group) => {
      const category = normalize(options.categoryLabel);
      const parent = normalize(options.parentLabel);
      const key = [category, parent !== category ? parent : "", normalize(options.itemLabel)].filter(Boolean).join("::");
      return photo(groups.get(key)) ?? getGroupProductPreview(options) ?? {
        url: getCategoryIconPath(options.categoryLabel),
        alt: options.itemLabel || options.categoryLabel,
      };
    },
  };
});
