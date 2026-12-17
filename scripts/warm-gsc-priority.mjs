import { readFile } from "node:fs/promises";

// Search Console's Pages report starts with URL and clicks. Ignore the
// localized headers and the remaining columns (including decimal commas).
const firstColumns = /^\s*(?:"((?:[^"]|"")*)"|([^",;\t]+))([,;\t])\s*(?:"([0-9\s]+)"|(\d+))\s*(?:\3|$)/u;

export async function prioritizeByClicks(entries, filename) {
  const rows = (await readFile(filename, "utf8")).trim().split(/\r?\n/);
  const clicks = new Map();
  for (const [i, row] of rows.entries()) {
    if (!row.trim()) continue;
    const match = firstColumns.exec(row);
    if (!match && i === 0) continue;
    if (!match) throw new Error(`Invalid GSC Pages CSV at line ${i + 1}: expected URL, clicks`);
    const url = new URL((match[1] ?? match[2]).trim());
    const count = Number((match[4] ?? match[5]).replace(/\s/g, ""));
    if (!/^https?:$/.test(url.protocol) || !Number.isSafeInteger(count)) {
      throw new Error(`Invalid GSC page or click count at line ${i + 1}`);
    }
    const key = url.pathname + url.search;
    clicks.set(key, (clicks.get(key) ?? 0) + count);
  }

  // Never enqueue URLs from the file. Even a staging run uses only pages
  // already selected from the target sitemap, keeping its order for ties.
  const ranked = entries.map((entry) => {
    const url = new URL(entry.page);
    return { entry, count: clicks.get(url.pathname + url.search) };
  });
  if (!ranked.some(({ count }) => count !== undefined)) {
    throw new Error("No GSC URLs matched the selected sitemaps");
  }
  ranked.sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
  return ranked.map(({ entry }) => entry);
}
