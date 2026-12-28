import { productBrand } from "app/lib/product-identifiers";
import { selectionTip } from "app/lib/catalog-seo-advice";
import { fixCatalogSpelling, formatCatalogLabel } from "app/lib/catalog-label-format";
import { splitProductFitmentLine, stripFitmentModelCodes, type ProductFitmentGroup } from "app/lib/product-fitment-format";
import { buildVisibleProductName } from "app/lib/product-url";
import { fitSeoTitle, trimSeoDescription } from "app/lib/seo-metadata";
import { getCatalogSelectionGuide } from "app/lib/catalog-selection-guide";
import { isAccessoriesCatalogGroup } from "app/lib/catalog-group-label";

const clean = (value?: string) => (value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const contains = (text: string, value: string) => {
  const escaped = escapeRegExp(value);
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(text);
};
// "KYB" next to "KYB335808" reads as a stutter in titles and snippets: a
// maker the article already starts with is left out (the article is what
// people search, and the maker stays in the specifications and Product schema).
// The same holds for a maker at the end of the article ("JPN" in
// "40F2013JPN").
const articleCarriesMaker = (article: string, maker: string) => {
  const code = article.toLocaleUpperCase("uk-UA").replace(/[^\p{L}\p{N}]/gu, "");
  const brand = maker.toLocaleUpperCase("uk-UA").replace(/[^\p{L}\p{N}]/gu, "");
  return brand.length >= 2 && code.length > brand.length && (code.startsWith(brand) || (brand.length >= 3 && code.endsWith(brand)));
};
// A maker the name already gives in its own words — in Cyrillic ("AREON" /
// "освіжувач АРЕОН") or by its leading word ("ALLOID BUILDING TOOLS" /
// "круг відрізний Alloid") — is not repeated in the title.
const LATIN_FOR_CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", ґ: "g", д: "d", е: "e", є: "ye", ж: "zh", з: "z", и: "y", і: "i", ї: "i", й: "y",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts",
  ч: "ch", ш: "sh", щ: "shch", ь: "", ю: "yu", я: "ya", "'": "", "’": "",
};
const latinWord = (word: string, hForG = false) => Array.from(word.toLocaleLowerCase("uk-UA"))
  .map(letter => (hForG && letter === "г" ? "h" : LATIN_FOR_CYRILLIC[letter] ?? letter)).join("");
const nameMentionsMaker = (name: string, maker: string) => {
  const first = maker.split(/\s+/u)[0];
  if (/^[A-Z]{3}$/iu.test(first) && contains(name, first)) return true;
  const brandWords = maker.toLocaleLowerCase("uk-UA").split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 4);
  if (!brandWords.length) return false;
  const words = name.toLocaleLowerCase("uk-UA").split(/[^\p{L}\p{N}'’]+/u).filter(Boolean);
  const spelled = new Set(words.flatMap(word => [word, latinWord(word), latinWord(word, true)]));
  return spelled.has(brandWords[0]) || (brandWords.length === 1 && spelled.has(brandWords[0].replace(/[^\p{L}\p{N}]/gu, "")));
};
const identityParts = (producer?: string, article?: string) => {
  const maker = productBrand(clean(producer)) || "";
  const code = clean(article);
  return [maker && code && articleCarriesMaker(code, maker) ? "" : maker, code];
};
// Only trim the label. Never cut a word or a dimension in half.
const short = (value: string, length: number) => {
  if (value.length <= length) return value;
  const boundary = value.lastIndexOf(" ", length);
  if (boundary <= 0) return value;
  return value.slice(0, boundary).replace(/[\s,;:/+–—-]+$/u, "")
    .replace(/\s+(?:і|та|з|із|зі|в|у|на|для|до|по|від)$/iu, "");
};

const missingIdentity = (label: string, producer?: string, article?: string) => {
  const [maker, code] = identityParts(producer, article);
  return [maker && !nameMentionsMaker(label, maker) ? maker : "", code]
    .filter(value => value && !contains(label, value));
};

type ProductIdentity = { productName?: string; producer?: string; article?: string; category?: string; group?: string; subGroup?: string };
type ProductDescriptionInput = ProductIdentity & {
  // The 1C description; its first line is the fitment list (see
  // product-fitment-format.ts).
  fitmentSource?: string;
};

// Google clips titles by width, ~60 Cyrillic characters on common layouts.
const SEO_TITLE_MAX_LENGTH = 60;

type ProductHeadingInput = { name: string; producer?: string; article?: string; fitmentSource?: string };
const headingParts = ({ name, producer, article, fitmentSource }: ProductHeadingInput) => {
  const label = fixCatalogSpelling(clean(buildVisibleProductName(name))) || "Автозапчастина";
  const [maker, code] = identityParts(producer, article);
  const kind = productKind(label);
  const tail = label.slice(kind.length).trim();
  const firstLine = clean((fitmentSource || "").split(/\r?\n/, 1)[0]);
  const groups = firstLine && splitProductFitmentLine(firstLine);
  // Keep technical measurements, viscosities and part numbers in the name.
  // Only replace a vehicle suffix when it matches the actual fitment.
  const words = nameWords(tail);
  const matches = (value: string) => Array.from(nameWords(value)).some(word => words.has(word));
  const cars: string[] = [];
  if (groups && kind) {
    for (const { brand, models } of groups.groups) {
      const model = models.find(matches) || (!tail || matches(brand) ? models[0] : "");
      if (!model) continue;
      const car = readableVehicle(brand + " " + model.replace(/\s*\([^)]*\)/g, "")).trim();
      if (!cars.includes(car)) cars.push(car);
      if (cars.length === 2) break;
    }
  }
  const namedVehicle = kind && /^[a-z]/i.test(tail) && /(?:^|\s)\d{2}-(?:\d{2})?$/.test(tail)
    ? nameVehicle(label, kind) : "";
  const vehicle = (!tail || namedVehicle) && cars.length ? cars.join(", ") : namedVehicle;
  const part = vehicle ? kind : label.replace(/\s+\d{2}-$/u, "");
  return { part, code, maker: maker && !contains(part, maker) && !nameMentionsMaker(part, maker) ? maker : "", vehicle };
};

// The product page shows the maker and the article in dedicated fields.
// Some 1C names include them too. Match complete tokens only, never a
// substring of a model, measurement or another part number.
export function buildProductSeoHeading(input: ProductHeadingInput) {
  const article = escapeRegExp(clean(input.article));
  const maker = escapeRegExp(clean(input.producer));
  let name = clean(input.name);
  if (article) {
    const identity = maker ? "(?:" + maker + "\\s+)?" + article : article;
    name = name.replace(new RegExp("(^|\\s)" + identity + "(?=\\s|$)", "giu"), " ").trim();
  }
  // A make inside a fitment such as "для Ford Focus" belongs to the name.
  if (maker) {
    name = name.replace(new RegExp("^" + maker + "(?=\\s|$)|\\s" + maker + "$", "giu"), "").trim();
  }
  name = name.replace(/^[—–-]\s+|\s+[—–-]$/gu, "").trim();
  const displayName = name || "Товар";
  const { part, vehicle } = headingParts({ name: displayName, fitmentSource: input.fitmentSource });
  return { main: part, detail: vehicle ? "для " + vehicle : "", displayName };
}

export function buildProductSeoTitle(input: ProductHeadingInput) {
  const { part: label, code, maker, vehicle } = headingParts(input);
  // Open-ended supplier dates like "08.82-" are not complete title text.
  const part = label.replace(/\s+(?:(?:0[1-9]|1[012])[./])?(?:\d{2}|(?:19|20)\d{2})-$/u, "")
    .replace(/(\b[A-Z]\d)-$/u, "$1")
    .replace(/[\s/]+$/u, "") || label;
  const article = code && !contains(part, code) ? code : "";
  const withHead = (makerShown: string) => {
    const identity = [article, makerShown].filter(Boolean).join(" ");
    return identity ? identity + " — " + lowerFirst(part) : part;
  };
  const cars = vehicle.replace(/\s*\(з \d{4}\)$/u, "");
  // Article, part and cars matter most in results; the maker (also in the
  // description and the Product schema) gives way before a whole car does.
  const heads = maker ? [withHead(maker), withHead("")] : [withHead("")];
  // All cars (with the year, then without), with the maker and then
  // without it; then the first car alone.
  for (const [tails, from] of [[[vehicle, cars], heads], [[cars.split(", ")[0]], heads]] as const) {
    for (const head of from) {
      for (const tail of tails) {
        if (!tail) continue;
        const title = head + " " + tail.replace(/\s+\d{2}-$/u, "").replace(/[\s/]+$/u, "");
        if (title.length <= SEO_TITLE_MAX_LENGTH) return title;
      }
    }
  }
  for (const head of heads) {
    if (head.length <= SEO_TITLE_MAX_LENGTH) {
      return head === heads[0] && head.length + " | PartsON".length <= SEO_TITLE_MAX_LENGTH ? head + " | PartsON" : head;
    }
  }
  // Still too long (a long supplier name): cut at a whole word, no "…".
  return fitSeoTitle(withHead(""), SEO_TITLE_MAX_LENGTH).replace(/[\s/]+$/u, "");
}

// The part itself, as people name it: the leading Ukrainian words of the 1C
// name before the vehicle/codes ("Диск гальмівний передній VIVARO TRAFIC
// 01-" → "Диск гальмівний передній"). Singular, unlike the group label.
const productKind = (name: string) => {
  const words: string[] = [];
  for (const word of name.split(" ")) {
    if (!/^[\p{Script=Cyrillic}][\p{Script=Cyrillic}'’.-]*$/u.test(word)) break;
    words.push(word);
  }
  return words.join(" ").replace(/[,.;:]+$/u, "");
};

// "NAVARA NP300" → "Navara NP300", "MERCEDES-BENZ" → "Mercedes-Benz";
// codes and short marks (BMW, II, W203, T5) stay as written.
const readableVehicleWord = (word: string) =>
  word.split("-").map(part =>
    /^(?:[A-Z]{4,}|RIO)$/.test(part) ? part[0] + part.slice(1).toLowerCase() : part
  ).join("-");
const readableVehicle = (text: string) => text.split(" ").map(readableVehicleWord).join(" ");

const FITMENT_BUDGET_TAIL = " та інших";
// "Nissan Primastar, Navara NP300; Opel Vivaro A; Renault Trafic II" within
// `budget` chars, whole models only. Makes come first: one model of each
// make, then the rest in order — a search for any of the makes should find
// it in the snippet.
//
// The cars the product name itself names go first: 1C lists makes
// alphabetically, so a "Комплект ГРМ T5 TOURAN GOLF PASSAT" snippet used to
// open with "Audi A1, A3…; Seat Alhambra" — not the cars searched for.
const nameWords = (name: string) =>
  new Set(name.toLocaleLowerCase("uk-UA").split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 2 && /\p{L}/u.test(word)));
const namedFirst = <T,>(items: T[], isNamed: (item: T) => boolean) =>
  [...items.filter(isNamed), ...items.filter(item => !isNamed(item))];

const fitmentList = (groups: ProductFitmentGroup[], budget: number, productName = "") => {
  const words = nameWords(productName);
  const isNamedModel = (model: string) => Array.from(nameWords(model)).some(word => words.has(word));
  const byBrand = new Map<string, string[]>();
  for (const group of groups) {
    const models = byBrand.get(group.brand) ?? [];
    // "Alpina B10 (E34), Alpina B10" names one car twice in a snippet.
    const bare = (model: string) => model.replace(/\s*\([^)]*\)/g, "").trim().toLocaleLowerCase("uk-UA");
    // Body codes in brackets ("A4 B5 (8D2)") cost snippet space and nobody
    // searches them; the page shows the models without them too.
    for (const model of group.models.map(stripFitmentModelCodes)) if (!models.some(known => bare(known) === bare(model))) models.push(model);
    byBrand.set(group.brand, models);
  }
  if (words.size > 0) {
    const brands = namedFirst(Array.from(byBrand), ([brand, models]) =>
      Array.from(nameWords(brand)).some(word => words.has(word)) || models.some(isNamedModel));
    byBrand.clear();
    for (const [brand, models] of brands) byBrand.set(brand, namedFirst(models, isNamedModel));
  }
  const kept = new Map<string, string[]>(Array.from(byBrand.keys(), brand => [brand, []]));
  const render = () => Array.from(kept)
    .filter(([, models]) => models.length)
    .map(([brand, models]) => `${readableVehicle(brand)} ${models.map(readableVehicle).join(", ")}`)
    .join("; ");
  // Every named model first, then one model of each make per round.
  const order: Array<[string, string]> = [];
  for (const [brand, models] of byBrand) {
    for (const model of models) if (isNamedModel(model)) order.push([brand, model]);
  }
  const rest = new Map(Array.from(byBrand, ([brand, models]) => [brand, models.filter(model => !isNamedModel(model))]));
  for (let round = 0; Array.from(rest.values()).some(models => round < models.length); round += 1) {
    for (const [brand, models] of rest) if (models[round]) order.push([brand, models[round]]);
  }
  for (const [brand, model] of order) {
    kept.get(brand)!.push(model);
    if (render().length + FITMENT_BUDGET_TAIL.length > budget) {
      kept.get(brand)!.pop();
      const text = render();
      return text ? `${text}${FITMENT_BUDGET_TAIL}` : "";
    }
  }
  return render();
};

// The vehicle part of the name when 1C has no fitment list: "FUSION FIESTA
// 01-" → "Fusion Fiesta (з 2001)", "RECORD 1.8 83-" → "Record 1.8 (з 1983)".
const nameVehicle = (name: string, kind: string) => {
  const tail = name.slice(kind.length).trim();
  if (!tail || !/[A-Za-z]/.test(tail)) return "";
  const year = (value: string) => String(Number(value) >= 40 ? 1900 + Number(value) : 2000 + Number(value));
  let period = "";
  const words = tail.split(" ").filter(word => {
    const match = word.match(/^(\d{2})-(\d{2})?$/);
    if (!match) return true;
    period = match[2] ? `${year(match[1])}–${year(match[2])}` : `з ${year(match[1])}`;
    return false;
  });
  const vehicle = readableVehicle(words.join(" ").replace(/[,;]+$/u, ""));
  if (!vehicle) return "";
  return period ? `${vehicle} (${period})` : vehicle;
};

/** Readable vehicle list from a 1C fitment line, within `budget` chars, or "". */
export const buildFitmentSummary = (fitmentLine: string | undefined, budget: number, productName = "") => {
  const line = clean((fitmentLine || "").split(/\r?\n/)[0]);
  const fitment = line ? splitProductFitmentLine(line) : null;
  return fitment ? fitmentList(fitment.groups, budget, productName) : "";
};

// "Комплекти та ремені ГРМ" → "комплекти та ремені ГРМ": abbreviations keep their case.
const lowerFirst = (value: string) =>
  // Cyrillic only: a Latin first word is a brand ("Alloid Pro. Рівень …").
  /^\p{Script=Cyrillic}\p{Ll}/u.test(value) && /^\p{Lu}/u.test(value) ? value[0].toLocaleLowerCase("uk-UA") + value.slice(1) : value;

// Google cuts a snippet by width, not characters: Cyrillic letters are wide,
// so 140 characters is what still shows whole on desktop.
const DESCRIPTION_MAX_LENGTH = 140;
// Every product snippet opens with the buying intent and the two ways to get
// the part: "Купити <запчастина> у Львові або з доставкою по Україні."
// "Купити" takes the accusative: a leading feminine noun phrase changes its
// ending ("Гальмівна колодка" → "гальмівну колодку", "Свічка запалювання" →
// "свічку запалювання"); masculine, neuter and plural names stay as they are.
// Adjective endings only after a consonant ("моторна", "гальмівна", "ліва",
// "задня"), so nouns such as "свічка", "двигуна" or "запалювання" never match.
const FEMININE_ADJECTIVE = /(?:[рьчжстдмлв]н|ов|ев|єв|ськ|цьк|[іи]в|ав)а$|(?:дн|хн|жн|сн)я$/u;
const POSTPOSITIVE_ADJECTIVE = FEMININE_ADJECTIVE;
const toAccusative = (word: string) => word.replace(/а$/u, "у").replace(/я$/u, "ю");
const isLowerWord = (word: string) => /^\p{Lu}?\p{Ll}+$/u.test(word);
export const accusativeProductPhrase = (phrase: string) => {
  const words = phrase.split(" ");
  let index = 0;
  // Leading adjectives ("Ліва передня фара"), then the noun itself.
  while (index < words.length - 1 && isLowerWord(words[index]) && FEMININE_ADJECTIVE.test(words[index].toLocaleLowerCase("uk-UA")) &&
    isLowerWord(words[index + 1]) && /[ая]$/u.test(words[index + 1])) {
    words[index] = toAccusative(words[index]);
    index += 1;
  }
  if (!isLowerWord(words[index] || "") || !/[ая]$/u.test(words[index])) return phrase;
  words[index] = toAccusative(words[index]);
  index += 1;
  // An adjective after the noun ("Олива моторна" → "оливу моторну").
  if (index < words.length && isLowerWord(words[index]) && POSTPOSITIVE_ADJECTIVE.test(words[index])) {
    words[index] = toAccusative(words[index]);
  }
  return words.join(" ");
};
const buyLead = (subject: string) => `Купити ${lowerFirst(accusativeProductPhrase(subject))} у Львові або з доставкою по Україні.`;
const DESCRIPTION_VIN = " Оригінали й аналоги, перевірка сумісності за VIN.";

export function buildProductMetaDescription(options: ProductDescriptionInput) {
  const name = options.productName ? fixCatalogSpelling(clean(buildVisibleProductName(options.productName))) : "";
  // A fragrance, tool size or voltage in a supplier's product name is not
  // vehicle fitment. Keep those names intact and omit the spare-parts VIN
  // boilerplate for the accessory catalog.
  if (getCatalogSelectionGuide(options.subGroup, options.group) || isAccessoriesCatalogGroup(options.category || "")) {
    const label = name || clean(options.subGroup || options.group) || "Автотовар";
    const identity = missingIdentity(label, options.producer, options.article).join(" ");
    const identitySuffix = identity ? ` ${identity}` : "";
    const budget = DESCRIPTION_MAX_LENGTH - buyLead("").length - identitySuffix.length;
    return trimSeoDescription(buyLead(`${short(label, Math.max(20, budget))}${identitySuffix}`), DESCRIPTION_MAX_LENGTH);
  }
  const category = [options.subGroup, options.group, options.category]
    .map(value => formatCatalogLabel(clean(value).replace(/\s*\(([^()]+)\)/gu, (match: string, note: string, offset: number, label: string) =>
      label.slice(0, offset).toLocaleLowerCase("uk-UA").includes(note.trim().toLocaleLowerCase("uk-UA")) ? "" : ` ${match.trim()}`
    )))
    .find(value => value && value.toLocaleLowerCase("uk-UA") !== name.toLocaleLowerCase("uk-UA")) || "Автозапчастини";
  const namedPart = name && productKind(name);
  const kind = namedPart || category;
  const [maker, article] = identityParts(options.producer, options.article);
  // Bosch uses a 1-3-3-3 grouping for numeric ten-digit part numbers.
  const displayArticle = /^bosch$/i.test(maker)
    ? article.replace(/^(\d)(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3 $4")
    : article;
  const identity = [maker, displayArticle].filter(value => value && !contains(kind, value)).join(" ");
  // The maker and article always stay; a long name gives way.
  const subject = [short(kind, Math.max(24, 70 - identity.length - 1)), identity].filter(Boolean).join(" ");
  const firstLine = clean((options.fitmentSource || "").split(/\r?\n/)[0]);
  const fitment = firstLine ? splitProductFitmentLine(firstLine) : null;
  // The description complements the product-name title/H1: what the part is
  // (singular), which cars it fits — what buyers search next to the name —
  // and how to buy. No price or stock: those change faster than Google
  // recrawls.
  const lead = buyLead(subject);
  const budget = DESCRIPTION_MAX_LENGTH - lead.length - " Підходить для .".length;
  const fallbackVehicle = namedPart ? nameVehicle(name, namedPart) : "";
  // 1C's fitment line is sometimes cut short and misses the very cars the
  // name lists ("…T5 TOURAN GOLF PASSAT" fitted to Audi and Seat only): the
  // named cars lead, the fitment list fills the rest.
  const words = nameWords(name);
  const fitmentNamesCar = Boolean(fitment?.groups.some(group =>
    [group.brand, ...group.models].some(text => Array.from(nameWords(text)).some(word => words.has(word)))));
  const leadVehicle = fitment && !fitmentNamesCar && fallbackVehicle && fallbackVehicle.length < budget - 12 ? fallbackVehicle : "";
  const listed = fitment ? fitmentList(fitment.groups, leadVehicle ? budget - leadVehicle.length - 2 : budget, name) : "";
  const vehicles = (leadVehicle ? [leadVehicle, listed].filter(Boolean).join("; ") : listed)
    || (fallbackVehicle.length <= budget ? fallbackVehicle : "");
  // "Паливний фільтр" already says "Фільтр палива": compare word stems.
  const stems = (text: string) => new Set(text.toLocaleLowerCase("uk-UA").split(/[^\p{L}]+/u).filter(word => word.length >= 4).map(word => word.slice(0, 5)));
  const kindStems = stems(kind);
  const kindIsCategory = Array.from(stems(category)).some(stem => kindStems.has(stem));
  // A fitment line ending in its own period ("Renault K4M.") must not end
  // the sentence twice.
  const details = vehicles
    ? ` Підходить для ${vehicles.replace(/[\s.,;:]+$/u, "")}.`
    : kindIsCategory
      ? ""
      : ` ${category}.`;
  const description = `${lead}${details}`;
  const tip = selectionTip(options.subGroup || "") || selectionTip(options.group || "");
  if (tip && description.length + tip.length + 1 <= DESCRIPTION_MAX_LENGTH) {
    return trimSeoDescription(`${description} ${tip}`, DESCRIPTION_MAX_LENGTH);
  }
  return trimSeoDescription(
    description.length + DESCRIPTION_VIN.length <= DESCRIPTION_MAX_LENGTH ? `${description}${DESCRIPTION_VIN}` : description,
    DESCRIPTION_MAX_LENGTH
  );
}

export function buildProductImageAlt(options: ProductIdentity) {
  const name = fixCatalogSpelling(clean(buildVisibleProductName(options.productName || "Автозапчастина")));
  const identity = missingIdentity(name, options.producer, options.article);
  return [name, ...identity].join(" — ");
}
