import { formatCatalogLabel } from "app/lib/catalog-label-format";
import { buildVisibleProductName } from "app/lib/product-url";

const normalizedGroup = (label: string) => label.trim().toLocaleLowerCase("uk-UA");
export const isAccessoriesCatalogGroup = (label: string) =>
  ["інше", "аксесуари"].includes(normalizedGroup(label));

// Display only: 1C filters and canonical paths retain the original label.
export const buildVisibleCatalogGroupName = (label: string) =>
  normalizedGroup(label) === "інше"
    ? "Автоаксесуари та інструмент"
    : formatCatalogLabel(buildVisibleProductName(label));
