import "server-only";

import { cache } from "react";

import { fitmentMake, type AutoModelProductLink } from "app/lib/auto-directory-data";
import { buildGroupItemPath, buildGroupPath } from "app/lib/catalog-links";
import { splitProductFitmentLine } from "app/lib/product-fitment-format";
import { buildProductImagePath } from "app/lib/product-image-path";
import { getAllProductSitemapSnapshotEntries, type ProductSitemapEntry } from "app/lib/product-sitemap";
import { buildProductPath, buildVisibleProductName } from "app/lib/product-url";
import { buildPlainSeoSlug } from "app/lib/seo-slug";

export type AutoBrandPopularGroup = { label: string; section: string; href: string; count: number };

const clean = (value?: string) => (value || "").replace(/\s+/g, " ").trim();

// Products whose fitment line (first description line, saved at build) names
// the make — the same source as getPopularModelFamilies. Read once per
// render pass from the build snapshot, so a brand page needs no 1C call.
const entriesByMake = cache(async (): Promise<Map<string, ProductSitemapEntry[]>> => {
  const byMake = new Map<string, ProductSitemapEntry[]>();
  const entries = await getAllProductSitemapSnapshotEntries().catch(() => []);
  for (const entry of entries) {
    const fitment = entry.fitment ? splitProductFitmentLine(entry.fitment) : null;
    if (!fitment) continue;
    const makes = new Set(fitment.groups.map((group) => fitmentMake(group.brand)));
    for (const make of makes) {
      const list = byMake.get(make) ?? [];
      list.push(entry);
      byMake.set(make, list);
    }
  }
  return byMake;
});

const groupHref = (section: string, group: string) =>
  section && group && section.toLocaleLowerCase("uk-UA") !== group.toLocaleLowerCase("uk-UA")
    ? buildGroupItemPath(buildPlainSeoSlug(section), buildPlainSeoSlug(group))
    : buildGroupPath(group || section);

/**
 * The part groups with the most products that fit the make, for the brand
 * page: what people buy for it ("Амортизатор підвіски — 42 товари"), linked
 * to the group pages. [] when the build snapshot has no fitment for the make.
 */
export const getAutoBrandPopularGroups = cache(
  async (brand: string, limit = 12): Promise<AutoBrandPopularGroup[]> => {
    const entries = (await entriesByMake()).get(fitmentMake(brand)) ?? [];
    const counts = new Map<string, AutoBrandPopularGroup>();
    for (const entry of entries) {
      const section = clean(entry.category);
      const group = clean(entry.group) || section;
      if (!group) continue;
      const key = `${section}::${group}`;
      const current = counts.get(key);
      if (current) current.count += 1;
      else counts.set(key, { label: group, section, href: groupHref(section, group), count: 1 });
    }
    return [...counts.values()]
      .filter((item) => item.count >= 2)
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "uk"))
      .slice(0, limit);
  }
);

/**
 * In-stock, priced products with a photo that fit the make — direct links
 * from the brand page so its products are one click from a crawled hub.
 * Spread over groups (at most two per group) instead of twelve wiper blades.
 */
export const getAutoBrandFeaturedProducts = cache(
  async (brand: string, limit = 12): Promise<{ items: AutoModelProductLink[]; total: number }> => {
    const entries = (await entriesByMake()).get(fitmentMake(brand)) ?? [];
    const ranked = [...entries].sort(
      (a, b) =>
        Number(b.quantity > 0) - Number(a.quantity > 0) ||
        Number(Boolean(b.hasPhoto)) - Number(Boolean(a.hasPhoto)) ||
        Number((b.priceEuro ?? 0) > 0) - Number((a.priceEuro ?? 0) > 0) ||
        a.code.localeCompare(b.code)
    );
    const perGroup = new Map<string, number>();
    const items: AutoModelProductLink[] = [];
    for (const entry of ranked) {
      if (items.length >= limit) break;
      if (!entry.hasPhoto || !(entry.quantity > 0) || !((entry.priceEuro ?? 0) > 0)) continue;
      const groupKey = clean(entry.group) || clean(entry.category);
      const used = perGroup.get(groupKey) ?? 0;
      if (used >= 2) continue;
      perGroup.set(groupKey, used + 1);
      items.push({
        name: buildVisibleProductName(entry.name || ""),
        href: buildProductPath({
          code: entry.code,
          article: entry.article,
          name: entry.name,
          producer: entry.producer,
          group: entry.group,
          subGroup: entry.subGroup,
          category: entry.category,
        }),
        producer: clean(entry.producer),
        article: clean(entry.article),
        imageSrc: buildProductImagePath(entry.code, entry.article, { catalog: true }),
      });
    }
    return { items, total: entries.length };
  }
);
