// Explains why a catalog search result matched a part-number query, for the
// read-only production check (scripts/check-production.mjs).
//
// Keys keep the slash: "AP149/1" and "AP1491" are different numbers. Only
// case and whitespace are ignored.

export const codeKey = (value) => String(value ?? "").replace(/\s+/g, "").toUpperCase();

// A "/"-piece starts a new code only when it is a full code itself: 4+
// characters with a digit, not a variant tail like "2-2X". "AP149/2-2X",
// "LX925/S" and "C3093/1" stay single codes.
const startsNewCode = (piece) => {
  const key = codeKey(piece);
  return key.length >= 4 && /\d/.test(key) && !/^\d{1,2}-/.test(key);
};

// Codes listed in "(...)" groups of a product name. An unclosed group at the
// end of a truncated name still counts.
export function listedCodes(name) {
  const codes = [];
  for (const match of String(name ?? "").matchAll(/\(([^()]*)(?:\)|$)/g)) {
    for (const segment of match[1].split(/[,;]/)) {
      const run = [];
      for (const raw of segment.split("/")) {
        const piece = raw.trim();
        if (!piece) continue;
        if (!run.length || startsNewCode(piece)) run.push(piece);
        else run[run.length - 1] += `/${piece}`;
      }
      codes.push(...run.map(codeKey).filter(Boolean));
    }
  }
  return [...new Set(codes)];
}

// A code that only shares digits with the query: one is a prefix of the other
// ("AP149" in "AP149/10"), or they are equal once slashes are dropped
// ("AP1491" vs "AP149/1").
const isFractional = (code, query) => {
  if (!code || code === query) return false;
  const bare = (value) => value.replace(/[/\\]/g, "");
  return (
    (code.length >= 4 && query.startsWith(code)) ||
    code.startsWith(query) ||
    bare(code) === bare(query) ||
    bare(code).startsWith(bare(query)) ||
    (bare(code).length >= 4 && bare(query).startsWith(bare(code)))
  );
};

/**
 * @param {string} query  raw query as typed
 * @param {Array<{code:string, article?:string, name?:string, producer?:string}>} items
 * @returns {Array<{code, article, name, producer, reason, detail, flagged, flag}>}
 */
export function classifySearchResults(query, items) {
  const q = codeKey(query);
  const rows = items.map((item) => ({
    item,
    articleKey: codeKey(item.article),
    listed: listedCodes(item.name),
  }));
  const exact = new Map();
  for (const row of rows) {
    if (row.articleKey && row.articleKey === q) exact.set(row.item.code, { reason: "article", detail: `артикул ${row.item.article}` });
    else if (row.listed.includes(q)) exact.set(row.item.code, { reason: "name-list", detail: `назва містить ${q}` });
  }
  const exactRows = rows.filter((row) => exact.has(row.item.code));
  const exactArticles = new Map(exactRows.filter((row) => row.articleKey).map((row) => [row.articleKey, row.item]));
  const exactListed = new Map();
  for (const row of exactRows) for (const code of row.listed) if (!exactListed.has(code)) exactListed.set(code, row.item);

  return rows.map((row) => {
    const base = {
      code: row.item.code,
      article: row.item.article ?? "",
      name: row.item.name ?? "",
      producer: row.item.producer ?? "",
    };
    const direct = exact.get(row.item.code);
    if (direct) return { ...base, ...direct, flagged: false, flag: "" };
    const listedBy = row.articleKey ? exactListed.get(row.articleKey) : undefined;
    if (listedBy) {
      return { ...base, reason: "analog", detail: `артикул ${row.item.article} є в списку ${listedBy.article || listedBy.code}`, flagged: false, flag: "" };
    }
    const listsExact = row.listed.find((code) => exactArticles.has(code));
    if (listsExact) {
      return { ...base, reason: "analog", detail: `назва містить артикул точного збігу ${listsExact}`, flagged: false, flag: "" };
    }
    const fractional = [row.articleKey, ...row.listed].find((code) => isFractional(code, q));
    if (fractional) {
      return { ...base, reason: "partial", detail: `лише частковий номер ${fractional}`, flagged: true, flag: "partial" };
    }
    return { ...base, reason: "unexplained", detail: "збіг не пояснюється артикулом чи списком у назві (можливо реєстр аналогів 1С або опис)", flagged: true, flag: "unexplained" };
  });
}
