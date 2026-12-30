import { swapKeyboardLayout, swapKeyboardLayoutPerWord } from "./keyboard-layout";
import { articleKey, findSlashArticleAnalogs } from "./catalog-analog-index";
import { transliterateCyrillicToLatin, transliterateLatinToUkrainian } from "./transliterate";
import { flatString, processShared } from "./process-shared";

export const normalizeSearchQuery = (value: string) => value.replace(/\s+/g, " ").trim();
const compact = (value: string) => value.toLowerCase().replace(/[\s./\\_-]+/g, "");

export function searchAlternatives(query: string): string[] {
  const raw = normalizeSearchQuery(query).toLowerCase();
  if (raw.length < 2) return [];
  const phonetic = /\d/.test(raw) ? raw : /[а-яіїєґ]/i.test(raw)
    ? transliterateCyrillicToLatin(raw)
    : transliterateLatinToUkrainian(raw).replace(/філтр/g, "фільтр");
  return [...new Set([swapKeyboardLayout(raw), phonetic, ...swapKeyboardLayoutPerWord(raw)])]
    .filter((value) => value.length >= 2 && value !== raw);
}

/** A letters-only query with this few literal hits is more likely a word typed
 *  in the wrong layout that happens to occur inside an article or name ("ask"
 *  for "філ" matches "MASTER") than what was meant. */
export const WEAK_LITERAL_HITS = 2;

/** The wrong-layout reading of a letters-only query, checked even when the
 *  literal query found a few (weak) hits. */
export function layoutAlternatives(query: string): string[] {
  const raw = normalizeSearchQuery(query).toLowerCase();
  if (raw.length < 3 || /\d/.test(raw)) return [];
  const swapped = swapKeyboardLayout(raw);
  return swapped && swapped !== raw ? [swapped] : [];
}

export type SearchItem = {
  code: string; article: string; name: string; producer: string; description?: string; priceEuro?: number | null;
};
export type SearchField = "name" | "article" | "code" | "producer" | "description";

// Called for every product and field of a catalog-wide search: indexOf is
// several times cheaper than the equivalent /[/\\]/ test.
export const hasArticleSlash = (value: string) => value.indexOf("/") !== -1 || value.indexOf("\\") !== -1;

// Ignore typography only. The position and number of slashes, suffixes,
// leading zeros and other punctuation all belong to the article.
// The query side is the same for every product of one search.
let allowedQuery = { query: "", empty: true, slash: false, key: "" };
export function isSearchArticleAllowed(item: { article?: string }, query: string): boolean {
  if (allowedQuery.query !== query) {
    const slash = hasArticleSlash(query);
    allowedQuery = { query, empty: !query.trim(), slash, key: slash ? articleKey(query) : "" };
  }
  if (allowedQuery.empty) return true;
  const article = item.article || "";
  if (!allowedQuery.slash) return !hasArticleSlash(article);
  return hasArticleSlash(article) && articleKey(article) === allowedQuery.key;
}

export function searchFieldsForQuery(filter: SearchField | "all", original: string): SearchField[] {
  if (filter !== "all") return [filter];
  return hasArticleSlash(original) ? ["article"] : ["name", "article", "code", "producer", "description"];
}

export const canExpandSearchAnalogs = (filter: SearchField | "all", query: string) =>
  (filter === "all" || filter === "article") && /\d/.test(query) &&
  (!hasArticleSlash(query) || articleKey(query).split(/[/\\]/).every(Boolean));

// A cold 1C name lookup returns the owner of a list, but can omit
// products named in it. Resolve only outstanding direct references, two
// at a time, before ordering and paging. Never expand those results again.
export async function matchSlashArticles<T extends SearchItem>(
  products: T[],
  query: string,
  lookup?: (article: string) => Promise<T[]>
): Promise<T[]> {
  const exact = products.filter(item => isSearchArticleAllowed(item, query));
  const { analogs, missing } = findSlashArticleAnalogs(products, query);
  if (lookup && missing.size) {
    const keys = [...missing];
    const seen = new Set(products.map(item => item.code));
    for (let i = 0; i < keys.length; i += 2) {
      const batches = await Promise.all(keys.slice(i, i + 2).map(async key => {
        const items = await lookup(key).catch(() => []);
        return items.filter(item => articleKey(item.article) === key);
      }));
      for (const item of batches.flat()) {
        if (seen.has(item.code)) continue;
        seen.add(item.code);
        analogs.push(item);
      }
    }
  }
  return [...exact.sort((a, b) => compareCodes(a.code, b.code)), ...analogs.sort((a, b) => compareCodes(a.code, b.code))];
}

// A part number someone types: digits, no Cyrillic, 3+ characters ("W712/95",
// "GDB 1330", "0986494").
const isCodeQuery = (value: string) => {
  const key = compact(value);
  return key.length >= 3 && /\d/.test(key) && !/\p{Script=Cyrillic}/u.test(value);
};

// A part number is compared whole. Case, spaces, dots, hyphens and
// underscores are cosmetic ("LX684." = "LX 684"); a slash is part of the
// article: AP149/1 is neither AP149 nor AP1491.
const codeKey = (value: string) => value.toLowerCase().replace(/[\s._-]+/g, "");
const isFractionalKey = (key: string) => hasArticleSlash(key);

// After a slash, a short piece or a FILTRON pair suffix continues the
// article ("AP149/1", "LX925/S", "AP149/2-2X"); anything longer starts the
// next code of a list ("AP149/1/WH100"). Same rule as parseAnalogCodesFromName.
const continuesArticle = (token: string) => token.length <= 3 || /^\d{1,2}-\dX$/i.test(token);

// The code words of a name, description or register number: each word's
// codeKey, a fractional article kept as one word ("ap149/1"), and "" where
// a code can never continue (a list separator, a bracket, a Cyrillic word).
const CYRILLIC_WORD = /^\p{Script=Cyrillic}+$/u;
const CODE_CHUNKS = /[()[\]{},;:|]+/;
export function codeWords(value: string): string[] {
  const words: string[] = [];
  const close = () => { if (words.length && words[words.length - 1] !== "") words.push(""); };
  for (const chunk of value.split(CODE_CHUNKS)) {
    const tokens = chunk.match(/[/\\]|[^\s/\\]+/g) ?? [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === "/" || token === "\\") {
        const next = tokens[i + 1];
        const last = words[words.length - 1];
        if (last && next && next !== "/" && next !== "\\" && continuesArticle(next)) {
          words[words.length - 1] = `${last}${token}${codeKey(next)}`;
          i += 1;
        } else close();
        continue;
      }
      const key = codeKey(token);
      if (!key) continue;
      if (CYRILLIC_WORD.test(key)) close();
      else words.push(key);
    }
    close();
  }
  return words;
}

const codeWordsCache = processShared(
  "catalog-search:code-words",
  () => new WeakMap<object, Partial<Record<SearchField, { text: string; words: string[] }>>>()
);
const cachedCodeWords = (item: SearchItem, field: SearchField, value: string) => {
  const byField = codeWordsCache.get(item) ?? {};
  const cached = byField[field];
  if (cached?.text === value) return cached.words;
  const words = codeWords(value);
  byField[field] = { text: value, words };
  codeWordsCache.set(item, byField);
  return words;
};

const isNumericCodeQuery = (key: string) => /^\d{3,}$/.test(key);
const withoutLetterPrefix = (value: string) => value.replace(/^\p{L}+/u, "");
// A numeric query may be the start of a number, also after a letter prefix:
// "30970" finds FE30970, while "712" still cannot match inside LMI26712's
// numeric portion. A query with letters names one article: AP149 is not
// AP1491, OP570 is not OP570OF.
// A word without digits ("golf") is text and may start an article.
// Each branch needs `key` inside `value`, so a plain substring check rejects
// almost every product before the pattern tests run.
const matchesCodeKey = (value: string, key: string) =>
  value.includes(key) && (value === key ||
  (!/\d/.test(key) && value.startsWith(key)) ||
  (isNumericCodeQuery(key) && (value.startsWith(key) || withoutLetterPrefix(value).startsWith(key))));

// Whether the code words hold `key` as a whole code: one word or a few
// adjacent ones ("IMP 220735"), never across a list separator. A fractional
// article answers only the same fractional key — never AP149 or AP1491.
export function listsCode(words: readonly string[], key: string): boolean {
  if (!key) return false;
  const fractionalKey = isFractionalKey(key);
  const numeric = isNumericCodeQuery(key);
  for (let start = 0; start < words.length; start++) {
    let joined = "";
    for (let end = start; end < words.length && end < start + 4; end++) {
      const word = words[end];
      if (!word) break;
      joined += word;
      if (isFractionalKey(word)) {
        if (fractionalKey && joined === key) return true;
        break;
      }
      if (!fractionalKey && matchesCodeKey(joined, key)) return true;
      if (joined.length >= key.length && (!numeric || withoutLetterPrefix(joined).length >= key.length)) break;
    }
  }
  return false;
}

// Analog and original (OE) numbers a product is listed under in the 1C
// analog register, as code keys. The typed number must be one of them —
// a fractional one is matched only by a slash query (findSlashArticleAnalogs).
export const compactSearchCode = (value: string) => codeKey(value);
// The query side is the same for every product of one search: kept for the
// last query instead of recomputed per product.
let crossQuery: { query: string; key: string | null } = { query: "", key: null };
const crossNumberKey = (query: string) => {
  if (crossQuery.query !== query) {
    const key = codeKey(query);
    const usable = !hasArticleSlash(query) && key.length >= 4 && /\d/.test(key) && !/[а-яіїєґ]/i.test(key);
    crossQuery = { query, key: usable ? key : null };
  }
  return crossQuery.key;
};
/** The register numbers among `numbers` that a query names, by the same rule
 *  as matchesCrossNumbers; null when the query names none (not a number).
 *  For a lookup over the distinct numbers of the whole register at once. */
export const crossNumbersNamedBy = (
  query: string,
  numbers: { get(number: string): unknown; keys(): Iterable<string> }
): string[] | null => {
  const key = crossNumberKey(query);
  if (key === null) return null;
  if (!isNumericCodeQuery(key)) return numbers.get(key) !== undefined && !isFractionalKey(key) ? [key] : [];
  const named: string[] = [];
  for (const number of numbers.keys()) if (matchesCodeKey(number, key) && !isFractionalKey(number)) named.push(number);
  return named;
};
export const matchesCrossNumbers = (numbers: readonly string[] | undefined, query: string) => {
  if (!numbers || numbers.length === 0) return false;
  const key = crossNumberKey(query);
  if (key === null) return false;
  return numbers.some((number) => matchesCodeKey(number, key) && !isFractionalKey(number));
};

// One search walks the whole snapshot (~16k products × 5 fields), and a
// product page runs up to 8 of them for its analogs. Normalizing a field
// (strip HTML, collapse spaces, lower-case, compact) dominated that walk, so
// each product keeps its normalized fields until the text changes; snapshot
// products are replaced on rescan, which drops their entries with them.
type FieldText = { raw: string; value: string; compact: string };
const fieldTextCache = processShared("catalog-search:field-text", () => new WeakMap<object, Partial<Record<SearchField, FieldText>>>());
const normalizedField = (item: SearchItem, field: SearchField): FieldText => {
  const raw = field === "code" || field === "article" ? item[field] : item[field] || "";
  const byField = fieldTextCache.get(item) ?? {};
  const cached = byField[field];
  if (cached && cached.raw === raw) return cached;
  let entry: FieldText;
  if (field === "code" || field === "article") {
    entry = { raw, value: raw, compact: flatString(compact(raw)) };
  } else {
    const value = normalizeSearchQuery(field === "description" ? raw.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ") : raw).toLowerCase();
    entry = { raw, value: flatString(value), compact: flatString(compact(value)) };
  }
  byField[field] = entry;
  fieldTextCache.set(item, byField);
  return entry;
};

// The parts of a query every product is tested against, computed once per
// distinct query instead of once per product and field.
type ParsedQuery = {
  key: string;
  codeKey: string;
  listsCodesOnly: boolean;
  tokens: Array<{ token: string; compact: string; isCode: boolean; codeKey: string }>;
};
const parsedQueries = new Map<string, ParsedQuery>();
const parseQuery = (query: string): ParsedQuery => {
  const cached = parsedQueries.get(query);
  if (cached) return cached;
  const parsed: ParsedQuery = {
    key: compact(query),
    codeKey: codeKey(normalizeSearchQuery(query)),
    listsCodesOnly: isCodeQuery(query) && normalizeSearchQuery(query).split(" ").every((token) => /\d/.test(token) || token.length <= 3),
    tokens: normalizeSearchQuery(query).toLowerCase().split(" ").map((token) => ({ token, compact: compact(token), isCode: isCodeQuery(token), codeKey: codeKey(token) })),
  };
  if (parsedQueries.size >= 256) parsedQueries.clear();
  parsedQueries.set(query, parsed);
  return parsed;
};

/** `articleAllowed`: the caller already checked isSearchArticleAllowed for
 *  this item and articleQuery (it is the same for every field). */
export function matchesSearchField(item: SearchItem, query: string, field: SearchField, articleQuery = query, articleAllowed = false): boolean {
  if (!articleAllowed && !isSearchArticleAllowed(item, articleQuery)) return false;
  if (field === "article" && hasArticleSlash(articleQuery)) return true;
  const parsed = parseQuery(query);
  const key = parsed.key;
  if (!key) return false;
  if (field === "code") {
    const code = normalizedField(item, "code").compact;
    return code.startsWith(key) || code.endsWith(key);
  }
  if (field === "article") {
    // The whole article, or for a number its start or a longer piece
    // ("633276" of KYB633276); a short number inside digits is noise.
    const article = normalizedField(item, "article").compact;
    return matchesCodeKey(article, key) || (key.length >= 6 && /^\d+$/.test(key) && article.includes(key));
  }
  const { value, compact: compactValue } = normalizedField(item, field);
  const codes = field === "name" || field === "description";
  // Code words are the field's code keys, joined only across spaces and
  // slashes, which compact() drops too: a code the words list is always a
  // piece of the compact text. Most products fail this substring check, and
  // splitting their text into code words is skipped.
  const listed = (key: string) =>
    compactValue.includes(isFractionalKey(key) ? key.replace(/[/\\]/g, "") : key) &&
    listsCode(cachedCodeWords(item, field, value), key);
  if (codes && parsed.listsCodesOnly) {
    return listed(parsed.codeKey);
  }
  return parsed.tokens.every(({ token, compact: compactToken, isCode, codeKey: tokenKey }) =>
    codes && isCode
      ? listed(tokenKey)
      : value.includes(token) || compactValue.includes(compactToken)
  );
}

// A product can match a query in some field only if every query word, in
// its compact form, is a piece of that field's compact text: the text path
// tests the words themselves, the code and article paths the whole compact
// query (which holds every word), and compact() only drops characters, so a
// piece of the text stays a piece of its compact form. Testing that first
// rejects almost the whole catalog with a few substring checks per product.
// Null when no such check applies (a slash query matches the article field
// by the article rule alone).
export function searchPrefilter(query: string, fields: readonly SearchField[], articleQuery = query): ((item: SearchItem) => boolean) | null {
  if (hasArticleSlash(articleQuery) && fields.includes("article")) return null;
  const parsed = parseQuery(query);
  if (!parsed.key) return null;
  const words = [...new Set(parsed.tokens.map((token) => token.compact).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (words.length === 0) return null;
  return (item) => {
    for (const word of words) {
      let found = false;
      for (const field of fields) {
        if (normalizedField(item, field).compact.includes(word)) { found = true; break; }
      }
      if (!found) return false;
    }
    return true;
  };
}

export type SearchPage<T> = {
  items: T[]; hasMore: boolean; nextCursor: string; totalCount?: number | null;
};

// "asc"/"desc" order by price; "name_asc"/"name_desc" alphabetically.
export type SearchSortOrder = "none" | "asc" | "desc" | "name_asc" | "name_desc";

const nameCollator = new Intl.Collator("uk", { sensitivity: "base", numeric: true });
const compareCodes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Cyrillic names first, then Latin ("MERCEDES …"), then digits and the rest,
// in both directions: А→Я starts at "А", Я→А at "Я" rather than at Latin.
const scriptRank = (name: string) => {
  const first = name.trim().charAt(0);
  if (/\p{Script=Cyrillic}/u.test(first)) return 0;
  if (/[A-Za-z]/.test(first)) return 1;
  return 2;
};

// Alphabetical (Ukrainian collation, numbers by value) within each script
// group, then code — the same tie-break 1C uses for its own name order.
export const compareProductNames = (
  a: { name: string; code: string },
  b: { name: string; code: string },
  direction: 1 | -1 = 1
) =>
  scriptRank(a.name || "") - scriptRank(b.name || "") ||
  nameCollator.compare(a.name || "", b.name || "") * direction ||
  compareCodes(a.code, b.code);

// Sorted key shared by ordering and cursors: price (unpriced items last in
// both directions) or name, then code.
type SortKey = { price: number; name: string; code: string };
const sortKey = (item: SearchItem, sort: Exclude<SearchSortOrder, "none">): SortKey => ({
  price: typeof item.priceEuro === "number" && item.priceEuro > 0
    ? item.priceEuro : sort === "asc" ? 999999999999 : -1,
  name: item.name || "",
  code: item.code,
});
const compareSortKeys = (a: SortKey, b: SortKey, sort: Exclude<SearchSortOrder, "none">) => {
  if (sort === "name_asc" || sort === "name_desc") {
    return compareProductNames(a, b, sort === "name_asc" ? 1 : -1);
  }
  if (a.price !== b.price) return sort === "asc" ? a.price - b.price : b.price - a.price;
  return compareCodes(a.code, b.code);
};
const parseSortCursor = (cursor: string): SortKey | null => {
  try {
    const parsed = JSON.parse(cursor) as Partial<SortKey>;
    return typeof parsed.price === "number" && typeof parsed.code === "string"
      ? { price: parsed.price, name: typeof parsed.name === "string" ? parsed.name : "", code: parsed.code } : null;
  } catch { return null; }
};

// Unsorted: continue after the last emitted 1C code. Sorted: continue after
// the last emitted (price or name, code). Never after the end of a source
// batch — that would skip hits.
export function searchItemCursor(item: SearchItem, sort: SearchSortOrder): string {
  return sort === "none" ? item.code : JSON.stringify(sortKey(item, sort));
}

// Upper bound for one full scan: 1C returns at most 500 rows per call.
const MAX_SCAN_BATCHES = 12;

export async function searchProductFields<T extends SearchItem>(options: {
  query: string;
  /** Original input, retained when the matching query is corrected. */
  articleQuery?: string;
  fields: SearchField[];
  limit: number;
  cursor: string;
  sort: SearchSortOrder;
  fetchPage: (field: SearchField, cursor: string, limit: number, lookup: string) => Promise<SearchPage<T>>;
  matches?: (item: T) => boolean;
}): Promise<SearchPage<T>> {
  const sort = options.sort;
  // 1C's price-sorted mode can't be paged: it ignores the cursor and returns
  // no next_cursor (the source of "non-advancing cursor" errors). Sorted
  // searches therefore scan the unsorted, cursor-paged matches in full
  // (fetchPage must not request price sorting) and sort/page them here.
  // Exact slash articles also need the merged set: an analog can sort
  // before its source by code, but must come after it in the result.
  const articleQuery = options.articleQuery ?? options.query;
  const searchLists = options.fields.includes("article") && hasArticleSlash(articleQuery) &&
    canExpandSearchAnalogs("article", articleQuery);
  const scanAll = sort !== "none" || searchLists;
  // Some 1C articles contain internal spaces. Search both full spellings
  // as independent cursor streams and deduplicate by product code below.
  const compactQuery = options.query.replace(/\s+/g, "");
  const lookups = options.fields.flatMap(field => {
    const lookup = field === "article" || field === "code" ? compactQuery : options.query;
    return field === "article" && hasArticleSlash(options.query) && lookup !== options.query
      ? [{ field, lookup }, { field, lookup: options.query }]
      : [{ field, lookup }];
  });
  // On a cold catalog 1C stores the cross-reference list in the name.
  // Fetch candidates separately and verify whole parsed numbers locally.
  if (searchLists) lookups.push({ field: "name", lookup: compactQuery });
  const pages = await Promise.all(lookups.map(async ({ field, lookup }) => {
    const matches: T[] = [];
    let cursor = scanAll ? "" : options.cursor;
    let more = true;
    let batches = 0;
    const seenCursors = new Set([cursor]);
    let batchSize = scanAll ? 500 : Math.min(500, Math.max(32, Math.ceil((options.limit + 1) / 32) * 32));
    // Scan upstream fuzzy matches until the visible page is full (or, when
    // sorting, until the source ends). Filtering just one batch would hide
    // later matching products.
    while (more && (scanAll ? batches < MAX_SCAN_BATCHES : matches.length <= options.limit)) {
      const page = await options.fetchPage(field, cursor, batchSize, lookup);
      batches += 1;
      if (searchLists) matches.push(...page.items);
      else matches.push(...page.items.filter((item) => matchesSearchField(item, options.query, field, articleQuery) && (!options.matches || options.matches(item))));
      more = page.hasMore;
      if (more && (!page.items.length || !page.nextCursor || seenCursors.has(page.nextCursor))) {
        throw new Error("Search source returned a non-advancing cursor");
      }
      cursor = page.nextCursor;
      seenCursors.add(cursor);
      // Noisy upstream matches should not require hundreds of small requests.
      if (matches.length <= options.limit) batchSize = Math.min(500, batchSize * 4);
    }
    return { items: matches, hasMore: more };
  }));
  const unique = new Map<string, T>();
  for (const page of pages) for (const item of page.items) unique.set(item.code, item);
  let all = [...unique.values()];
  if (searchLists) {
    all = await matchSlashArticles(all, articleQuery, async lookup =>
      (await options.fetchPage("article", "", 32, lookup)).items
    );
    if (options.matches) all = all.filter(options.matches);
  } else if (sort === "none") {
    all.sort((a, b) => compareCodes(a.code, b.code));
  }
  let visible = all;
  if (sort !== "none") {
    all.sort((a, b) => compareSortKeys(sortKey(a, sort), sortKey(b, sort), sort));
    const after = options.cursor ? parseSortCursor(options.cursor) : null;
    if (after) visible = all.filter(item => compareSortKeys(sortKey(item, sort), after, sort) > 0);
  } else if (searchLists && options.cursor) {
    const after = all.findIndex(item => item.code === options.cursor);
    visible = after < 0 ? [] : all.slice(after + 1);
  }
  const items = visible.slice(0, options.limit);
  const sourceExhausted = pages.every((page) => !page.hasMore);
  // A full scan that hit MAX_SCAN_BATCHES pages through what it has;
  // it can't promise more without the unscanned tail.
  const hasMore = visible.length > options.limit || (!scanAll && !sourceExhausted);
  return {
    items, hasMore,
    nextCursor: hasMore && items.length ? searchItemCursor(items[items.length - 1], sort) : "",
    totalCount: sourceExhausted && (scanAll || !options.cursor) ? all.length : null,
  };
}

const CURSOR_PREFIX = "search-v1:";
export function encodeSearchCursor(query: string, cursor: string): string {
  return cursor ? CURSOR_PREFIX + JSON.stringify({ query, cursor }) : "";
}
export function decodeSearchCursor(value: string): { query: string; cursor: string } | null {
  if (!value.startsWith(CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(value.slice(CURSOR_PREFIX.length));
    return typeof parsed.query === "string" && typeof parsed.cursor === "string" ? parsed : null;
  } catch { return null; }
}

// Presentation only: retain the original name for matching and product URLs.
export function suggestionDisplayName(name: string): string {
  let depth = 0;
  let result = "";
  for (const char of name) {
    if (char === "(" || char === "（") { depth++; if (depth === 1) result += " "; }
    else if (char === ")" || char === "）") { depth = Math.max(0, depth - 1); }
    else if (depth === 0) result += char;
  }
  return normalizeSearchQuery(result);
}

// ── Relevance, spelling and article fallbacks ───────────────────────────────
// Used where the full match set is in memory (the snapshot index): ranking
// for the quick-search suggestions, and recoveries for a query that matched
// nothing.

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const queryTokens = (query: string) =>
  normalizeSearchQuery(query).toLowerCase().split(" ").filter(Boolean);

export type RankableItem = SearchItem & { quantity?: number; hasPrice?: boolean };

/** Higher is more relevant: an exact article/code first, then names that
 *  start with or contain the query words, then what can be bought now. */
export function scoreSearchMatch(item: RankableItem, query: string): number {
  const tokens = queryTokens(query);
  const whole = compact(query);
  if (!tokens.length || !whole) return 0;
  const name = normalizeSearchQuery(item.name || "").toLowerCase();
  const article = compact(item.article || "");
  const code = compact(item.code || "");
  let score = 0;
  if (article === whole || code === whole) score += 1000;
  else if (isNumericCodeQuery(whole) && withoutLetterPrefix(article) === whole) score += 900;
  else if (whole.length >= 3 && (matchesCodeKey(article, whole) || code.startsWith(whole))) score += 400;
  // A word also counts by its stem and е/о → і form ("свічки" ~ "Свіча",
  // "ремен" ~ "Ремінь"), as stemVariants searches.
  const forms = tokens.map((token) => {
    if (!/^[\p{L}]{5,}$/u.test(token)) return [token];
    const stem = token.slice(0, Math.max(4, token.length - 2));
    const lastVowel = Math.max(stem.lastIndexOf("е"), stem.lastIndexOf("о"));
    return lastVowel > 0
      ? [token, stem, `${stem.slice(0, lastVowel)}і${stem.slice(lastVowel + 1)}`]
      : [token, stem];
  });
  const startsWord = (form: string) => new RegExp(`(^|[\\s(/,-])${escapeRegExp(form)}`).test(name);
  if (forms[0].some((form) => name.startsWith(form))) score += 200;
  if (forms.every((variants) => variants.some((form) => name.includes(form)))) score += 150;
  for (const variants of forms) {
    if (variants.some(startsWord)) score += 40;
  }
  if ((item.producer || "").toLowerCase() && tokens.includes((item.producer || "").toLowerCase())) score += 60;
  if (typeof item.quantity === "number" && item.quantity > 0) score += 30;
  if ((typeof item.priceEuro === "number" && item.priceEuro > 0) || item.hasPrice === true) score += 20;
  return score;
}

/** Stable: equal scores keep their code order. */
export function rankSearchMatches<T extends RankableItem>(items: T[], query: string): T[] {
  return items
    .map((item, index) => ({ item, index, score: scoreSearchMatch(item, query) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

const WORD_PATTERN = /[\p{L}]{4,}/gu;

/** Word → how many products use it (names, producers, groups). */
export function buildSearchVocabulary(
  items: Array<SearchItem & { group?: string; subGroup?: string; category?: string }>
): Map<string, number> {
  const vocabulary = new Map<string, number>();
  for (const item of items) {
    const seen = new Set<string>();
    const text = [item.name, item.producer, item.group, item.subGroup, item.category].filter(Boolean).join(" ");
    for (const match of text.toLowerCase().matchAll(WORD_PATTERN)) seen.add(match[0]);
    for (const word of seen) vocabulary.set(word, (vocabulary.get(word) || 0) + 1);
  }
  return vocabulary;
}

// Optimal string alignment distance (a swap of neighbours counts as one),
// giving up once it exceeds `max`.
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prevPrev: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, prevPrev[j - 2] + 1);
      }
      row.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    prevPrev = prev;
    prev = row;
  }
  return prev[b.length];
}

/** The query with each unknown word (letters only, 4+) replaced by the
 *  closest catalog word — one edit for short words, two from 7 letters —
 *  preferring the more common word. Null when nothing changes. */
export function correctSearchSpelling(query: string, vocabulary: Map<string, number>): string | null {
  if (!vocabulary.size) return null;
  const tokens = queryTokens(query);
  let changed = false;
  const corrected = tokens.map((token) => {
    if (!/^[\p{L}]{4,}$/u.test(token) || vocabulary.has(token)) return token;
    const max = token.length >= 7 ? 2 : 1;
    let best: { word: string; distance: number; count: number } | null = null;
    for (const [word, count] of vocabulary) {
      if (Math.abs(word.length - token.length) > max) continue;
      const distance = editDistance(token, word, max);
      if (distance > max) continue;
      if (!best || distance < best.distance || (distance === best.distance && count > best.count)) {
        best = { word, distance, count };
      }
    }
    if (!best) return token;
    changed = true;
    return best.word;
  });
  return changed ? corrected.join(" ") : null;
}

/** Readings of a query with each longer word cut to its stem, for Ukrainian
 *  forms the catalog spells differently: "свічки" → "свіч" (catalog:
 *  "Свіча"), "ремен" → "ремі" (catalog: "Ремінь"; е/о → і alternation). */
export function stemVariants(query: string): string[] {
  const tokens = queryTokens(query);
  const stems = tokens.map((token) => {
    if (!/^[\p{L}]{5,}$/u.test(token)) return null;
    const stem = token.slice(0, Math.max(4, token.length - 2));
    const lastVowel = Math.max(stem.lastIndexOf("е"), stem.lastIndexOf("о"));
    const alternated = lastVowel > 0 ? `${stem.slice(0, lastVowel)}і${stem.slice(lastVowel + 1)}` : null;
    return { stem, alternated };
  });
  if (stems.every((entry) => !entry)) return [];
  const build = (pick: (entry: { stem: string; alternated: string | null }) => string | null) =>
    tokens.map((token, index) => (stems[index] ? pick(stems[index]!) ?? stems[index]!.stem : token)).join(" ");
  return [...new Set([build((entry) => entry.stem), build((entry) => entry.alternated)])]
    .filter((variant) => variant !== tokens.join(" "));
}
