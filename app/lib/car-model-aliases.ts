/**
 * Market names of car generations, the way people in Ukraine search them:
 * "octavia a7", "camry 70", "qashqai j11", "sportage ql". 1C names the
 * generations with Roman numerals ("Octavia III"), which nobody types.
 *
 * Only well-known, unambiguous generation codes are listed. The URL and the
 * 1C key stay as they are; this is display/SEO text only. Restyled versions
 * ("Octavia III Рестайлінг") keep the generation's code.
 */

type AliasRule = { brand: string; pattern: RegExp; alias: (match: RegExpMatchArray) => string };

const byGeneration =
  (codes: Record<string, string>) =>
  (match: RegExpMatchArray): string =>
    codes[match[1]] ?? "";

const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };

const RULES: AliasRule[] = [
  { brand: "skoda", pattern: /^Octavia (I|II|III|IV)(?=\s|$)/u, alias: byGeneration({ I: "A4", II: "A5", III: "A7", IV: "A8" }) },
  { brand: "skoda", pattern: /^Superb (II|III)(?=\s|$)/u, alias: byGeneration({ II: "B6", III: "B8" }) },
  // "Camry VIII XV70", "Camry V40" → "Camry 70", "Camry 40".
  { brand: "toyota", pattern: /^Camry\b(?!\s+Solara).*?\bX?V([1-9])0\b/u, alias: (match) => `Camry ${match[1]}0` },
  { brand: "nissan", pattern: /^Qashqai (I|II|III)(?=\s|$)/u, alias: byGeneration({ I: "J10", II: "J11", III: "J12" }) },
  { brand: "nissan", pattern: /^X-Trail (I|II|III)(?=\s|$)/u, alias: byGeneration({ I: "T30", II: "T31", III: "T32" }) },
  { brand: "hyundai", pattern: /^Tucson (I|II|III|IV)(?=\s|$)/u, alias: byGeneration({ I: "JM", II: "ix35", III: "TL", IV: "NX4" }) },
  { brand: "kia", pattern: /^Sportage (II|III|IV|V)(?=\s|$)/u, alias: byGeneration({ II: "KM", III: "SL", IV: "QL", V: "NQ5" }) },
  // BMW names a series' body family "E9x"/"F3x"; people search the sedan
  // code: "bmw e90", "bmw f30".
  { brand: "bmw", pattern: /^3er\b.*\b(E9x|F3x|G2x)(?=\s|$)/u, alias: byGeneration({ E9x: "E90", F3x: "F30", G2x: "G20" }) },
  { brand: "bmw", pattern: /^5er\b.*\b(E6x|F1x|G3x)(?=\s|$)/u, alias: byGeneration({ E6x: "E60", F1x: "F10", G3x: "G30" }) },
  // Generations people count in Arabic numerals: "golf 6", "megane 3".
  ...[
    ["volkswagen", "Golf"], ["volkswagen", "Polo"], ["volkswagen", "Jetta"], ["volkswagen", "Touran"],
    ["renault", "Megane"], ["renault", "Clio"], ["renault", "Laguna"], ["renault", "Scenic"], ["renault", "Kangoo"],
    ["ford", "Focus"], ["ford", "Fiesta"], ["ford", "Mondeo"],
    ["skoda", "Fabia"], ["toyota", "Corolla"],
  ].map(([brand, model]): AliasRule => ({
    brand,
    pattern: new RegExp(`^${model} (I|II|III|IV|V|VI|VII|VIII)(?=\\s|$)`, "u"),
    alias: (match) => `${model} ${ROMAN[match[1]]}`,
  })),
];

/** "A7" for SKODA "Octavia III", "" when no market name is known. */
export const getCarModelMarketAlias = (brand: string, displayModel: string): string => {
  const brandKey = (brand || "").trim().toLowerCase();
  const model = (displayModel || "").trim();
  for (const rule of RULES) {
    if (rule.brand !== brandKey) continue;
    const match = model.match(rule.pattern);
    if (match) return rule.alias(match);
  }
  return "";
};
