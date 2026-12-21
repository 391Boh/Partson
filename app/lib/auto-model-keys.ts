// "BRAND::Exact 1C model name" — the one key for a car model across the
// verified-model snapshot, the breakdown cache and the model photo store.
// Always built from the canonical 1C names, never from a display label.
export const buildAutoModelKey = (brand: string, model: string) => `${brand}::${model}`;

export const splitAutoModelKey = (key: string) => {
  const index = key.indexOf("::");
  if (index <= 0) return null;
  const brand = key.slice(0, index);
  const model = key.slice(index + 2);
  return brand && model ? { brand, model } : null;
};
