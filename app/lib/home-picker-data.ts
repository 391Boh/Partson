import "server-only";

import { unstable_cache } from "next/cache";

import { getFullManufacturersDirectoryData } from "app/lib/manufacturers-directory-data";
import { getProductTreeNodesUncached, type ProductTreeNode } from "app/lib/product-tree";

export type HomeSyncedBrand = {
  name: string;
  logo: string | null;
  description: string;
  productCount: number;
  groupsCount: number;
};

export type HomePickerData = {
  productTree: ProductTreeNode[] | null;
  syncedBrands: HomeSyncedBrand[] | null;
};

// The homepage renders its category and maker pickers on the server so they
// arrive in the HTML. Only what the tiles show travels with the page (about
// 25 KB for 280 makers): the long maker descriptions stay out, the picker
// writes a short summary from the counts instead.
// Same wording as Brands.tsx uses when a maker has no description of its own.
const brandSummary = (label: string, productCount: number, groupsCount: number) => {
  const products = productCount > 0 ? `${productCount.toLocaleString("uk-UA")} товарних позицій` : "товари виробника";
  const groups = groupsCount > 0 ? `${groupsCount.toLocaleString("uk-UA")} груп` : "групи каталогу";
  return `${label} у PartsON: ${products}, ${groups} і швидкий перехід до каталогу бренду.`;
};

const loadProductTree = unstable_cache(
  async () => getProductTreeNodesUncached(),
  ["home-picker-product-tree-v1"],
  { revalidate: 1800, tags: ["product-tree"] }
);

const withTimeout = <T,>(promise: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([
    promise.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);

export async function getHomePickerData(): Promise<HomePickerData> {
  const [tree, makers] = await Promise.all([
    withTimeout(loadProductTree(), 9000),
    withTimeout(getFullManufacturersDirectoryData(), 9000),
  ]);
  const productTree = tree && tree.length > 0 ? tree : null;
  const syncedBrands = makers?.clientProducers?.length
    ? makers.clientProducers.map((item) => ({
        name: item.label,
        logo: item.logoPath,
        description: brandSummary(item.label, item.productCount, item.groupsCount),
        productCount: item.productCount,
        groupsCount: item.groupsCount,
      }))
    : null;
  return { productTree, syncedBrands };
}
