// Reads a 1C model label ("3er V E9x Рестайлинг", "C-klasse IV W205 Рестайли",
// "Golf GTI VII") into the parts a photo has to agree with: the family, the
// generation, the chassis codes and whether it is a facelift. 1C cuts labels
// at 25 characters, so a facelift can arrive as "… Рес", "… Ре" or "… Р".
// Pure module: shared by the import script, the admin API and tests.

export interface ParsedAutoModelName {
  raw: string;
  /** Family as 1C names it: "3er", "Golf GTI", "C-klasse AMG". */
  base: string;
  /** Roman generation turned into a number (VII -> 7); null when absent. */
  generation: number | null;
  generationRoman: string | null;
  /** Chassis / platform codes in label order, upper-cased: ["E87", "E81"]. */
  chassis: string[];
  /** 0 = original, 1 = first facelift, 2 = "Рестайлинг 2". */
  facelift: number;
  /** The label was cut by 1C and may have lost information. */
  truncated: boolean;
}

const ROMAN_VALUES: Record<string, number> = {
  I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12,
};

// "Рестайлинг", any 1C truncation of it down to a single "Р", optionally
// followed by the facelift number.
const FACELIFT_SUFFIX = /\s+(?:Рестайлинг|Рестайлин|Рестайли|Рестайл|Рестай|Реста|Рест|Рес|Ре|Р)(?:\s+(\d))?\s*$/u;
// Leftovers of a cut "(…, 1978-1988)" note.
const TRAILING_NOTE = /\s*,\s*\d{0,4}(?:\s*-\s*\d{0,4})?\)?\s*$/u;

// Chassis/platform codes as 1C writes them: E87, F20, G2x, W205, X253, C7,
// B8, 8P, 4K, T5, FY, GB, H247, Z223, CL203, 5G1, I01, i20.
const CHASSIS_TOKEN = /^(?:[A-Z]{1,2}\d{1,3}[A-Z]?|[A-Z]\d[xX]|\d[A-Z]\d?|[A-Z]{2}|[A-Z]\d{2}[xX]|Type\s?\d+)$/;
// Two-letter tokens that are words, not platform codes.
const NOT_CHASSIS = new Set(["GT", "RS", "SL", "CL", "TT", "UP", "ID", "AMG", "GTI", "GTD", "GTE", "R", "S", "M", "E", "X"]);

const collapse = (value: string) => value.replace(/\s+/g, " ").trim();

export const parseAutoModelName = (label: string): ParsedAutoModelName => {
  const raw = collapse(label);
  let rest = raw.replace(TRAILING_NOTE, "");
  const truncated = raw.length >= 25;

  let facelift = 0;
  const faceliftMatch = FACELIFT_SUFFIX.exec(rest);
  if (faceliftMatch) {
    facelift = faceliftMatch[1] ? Number(faceliftMatch[1]) : 1;
    rest = rest.slice(0, faceliftMatch.index);
  }

  const tokens = rest.split(" ").filter(Boolean);
  const baseTokens: string[] = [];
  const chassis: string[] = [];
  let generationRoman: string | null = null;

  // Everything before the roman generation is the family ("Golf R32 IV" is a
  // Golf R32, not a Golf with chassis R32).
  const romanIndex = tokens.findIndex((token, index) => index > 0 && Boolean(ROMAN_VALUES[token.replace(/[;,]+$/, "")]));

  tokens.forEach((token, index) => {
    const clean = token.replace(/[;,]+$/, "");
    if (romanIndex > 0 && index < romanIndex) {
      baseTokens.push(clean);
      return;
    }
    if (index === romanIndex) {
      generationRoman = clean;
      return;
    }
    // "F20-F21", "E60/E61", "W460; W461": several codes in one token.
    const parts = clean.split(/[/\-]/).filter(Boolean);
    const allCodes = index > 0 && parts.length > 0 && parts.every((part) => CHASSIS_TOKEN.test(part) && !NOT_CHASSIS.has(part.toUpperCase()));
    if (allCodes && (generationRoman || chassis.length > 0 || baseTokens.length > 0)) {
      for (const part of parts) chassis.push(part.toUpperCase().replace(/X$/, "x"));
      return;
    }
    if (generationRoman || chassis.length > 0) return; // trailing words after the codes ("Series", "Professio")
    baseTokens.push(clean);
  });

  // A model named only by its chassis ("W124", "W123").
  if (chassis.length === 0 && baseTokens.length === 1 && /^[A-Z]\d{3}$/.test(baseTokens[0])) {
    chassis.push(baseTokens[0]);
  }

  const romanValue: string | null = generationRoman;
  return {
    raw,
    base: baseTokens.join(" "),
    generation: romanValue ? ROMAN_VALUES[romanValue] : null,
    generationRoman: romanValue,
    chassis: [...new Set(chassis)],
    facelift,
    truncated,
  };
};

/** Same family, generation, chassis and facelift: the two labels name one car. */
export const sameAutoModelGeneration = (a: ParsedAutoModelName, b: ParsedAutoModelName) =>
  a.base.toLowerCase() === b.base.toLowerCase() &&
  a.generation === b.generation &&
  a.facelift === b.facelift &&
  a.chassis.join("/") === b.chassis.join("/");
