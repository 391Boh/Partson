// Wikimedia Commons as the photo source: free licences that allow commercial
// use, processing and local storage (CC0, public domain, CC BY, CC BY-SA),
// no API key, and generation-level categories ("Mercedes-Benz W205 (2014)",
// "Volkswagen Golf VII (2016)") that tie a photo to one generation and tell
// the facelift apart. Only commons.wikimedia.org (API) and
// upload.wikimedia.org (files) are ever fetched.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ParsedAutoModelName } from "app/lib/auto-model-images/model-name";

const API = "https://commons.wikimedia.org/w/api.php";
const FILE_HOSTS = new Set(["upload.wikimedia.org", "thumb.wikimedia.org"]);
// Wikimedia asks automated clients for a descriptive agent with a contact URL.
const USER_AGENT = "PartsON-catalog-model-images/1.0 (https://partson.shop; catalog car photos)";

export interface CommonsClientOptions {
  cacheDir?: string;
  /** Pause between API calls; Wikimedia asks bots to stay serial and gentle. */
  delayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class CommonsClient {
  private lastCall = 0;
  constructor(private readonly options: CommonsClientOptions = {}) {}

  private async throttle() {
    const delay = this.options.delayMs ?? 250;
    const wait = this.lastCall + delay - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastCall = Date.now();
  }

  async api(params: Record<string, string | number>): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({ format: "json", formatversion: "2", maxlag: "5", ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
    const url = `${API}?${query}`;
    const cacheFile = this.options.cacheDir ? join(this.options.cacheDir, `${createHash("sha1").update(url).digest("hex")}.json`) : null;
    if (cacheFile) {
      const cached = await readFile(cacheFile, "utf8").catch(() => "");
      if (cached) return JSON.parse(cached);
    }
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      try {
        const response = await (this.options.fetchImpl ?? fetch)(url, {
          headers: { "user-agent": USER_AGENT, "api-user-agent": USER_AGENT },
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
        });
        if (response.status === 429 || response.status >= 500) throw new Error(`commons api ${response.status}`);
        const data = (await response.json()) as Record<string, unknown>;
        const error = data.error as { code?: string } | undefined;
        if (error?.code === "maxlag") throw new Error("commons maxlag");
        if (error) throw new Error(`commons api error ${error.code}`);
        if (cacheFile) {
          await mkdir(this.options.cacheDir!, { recursive: true });
          await writeFile(cacheFile, JSON.stringify(data));
        }
        return data;
      } catch (error) {
        if (attempt >= 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
      }
    }
  }

  /** Downloads a file; refuses anything not on Wikimedia's upload host. */
  async download(url: string, maxBytes = 15 * 1024 * 1024): Promise<Buffer> {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !FILE_HOSTS.has(parsed.hostname)) throw new Error(`refusing to fetch ${parsed.hostname}`);
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      try {
        const response = await (this.options.fetchImpl ?? fetch)(url, {
          headers: { "user-agent": USER_AGENT },
          redirect: "error",
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 60_000),
        });
        if (!response.ok) throw new Error(`download ${response.status}`);
        const length = Number(response.headers.get("content-length") || 0);
        if (length > maxBytes) throw new Error("file too large");
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > maxBytes) throw new Error("file too large");
        return buffer;
      } catch (error) {
        if (attempt >= 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
      }
    }
  }
}

// ── Licences ──
// Free licences that allow commercial use, modification and storage. GFDL
// alone, NC/ND variants and "fair use" files are never used.
export const isCommercialFreeLicense = (shortName: string | undefined) => {
  if (!shortName) return false;
  const value = shortName.trim();
  if (/\bNC\b|\bND\b|non-?commercial|no ?deriv|fair use|GFDL$/i.test(value)) return false;
  return /^(?:CC0|CC[- ]?Zero|Public domain|PD\b|PD-|CC BY(?:-SA)?(?: \d\.\d)?(?: [a-z]{2})?$|Attribution(?:-ShareAlike)?)/i.test(value);
};

const stripHtml = (value: string | undefined) =>
  (value ?? "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, " ").trim();

// ── Matching ──
// 1C writes makes in capitals; Commons uses the maker's own spelling.
const BRAND_COMMONS_NAMES: Record<string, string[]> = {
  BMW: ["BMW"],
  DAF: ["DAF"],
  MAN: ["MAN"],
  RAM: ["Ram", "RAM"],
  SEAT: ["SEAT", "Seat"],
  KIA: ["Kia"],
  MINI: ["Mini", "MINI"],
  "MERCEDES-BENZ": ["Mercedes-Benz", "Mercedes-AMG", "Mercedes"],
  VOLKSWAGEN: ["Volkswagen", "VW"],
  CITROEN: ["Citroën", "Citroen"],
  SKODA: ["Škoda", "Skoda"],
  "LAND ROVER": ["Land Rover", "Range Rover"],
  LADA: ["Lada", "VAZ"],
  SSANGYONG: ["SsangYong"],
  "ROLLS-ROYCE": ["Rolls-Royce"],
  INFINITI: ["Infiniti"],
  CHEVROLET: ["Chevrolet"],
};

const titleCase = (value: string) =>
  value.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, lead: string, letter: string) => lead + letter.toUpperCase());

export const commonsBrandNames = (brand: string) => BRAND_COMMONS_NAMES[brand.toUpperCase()] ?? [titleCase(brand)];

/** Family name as Commons spells it ("3er" -> "3 Series", "C-klasse" -> "C-Class"). */
export const commonsFamilyName = (brand: string, base: string) => {
  let family = base.replace(/\bAMG\b/i, "").replace(/\s+/g, " ").trim();
  if (brand.toUpperCase() === "BMW") family = family.replace(/^(\d)er\b/, "$1 Series");
  family = family.replace(/-klasse\b/i, "-Class").replace(/\bklasse\b/i, "Class");
  return family;
};

const WORD = (value: string) => new RegExp(`(?:^|[^A-Za-z0-9])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^A-Za-z0-9])`, "i");
const ESC = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
/** "SEAT Leon Mk2": Commons' Mk number for the 1C roman numeral. */
const mkPattern = (roman: string | null) => (roman && ROMAN[roman] ? new RegExp(`\\bMk\\.?\\s?${ROMAN[roman]}\\b`, "i") : null);
/** Model year a file or category name starts with or carries ("2012 Kia Rio …"). */
const nameYear = (title: string) => {
  const match = /\b(19[5-9]\d|20[0-3]\d)\b/.exec(title.replace(/^(?:File|Category):/, "").replace(/_/g, " "));
  return match ? Number(match[1]) : null;
};
const chassisPattern = (code: string) => (/x$/i.test(code) ? new RegExp(`(?:^|[^A-Za-z0-9])${code.slice(0, -1)}\\d(?:$|[^A-Za-z0-9])`, "i") : WORD(code));

// Category or file words that rule a photo out.
const BAD_CONTEXT = /\b(?:interior|interieur|innenraum|innen|cockpit|dashboard|engine|motor(?:raum)?|trunk|kofferraum|boot|seat|seats|wheel|wheels|rim|rims|badge|emblem|logo|light|lights|lamp|lamps|headlight|taillight|detail|details|rear|heck|back|hinten|side|seiten|profile|top view|police|polizei|politie|taxi|ambulance|fire|feuerwehr|military|crash|accident|wreck|rally|racing|race|racecar|dtm|gt3|gt4|lms|motorsport|endurance|n[uü]rburgring|nordschleife|24h|vln|nls|tuning|tuned|modified|stance|concept|prototype|model car|scale model|toy|lego|advert|brochure|museum exhibit|limousine stretch|hearse|camper|wedding|mirror|key|steering|gear|grille|bonnet|hood|door|roof|underside|chassis|cutaway|x-ray)\b/i;
const FRONT_WORDS = /\b(?:front|frontansicht|vorne|vorn|voorkant|front[- ]?(?:left|right|quarter|three-quarter)|3\/4|three[- ]quarter)\b/i;
const FACELIFT_WORDS = /\b(?:facelift|facelifted|lci|restyl\w*|fl|mopf|modellpflege|update)\b/i;
const QUALITY_CATEGORY = /^(?:Quality images|Featured pictures|Valued images)/i;

export interface CommonsCandidate {
  title: string;
  pageUrl: string;
  url: string;
  width: number;
  height: number;
  license: string;
  licenseUrl?: string;
  author: string;
  categories: string[];
  score: number;
  reasons: string[];
  /** Generation tie: high = chassis/generation and facelift state agree. */
  confidence: "high" | "medium" | "low";
}

export interface ModelQuery {
  brand: string;
  model: string;
  parsed: ParsedAutoModelName;
  yearFrom: number | null;
  yearTo: number | null;
  /** 1C lists no other generation of this family: the plain family category is this car. */
  singleGeneration?: boolean;
}

const yearInTitle = (title: string) => {
  const match = /\((?:[^)]*?)(\d{4})(?:[^)]*)\)/.exec(title) ?? /\b(19[5-9]\d|20[0-3]\d)\b/.exec(title);
  return match ? Number(match[1]) : null;
};

/** BAD_CONTEXT without the make's own name: "SEAT" is not a seat. */
const badContext = (brand: string, text: string) =>
  BAD_CONTEXT.test(commonsBrandNames(brand).reduce((rest, name) => rest.replace(WORD(name), " "), text));

interface ScoredCategory { title: string; score: number; reasons: string[]; generationTie: boolean; years?: [number, number] }

function scoreCategory(query: ModelQuery, title: string): ScoredCategory | null {
  const name = title.replace(/^Category:/, "");
  const brands = commonsBrandNames(query.brand);
  if (!brands.some((brand) => name.toLowerCase().includes(brand.toLowerCase()))) return null;
  if (badContext(query.brand, name) || /\bin\b|\bat\b|\bby\b|\bon\b|photographed|models of|colou?r|\b(?:red|blue|white|black|silver|grey|gray|green|yellow|orange|brown|gold)\b/i.test(name)) return null;
  const { parsed } = query;
  const family = commonsFamilyName(query.brand, parsed.base);
  const reasons: string[] = [];
  let score = 0;
  let generationTie = false;

  const chassisHits = parsed.chassis.filter((code) => chassisPattern(code).test(name));
  if (chassisHits.length) {
    score += 6;
    generationTie = true;
    reasons.push(`chassis ${chassisHits.join("/")}`);
  }
  const familyHit = family && WORD(family).test(name);
  if (familyHit) {
    score += 3;
    reasons.push(`family ${family}`);
  }
  const mk = mkPattern(parsed.generationRoman);
  if (parsed.generationRoman && (WORD(parsed.generationRoman).test(name) || mk?.test(name))) {
    if (familyHit) {
      score += 4;
      generationTie = true;
      reasons.push(`generation ${parsed.generationRoman}`);
    }
  } else if (familyHit && !chassisHits.length) {
    // Family category without generation: another generation's roman numeral
    // in the name means a different car.
    if (/\b(?:I{1,3}|IV|V|VI{1,3}|IX|X|Mk\s?\d|B\d|C\d|D\d|E\d{2,3}|F\d{2}|G\d{2}|W\d{3})\b/.test(name.replace(family, ""))) return null;
  }
  // AMG / sub-model words that the 1C label doesn't have make it another car.
  const isAmg = /\bAMG\b/i.test(parsed.base);
  if (!isAmg && /\bAMG\b|\bMaybach\b|\bBrabus\b|\bAlpina\b/i.test(name) && !/\bAMG\b/i.test(family)) score -= 6;
  if (isAmg && /\bAMG\b/i.test(name)) score += 3;

  const year = yearInTitle(name);
  if (year && query.yearFrom) {
    const delta = Math.abs(year - query.yearFrom);
    if (delta <= 1) {
      score += 4;
      reasons.push(`year ${year}`);
      if (generationTie) generationTie = true;
    } else if (parsed.facelift && year < query.yearFrom) {
      score -= 5; // the pre-facelift car
    } else if (!parsed.facelift && query.yearTo && year > query.yearTo) {
      score -= 6;
    } else if (!parsed.facelift && year > query.yearFrom + 1) {
      score -= 4; // likely the facelift
    }
  }
  if (FACELIFT_WORDS.test(name)) score += parsed.facelift ? 3 : -4;
  if (!chassisHits.length && !familyHit) return null;
  // "Alfa Romeo 147": a family with one generation has no generation category.
  const exactFamily = brands.some((brand) => name.toLowerCase() === `${brand} ${family}`.toLowerCase());
  if (exactFamily && query.singleGeneration && !chassisHits.length) {
    score += 3;
    generationTie = true;
    reasons.push("single-generation family");
  }
  return { title, score, reasons, generationTie };
}

function scoreFile(query: ModelQuery, file: { title: string; categories: string[]; width: number; height: number }, category: ScoredCategory) {
  const name = file.title.replace(/^File:/, "").replace(/\.[a-z]+$/i, "").replace(/_/g, " ");
  const reasons: string[] = [...category.reasons];
  let score = category.score;
  if (badContext(query.brand, name)) return null;
  // The file's own name names another generation of the family.
  const family = commonsFamilyName(query.brand, query.parsed.base);
  const romanInName = new RegExp(`${family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\(?\\s*(I{1,3}|IV|V|VI{1,3}|IX|X)\\b`, "i").exec(name);
  if (romanInName && query.parsed.generationRoman && romanInName[1].toUpperCase() !== query.parsed.generationRoman) return null;
  const codesInName = name.match(/\b(?:[BCDEFGW]\d{1,3}|[A-Z]\d{3})\b/g) ?? [];
  if (codesInName.length && query.parsed.chassis.length && !codesInName.some((code) => query.parsed.chassis.some((own) => chassisPattern(own).test(code)))) {
    // Every platform code in the name belongs to another car.
    if (codesInName.every((code) => /^[BCDEFGW]\d{1,3}$/.test(code))) return null;
  }
  // Sport sub-models are separate 1C models.
  const subModel = /\b(GTI|GTD|GTE|R32|RS ?\d?|AMG|S line|M Sport|M\d|Cupra|Clubsport|TCR|Alpina|Brabus)\b/.exec(name);
  if (subModel && !new RegExp(`\\b${subModel[1].split(" ")[0]}`, "i").test(query.parsed.base)) score -= 4;
  if (file.width < 1400 || file.width < file.height * 1.2) return null;
  if (FRONT_WORDS.test(name)) {
    score += 5;
    reasons.push("front view");
  } else {
    score -= 3;
  }
  if (file.categories.some((cat) => QUALITY_CATEGORY.test(cat))) {
    score += 3;
    reasons.push("quality image");
  }
  if (query.parsed.chassis.some((code) => chassisPattern(code).test(name))) score += 2;
  const facelifted = FACELIFT_WORDS.test(name) || file.categories.some((cat) => FACELIFT_WORDS.test(cat));
  if (facelifted && !query.parsed.facelift) score -= 5;
  if (query.parsed.facelift && facelifted) score += 2;
  if (file.width >= 2400) score += 1;
  return { score, reasons };
}

const CATEGORY_LIMIT = 4;
const FILES_PER_CATEGORY = 200;

// Platform codes Commons files these generations under, where the 1C label
// carries only the roman numeral or a code Commons doesn't use (W208 is
// filed as the C208 coupé and A208 cabriolet). Only generations whose code
// is unambiguous; the category still has to match it.
const GENERATION_CODES: Record<string, string[]> = {
  "AUDI::A1 I": ["8X"],
  "AUDI::A5 I": ["8T"],
  "AUDI::A7 I": ["4G", "C7"],
  "AUDI::A7 II": ["C8"],
  "AUDI::Q2 I": ["GA"],
  "AUDI::Q3 I": ["8U"],
  "AUDI::Q5 I": ["8R"],
  "AUDI::Q7 I": ["4L"],
  "AUDI::Q7 II": ["4M"],
  "AUDI::R8 I": ["42"],
  "AUDI::R8 II": ["4S"],
  "VOLKSWAGEN::Caddy II": ["9K"],
  "VOLKSWAGEN::Caddy III": ["2K"],
  "VOLKSWAGEN::Eos I": ["1F"],
  "VOLKSWAGEN::Fox I": ["5Z"],
  "VOLKSWAGEN::Golf Plus I": ["5M"],
  "VOLKSWAGEN::Amarok I": ["Mk1"],
  "MERCEDES-BENZ::CLK-klasse I": ["C208", "A208"],
  "MERCEDES-BENZ::CLK-klasse II": ["C209", "A209"],
  "BMW::Z3 I": ["E36/7"],
};

export const withCommonsGenerationCodes = (brand: string, parsed: ParsedAutoModelName): ParsedAutoModelName => {
  const extra = GENERATION_CODES[`${brand.toUpperCase()}::${parsed.base} ${parsed.generationRoman ?? ""}`.trim()];
  return extra ? { ...parsed, chassis: [...new Set([...parsed.chassis, ...extra])] } : parsed;
};

/**
 * Commons files Kia, SEAT, Lexus and Jeep generations under body codes
 * ("Kia Rio (JB)", "Lexus RX (XU30)") that the 1C roman numeral doesn't name.
 * Picks the code category whose file names mostly carry model years of this
 * 1C generation, so the code is matched by evidence rather than a lookup table.
 */
async function codeCategoryByYears(client: CommonsClient, query: ModelQuery, family: string): Promise<ScoredCategory | null> {
  if (!query.yearFrom || !family) return null;
  const from = query.yearFrom;
  const to = Math.max(query.yearTo ?? from + 6, from);
  const brands = commonsBrandNames(query.brand);
  const shape = new RegExp(`^Category:(?:${brands.map(ESC).join("|")})\\s+${ESC(family)}\\s+\\(([A-Z0-9]{2,5}(?:\\s*[/,]\\s*[A-Z0-9]{2,5})*)\\)$`, "i");
  const titles = new Set<string>();
  for (const brand of brands.slice(0, 2)) {
    const data = await client.api({ action: "query", list: "search", srsearch: `${brand} ${family}`, srnamespace: 14, srlimit: 30 });
    for (const result of ((data.query as { search?: { title: string }[] })?.search ?? [])) if (shape.test(result.title)) titles.add(result.title);
  }
  let best: { title: string; code: string; fit: number } | null = null;
  for (const title of titles) {
    const members = await client.api({ action: "query", list: "categorymembers", cmtitle: title, cmtype: "file|subcat", cmlimit: FILES_PER_CATEGORY });
    const years = ((members.query as { categorymembers?: { title: string }[] })?.categorymembers ?? []).map((member) => nameYear(member.title)).filter((year): year is number => Boolean(year));
    if (years.length < 4) continue;
    const fit = years.filter((year) => year >= from - 1 && year <= to + 1).length / years.length;
    if (fit >= 0.55 && (!best || fit > best.fit)) best = { title, code: shape.exec(title)![1], fit };
  }
  if (!best) return null;
  return { title: best.title, score: 10, generationTie: true, years: [from, to], reasons: [`code ${best.code} by model years ${from}–${to} (${Math.round(best.fit * 100)}% of files)`] };
}

export async function findCommonsCandidates(client: CommonsClient, input: ModelQuery, limit = 6): Promise<CommonsCandidate[]> {
  const query = { ...input, parsed: withCommonsGenerationCodes(input.brand, input.parsed) };
  const { parsed } = query;
  const family = commonsFamilyName(query.brand, parsed.base);
  const brand = commonsBrandNames(query.brand)[0];
  const searches = new Set<string>();
  for (const code of parsed.chassis.slice(0, 2)) {
    // "E9x" / "G2x": Commons names the first body ("E90", "G20").
    const searchable = code.replace(/x$/i, "0");
    searches.add(`${brand} ${family} ${searchable}`);
    searches.add(`${brand} ${searchable}`);
  }
  if (parsed.generationRoman) searches.add(`${brand} ${family} ${parsed.generationRoman}`);
  if (parsed.generationRoman && ROMAN[parsed.generationRoman]) searches.add(`${brand} ${family} Mk${ROMAN[parsed.generationRoman]}`);
  if (!parsed.chassis.length && (!parsed.generationRoman || query.singleGeneration)) searches.add(`${brand} ${family}`);

  const categories = new Map<string, ScoredCategory>();
  for (const search of searches) {
    const data = await client.api({ action: "query", list: "search", srsearch: search, srnamespace: 14, srlimit: 20 });
    const results = ((data.query as { search?: { title: string }[] })?.search ?? []);
    for (const result of results) {
      const scored = scoreCategory(query, result.title);
      if (scored && scored.score > 0) categories.set(result.title, scored);
    }
  }
  const topCategories = [...categories.values()].sort((a, b) => b.score - a.score).slice(0, CATEGORY_LIMIT);
  if (!parsed.chassis.length && !topCategories.some((category) => category.generationTie)) {
    const coded = await codeCategoryByYears(client, query, family);
    if (coded) topCategories.splice(0, topCategories.length, coded); // untied family categories hold other generations
  }
  if (!topCategories.length) return [];

  // Files of each category and of its direct subcategories (body styles,
  // model years), scored with the category they came from.
  const files = new Map<string, ScoredCategory>();
  for (const category of topCategories) {
    const sources = [category];
    const subcats = await client.api({ action: "query", list: "categorymembers", cmtitle: category.title, cmtype: "subcat", cmlimit: 40 });
    for (const sub of ((subcats.query as { categorymembers?: { title: string }[] })?.categorymembers ?? [])) {
      const scored = scoreCategory(query, sub.title);
      if (!scored) continue;
      // A subcategory inherits the parent's tie unless it contradicts it.
      sources.push({ ...scored, score: Math.max(scored.score, category.score - 1), generationTie: category.generationTie || scored.generationTie, reasons: category.reasons, years: category.years });
    }
    for (const source of sources.slice(0, 8)) {
      const members = await client.api({ action: "query", list: "categorymembers", cmtitle: source.title, cmtype: "file", cmlimit: FILES_PER_CATEGORY });
      for (const member of ((members.query as { categorymembers?: { title: string }[] })?.categorymembers ?? [])) {
        if (!/\.(?:jpe?g|png|webp)$/i.test(member.title)) continue;
        if (badContext(query.brand, member.title.replace(/_/g, " "))) continue;
        // A code category matched by years: its files of other years are the other 1C generation (facelift or predecessor).
        const year = source.years ? nameYear(member.title) : null;
        if (source.years && year && (year < source.years[0] - 1 || year > source.years[1] + 1)) continue;
        const previous = files.get(member.title);
        if (!previous || previous.score < source.score) files.set(member.title, source);
      }
    }
  }

  // Name pre-filter, then image info for the most promising files.
  const prelim = [...files.entries()]
    .map(([title, category]) => ({ title, category, front: FRONT_WORDS.test(title.replace(/_/g, " ")) }))
    .sort((a, b) => Number(b.front) - Number(a.front) || b.category.score - a.category.score)
    .slice(0, 50);

  const candidates: CommonsCandidate[] = [];
  for (let i = 0; i < prelim.length; i += 25) {
    const batch = prelim.slice(i, i + 25);
    const info = await client.api({
      action: "query",
      titles: batch.map((entry) => entry.title).join("|"),
      prop: "imageinfo|categories",
      iiprop: "url|size|mime|extmetadata",
      iiurlwidth: 1920,
      iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist|Credit|Restrictions|AttributionRequired",
      cllimit: "max",
      clshow: "!hidden",
    });
    const pages = ((info.query as { pages?: Array<Record<string, unknown>> })?.pages ?? []);
    for (const page of pages) {
      const entry = batch.find((item) => item.title === page.title);
      const imageinfo = (page.imageinfo as Array<Record<string, unknown>> | undefined)?.[0];
      if (!entry || !imageinfo) continue;
      const meta = (imageinfo.extmetadata ?? {}) as Record<string, { value?: string }>;
      const license = stripHtml(meta.LicenseShortName?.value);
      if (!isCommercialFreeLicense(license)) continue;
      if (/watermark/i.test(String(page.title))) continue;
      const categoriesOfFile = ((page.categories as { title: string }[] | undefined) ?? []).map((c) => c.title.replace(/^Category:/, ""));
      const width = Number(imageinfo.width) || 0;
      const height = Number(imageinfo.height) || 0;
      const scored = scoreFile(query, { title: String(page.title), categories: categoriesOfFile, width, height }, entry.category);
      if (!scored) continue;
      const url = String(imageinfo.thumburl || imageinfo.url || "");
      const faceliftAgrees = (() => {
        const text = `${page.title} ${categoriesOfFile.join(" ")}`;
        const flagged = FACELIFT_WORDS.test(text);
        const year = yearInTitle(entry.category.title.replace(/^Category:/, ""));
        if (query.parsed.facelift) return flagged || Boolean(year && query.yearFrom && Math.abs(year - query.yearFrom) <= 1);
        return !flagged;
      })();
      const confidence = entry.category.generationTie && faceliftAgrees ? "high" : entry.category.generationTie ? "medium" : "low";
      candidates.push({
        title: String(page.title),
        pageUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(String(page.title).replace(/ /g, "_"))}`,
        url,
        width,
        height,
        license,
        licenseUrl: stripHtml(meta.LicenseUrl?.value) || undefined,
        author: stripHtml(meta.Artist?.value) || stripHtml(meta.Credit?.value) || "Wikimedia Commons",
        categories: categoriesOfFile,
        score: scored.score,
        reasons: scored.reasons,
        confidence,
      });
    }
  }
  return candidates.sort((a, b) => (b.confidence === "high" ? 1 : 0) - (a.confidence === "high" ? 1 : 0) || b.score - a.score).slice(0, limit);
}
