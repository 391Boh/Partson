// Merchant and Product JSON-LD must agree. Neither the shop name nor an
// internal product code establishes the identity of the manufacturer.
export function productBrand(value?: string) {
  const name = value?.trim();
  return name && !/^(?:no[ _-]*brand|partson|без бренду|-)$/iu.test(name) ? name : undefined;
}

export function productMpn(article?: string, code?: string) {
  const value = article?.trim();
  return value && value !== code?.trim() && !/^(?:-|n\/a)$/i.test(value) ? value : undefined;
}

// Accept only a supplied barcode. Never pad short codes or infer a GTIN from
// the article. A valid check digit alone does not establish ownership.
export function productGtin(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const input = value.trim();
  if (!/^\d[\d\s-]*\d$/.test(input)) return;
  const digits = input.replace(/[\s-]/g, "");
  if (!/^(?:\d{8}|\d{12,14})$/.test(digits) || /^(\d)\1+$/.test(digits)) return;
  // Compare the GS1 prefix without the packaging indicator (GTIN-14).
  const prefix = digits.length === 14 ? digits.slice(1) : digits.length === 12 ? "0" + digits : digits;
  if (/^(?:0[245]|2|9[89])/.test(prefix)) return;
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += Number(digits[i]) * ((digits.length - i) % 2 ? 1 : 3);
  }
  return sum % 10 === 0 ? digits : undefined;
}
