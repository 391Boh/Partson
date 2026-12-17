import "server-only";

import { unstable_cache } from "next/cache";

import { getFullManufacturersDirectoryData } from "app/lib/manufacturers-directory-data";
import { getProductTreeNodesUncached, type ProductTreeNode } from "app/lib/product-tree";
import type { HomeProducerRow } from "app/lib/producer-rows";

export type HomePickerData = {
  productTree: ProductTreeNode[] | null;
  syncedBrands: HomeProducerRow[] | null;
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
    ? makers.clientProducers.map<HomeProducerRow>((item) => [
        item.label, item.logoPath, item.productCount, item.groupsCount,
      ])
    : null;
  return { productTree, syncedBrands };
}
