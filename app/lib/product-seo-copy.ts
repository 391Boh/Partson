import { selectionTip } from "app/lib/catalog-seo-advice";
import { fixCatalogSpelling, formatCatalogLabel } from "app/lib/catalog-label-format";
import { splitProductFitmentLine, type ProductFitmentGroup } from "app/lib/product-fitment-format";
import { buildVisibleProductName } from "app/lib/product-url";
import { trimSeoDescription } from "app/lib/seo-metadata";
import { getCatalogSelectionGuide } from "app/lib/catalog-selection-guide";
import { isAccessoriesCatalogGroup } from "app/lib/catalog-group-label";

const clean = (value?: string) => (value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const contains = (text: string, value: string) => {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(text);
};
// "KYB" next to "KYB335808" reads as a stutter in titles and snippets: a
// maker the article already starts with is left out (the article is what
// people search, and the maker stays in the H1 and Product schema).
const articleCarriesMaker = (article: string, maker: string) => {
  const code = article.toLocaleUpperCase("uk-UA").replace(/[^\p{L}\p{N}]/gu, "");
  const brand = maker.toLocaleUpperCase("uk-UA").replace(/[^\p{L}\p{N}]/gu, "");
  return brand.length >= 2 && code.length > brand.length && code.startsWith(brand);
};
const identityParts = (producer?: string, article?: string) => {
  const maker = clean(producer).replace(/^(?:no[ _-]*brand|partson)$/iu, "");
  const code = clean(article);
  return [maker && code && articleCarriesMaker(code, maker) ? "" : maker, code];
};
const short = (value: string, length: number) => {
  if (value.length <= length) return value;
  const slice = value.slice(0, length);
  const boundary = slice.lastIndexOf(" ");
  // Supplier abbreviations (ручн., гальм.) are not sentence endings.
  const end = boundary >= length * 0.65 ? boundary : length - 1;
  return `${slice.slice(0, end).replace(/[\s,;:]+$/u, "")}…`;
};

type ProductIdentity = { productName?: string; producer?: string; article?: string; category?: string; group?: string; subGroup?: string };
type ProductDescriptionInput = ProductIdentity & {
  // The 1C description; its first line is the fitment list (see
  // product-fitment-format.ts).
  fitmentSource?: string;
};

const SEO_TITLE_MAX_LENGTH = 65;

export function buildProductSeoTitle({ name, producer, article }: { name: string; producer?: string; article?: string }) {
  const label = fixCatalogSpelling(clean(buildVisibleProductName(name))) || "Автозапчастина";
  const [maker, code] = identityParts(producer, article);
  const makerPart = maker && !contains(label, maker) ? short(maker, 18) : "";
  const codePart = code && !contains(label, code) ? code : "";
  // Most product impressions come from article searches ("1987945328",
  // "f026402378"): the part, maker and article lead, so the searched code is
  // never cut and sits next to what the part is; the cars follow in readable
  // case ("T5 TOURAN GOLF PASSAT 03-" → "T5 Touran Golf Passat (з 2003)").
  const kind = productKind(label);
  // A name cut mid-abbreviation ("Тяга рульова лів./прав. Megane") leaves
  // punctuation at the start of the tail: keep the name as written then.
  const tail = label.slice(kind.length);
  const vehicle = kind && /^\s+[\p{L}\p{N}]/u.test(tail)
    ? nameVehicle(label, kind).replace(/[\s,;:/.-]+$/u, "")
    : "";
  const identity = [makerPart, codePart].filter(Boolean).join(" ");
  if (kind && vehicle && codePart) {
    // Too long: drop the site name, then the years, then the maker; finally
    // keep as many whole models as fit — never a dangling "(з…".
    const models = vehicle.replace(/\s*\([^)]*\)$/u, "");
    const part = kind[0].toLocaleUpperCase("uk-UA") + kind.slice(1);
    for (const head of [`${part} ${identity}`, `${part} ${codePart}`]) {
      for (const cars of [vehicle, models]) {
        for (const suffix of [" | PartsON", ""]) {
          const full = `${head} — ${cars}${suffix}`;
          if (full.length <= SEO_TITLE_MAX_LENGTH) return full;
        }
      }
    }
    const head = `${part} ${identity}`;
    const kept: string[] = [];
    for (const word of models.split(" ")) {
      if (`${head} — ${[...kept, word].join(" ")}`.length > SEO_TITLE_MAX_LENGTH) break;
      kept.push(word);
    }
    const cars = kept.join(" ").replace(/[\s,;:/.-]+$/u, "");
    if (cars.length >= 4) return `${head} — ${cars}`;
  }
  const withIdentity = (...parts: string[]) => {
    const identity = parts.filter(Boolean).join(" ");
    return identity ? ` — ${identity}` : "";
  };
  // The name ends with the fitment (model, engine, years) — what people
  // search for next to the article. Rather than cutting it, drop the least
  // useful parts first: the site name (Google shows it separately), then the
  // manufacturer (still in the H1, description and Product schema). The
  // article always stays. The character budget is editorial; Google
  // truncates by rendered width.
  const suffixes = [
    `${withIdentity(makerPart, codePart)} | PartsON`,
    withIdentity(makerPart, codePart),
    withIdentity(codePart),
  ];
  for (const suffix of suffixes) {
    if (label.length + suffix.length <= SEO_TITLE_MAX_LENGTH) return `${label}${suffix}`;
  }
  const suffix = withIdentity(code);
  const clipped = short(label, Math.max(1, SEO_TITLE_MAX_LENGTH - suffix.length));
  return code && contains(clipped, code) ? clipped : clipped + suffix;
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
    /^[A-Z]{4,}$/.test(part) ? part[0] + part.slice(1).toLowerCase() : part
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
    for (const model of group.models) if (!models.includes(model)) models.push(model);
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
  /^\p{Lu}\p{Ll}/u.test(value) ? value[0].toLocaleLowerCase("uk-UA") + value.slice(1) : value;

const DESCRIPTION_MAX_LENGTH = 160;
const DESCRIPTION_ENDING = " Купити в PartsON: Львів, доставка по Україні.";
const DESCRIPTION_VIN = " Оригінали й аналоги, перевірка сумісності за VIN.";

export function buildProductMetaDescription(options: ProductDescriptionInput) {
  const name = options.productName ? fixCatalogSpelling(clean(buildVisibleProductName(options.productName))) : "";
  // A fragrance, tool size or voltage in a supplier's product name is not
  // vehicle fitment. Keep those names intact and omit the spare-parts VIN
  // boilerplate for the accessory catalog.
  if (getCatalogSelectionGuide(options.subGroup, options.group) || isAccessoriesCatalogGroup(options.category || "")) {
    const label = name || clean(options.subGroup || options.group) || "Автотовар";
    const identity = identityParts(options.producer, options.article)
      .filter(value => value && !contains(label, value)).join(" — ");
    const identitySuffix = identity ? ` — ${identity}` : "";
    const budget = DESCRIPTION_MAX_LENGTH - DESCRIPTION_ENDING.length - identitySuffix.length - 1;
    return trimSeoDescription(`${short(label, Math.max(20, budget))}${identitySuffix}.${DESCRIPTION_ENDING}`);
  }
  const category = [options.subGroup, options.group, options.category]
    .map(value => formatCatalogLabel(clean(value).replace(/\s*\(([^()]+)\)/gu, (match: string, note: string, offset: number, label: string) =>
      label.slice(0, offset).toLocaleLowerCase("uk-UA").includes(note.trim().toLocaleLowerCase("uk-UA")) ? "" : ` ${match.trim()}`
    )))
    .find(value => value && value.toLocaleLowerCase("uk-UA") !== name.toLocaleLowerCase("uk-UA")) || "Автозапчастини";
  const namedPart = name && productKind(name);
  const kind = namedPart || category;
  const identity = identityParts(options.producer, options.article)
    .filter(value => value && !contains(kind, value)).join(" ");
  // The maker and article always stay; a long name gives way.
  const subject = [short(kind, Math.max(24, 70 - identity.length - 1)), identity].filter(Boolean).join(" ");
  const firstLine = clean((options.fitmentSource || "").split(/\r?\n/)[0]);
  const fitment = firstLine ? splitProductFitmentLine(firstLine) : null;
  // The description complements the product-name title/H1: what the part is
  // (singular), which cars it fits — what buyers search next to the name —
  // and how to buy. No price or stock: those change faster than Google
  // recrawls.
  const budget = DESCRIPTION_MAX_LENGTH - DESCRIPTION_ENDING.length - subject.length - " для .".length;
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
  const lead = vehicles
    ? `${subject} для ${vehicles.replace(/[\s.,;:]+$/u, "")}.`
    : kindIsCategory
      ? `${subject}.`
      : `${subject} — ${lowerFirst(category)}.`;
  const description = `${lead}${DESCRIPTION_ENDING}`;
  const tip = selectionTip(options.subGroup || "") || selectionTip(options.group || "");
  if (tip && description.length + tip.length + 1 <= DESCRIPTION_MAX_LENGTH) {
    return trimSeoDescription(`${lead} ${tip}${DESCRIPTION_ENDING}`);
  }
  return trimSeoDescription(
    description.length + DESCRIPTION_VIN.length <= DESCRIPTION_MAX_LENGTH ? `${lead}${DESCRIPTION_VIN}${DESCRIPTION_ENDING}` : description
  );
}

export function buildProductImageAlt(options: ProductIdentity) {
  const name = fixCatalogSpelling(clean(buildVisibleProductName(options.productName || "Автозапчастина")));
  const identity = [clean(options.producer), clean(options.article)].filter(value => value && !contains(name, value));
  return [name, ...identity].join(" — ");
}
