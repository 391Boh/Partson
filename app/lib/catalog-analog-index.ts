import { parseAnalogCodesFromName } from "app/lib/product-url";
import { processShared } from "app/lib/process-shared";

type AnalogIndexProduct = { code: string; article?: string; name?: string };

// A product's own article and the analog codes in its name's "(…)" group
// state that those codes are one part. Two products are analogs when one
// statement names both — never through a chain of statements: a code that
// two lists happen to share (WL7129 in both the OC90 and the OC405/3 list)
// does not make OC90 an analog of OC405/3.
export type AnalogIndex<T extends AnalogIndexProduct> = {
  analogsOf: Map<string, T[]>;
};

// A code named by this many lists is generic, not one part.
const MAX_ANALOG_GROUP_SIZE = 40;

// Punctuation and spaces are cosmetic, the article slash is not: AP149/1,
// AP1491 and AP14/91 are three different parts, never one analog group.
export const compactAnalogKey = (value: string | null | undefined) =>
  (value || "").toUpperCase().replace(/[^0-9A-Z/\\]/g, "");

// Real part numbers carry a digit and a few characters; "A", "12" or a
// size never link two parts.
const isLinkingKey = (key: string) => key.replace(/[/\\]/g, "").length >= 4 && /\d/.test(key);

// For a slash query only whitespace and case are cosmetic. The ordinary
// compact index would join AP149/1 with AP1491 and AP14/91.
export const articleKey = (value: string) => value.replace(/\s+/g, "").toLowerCase();

type Statement = { name: string; keys: string[]; article: string; articleKey: string };
const statementCache = processShared(
  "catalog-analog-index:statements",
  () => new WeakMap<AnalogIndexProduct, Statement>()
);
// The product's own article key and the article keys its name lists, kept
// per product: a slash search reads both for the whole catalog.
const statementOf = (product: AnalogIndexProduct): Statement => {
  const name = product.name || "";
  const article = product.article || "";
  const cached = statementCache.get(product);
  if (cached && cached.name === name && cached.article === article) return cached;
  const keys = cached?.name === name ? cached.keys : parseAnalogCodesFromName(name).map(articleKey);
  const statement = { name, keys, article, articleKey: articleKey(article) };
  statementCache.set(product, statement);
  return statement;
};
const listedArticles = (product: AnalogIndexProduct) => statementOf(product).keys;
const productArticleKey = (product: AnalogIndexProduct) => statementOf(product).articleKey;

// Register groups by the article keys of their numbers, per loaded register.
type RegisterGroup = { numbers: string[]; codes: string[] };
const registerGroupsByKey = processShared(
  "catalog-analog-index:register-groups",
  () => new WeakMap<readonly RegisterGroup[], Map<string, RegisterGroup[]>>()
);
const groupsNaming = (groups: readonly RegisterGroup[], key: string) => {
  let index = registerGroupsByKey.get(groups);
  if (!index) {
    index = new Map();
    for (const group of groups) {
      for (const numberKey of new Set(group.numbers.map(articleKey))) {
        const list = index.get(numberKey);
        if (list) list.push(group);
        else index.set(numberKey, [group]);
      }
    }
    registerGroupsByKey.set(groups, index);
  }
  return index.get(key) ?? [];
};

// A list can carry several variants of the same article. Never return the
// base or a sibling suffix as a substitute for the requested variant.
const articleBase = (key: string) => key.split(/[/\\]/, 1)[0];
const distinctAnalog = (article: string, key: string) =>
  articleBase(article) !== articleBase(key) &&
  compactAnalogKey(article) !== compactAnalogKey(key);

// An article can exist only in a cross-reference list. Take the owner and
// the other articles in that very list, without following their own lists.
export function findSlashArticleAnalogs<T extends AnalogIndexProduct>(
  products: readonly T[],
  query: string,
  groups?: readonly { numbers: string[]; codes: string[] }[] | null
) {
  const key = articleKey(query);
  const articles = new Set<string>();
  const owners = new Set<string>();
  const addArticle = (number: string) => {
    if (isLinkingKey(compactAnalogKey(number)) && distinctAnalog(number, key)) articles.add(number);
  };
  for (const product of products) {
    const listed = listedArticles(product);
    if (productArticleKey(product) !== key && !listed.includes(key)) continue;
    owners.add(product.code);
    listed.forEach(addArticle);
  }
  // Same groups, in register order, as testing every group's numbers.
  for (const group of groups ? groupsNaming(groups, key) : []) {
    // The register may merge lists via a shared number. A group naming
    // both /1 and /10 cannot attribute its remaining members to either.
    const numbers = group.numbers.map(articleKey);
    if (numbers.some(number => number !== key && articleBase(number) === articleBase(key))) continue;
    for (const code of group.codes) owners.add(code);
    numbers.forEach(addArticle);
  }
  const missing = new Set(articles);
  const analogs = products.filter(product => {
    const article = productArticleKey(product);
    missing.delete(article);
    return articles.has(article) || (owners.has(product.code) && distinctAnalog(article, key));
  });
  return { analogs, missing };
}

export const buildAnalogIndex = <T extends AnalogIndexProduct>(products: readonly T[]): AnalogIndex<T> => {
  const byArticle = new Map<string, T[]>();
  const statementsWith = new Map<string, number[]>();
  const statements = products.map((product, index) => {
    const article = compactAnalogKey(product.article);
    if (product.code && isLinkingKey(article)) {
      const list = byArticle.get(article);
      if (list) list.push(product);
      else byArticle.set(article, [product]);
    }
    const keys = [...new Set([article, ...parseAnalogCodesFromName(product.name || "").map(compactAnalogKey)])]
      .filter(isLinkingKey);
    for (const key of keys) {
      const list = statementsWith.get(key);
      if (list) list.push(index);
      else statementsWith.set(key, [index]);
    }
    return keys;
  });

  const analogsOf = new Map<string, T[]>();
  products.forEach((product, index) => {
    if (!product.code) return;
    const article = compactAnalogKey(product.article);
    // The statements naming this product: its own, and every list that
    // carries its article.
    const sources = new Set([index]);
    const listing = isLinkingKey(article) ? statementsWith.get(article) ?? [] : [];
    if (listing.length <= MAX_ANALOG_GROUP_SIZE) for (const source of listing) sources.add(source);
    const analogs = new Map<string, T>();
    for (const source of sources) {
      const owner = products[source];
      if (source !== index && owner.code) analogs.set(owner.code, owner);
      for (const key of statements[source]) {
        if (key === article) continue;
        for (const analog of byArticle.get(key) ?? []) analogs.set(analog.code, analog);
      }
    }
    analogs.delete(product.code);
    if (analogs.size > 0 && analogs.size <= MAX_ANALOG_GROUP_SIZE) analogsOf.set(product.code, [...analogs.values()]);
  });
  return { analogsOf };
};

// Article/code searches find a handful of products; a word like "колодки"
// already finds the whole category, and adding analogs there only adds noise.
export const MAX_MATCHES_FOR_ANALOG_EXPANSION = 60;

// A part number in the query: "OC90", "W 712/95", the "GDB1330" of
// "колодки GDB1330".
const queryCodeKeys = (query: string) =>
  [...new Set([query, ...query.trim().split(/\s+/)].map(compactAnalogKey))].filter(
    (key) => key.length >= 3 && /\d/.test(key)
  );

/**
 * The analogs of `matches` that are not matches themselves. For a part-number
 * query only the matches carrying that exact number — as their article or in
 * their analog list — bring analogs: "0986494" or "712" only start other
 * numbers, and the analogs of those would not be analogs of what was typed.
 */
export const findAnalogsOfMatches = <T extends AnalogIndexProduct>(
  matches: readonly T[],
  index: AnalogIndex<T>,
  query = ""
): T[] => {
  if (matches.length === 0 || matches.length > MAX_MATCHES_FOR_ANALOG_EXPANSION) return [];
  const keys = queryCodeKeys(query);
  const sources = keys.length === 0
    ? matches
    : matches.filter((product) =>
        [product.article, ...parseAnalogCodesFromName(product.name || "")].some((code) =>
          keys.includes(compactAnalogKey(code))
        )
      );
  const seen = new Set(matches.map((product) => product.code));
  const analogs: T[] = [];
  for (const product of sources) {
    for (const analog of index.analogsOf.get(product.code) ?? []) {
      if (seen.has(analog.code)) continue;
      seen.add(analog.code);
      analogs.push(analog);
    }
  }
  return analogs;
};
