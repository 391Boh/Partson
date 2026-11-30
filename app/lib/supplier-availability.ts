import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

// Products the store doesn't stock but the supplier (VITOL) can deliver now.
// scripts/sync-vitol.ts writes their 1C codes on every run (cron, every 6 h);
// such products are sellable with a longer handling time
// (SUPPLIER_HANDLING_DAYS) instead of being "out of stock" in the product
// structured data and the Merchant/Meta catalog feed.
const AVAILABLE_FILE = path.join(
  (process.env.VITOL_DATA_DIR || "").trim() || "/var/lib/partson/vitol",
  "available-codes.json"
);
const CACHE_TTL_MS = 10 * 60 * 1000;
// The cron refreshes it every 6 hours: an older list means the sync stopped,
// and stale supplier stock must not be advertised as available.
const MAX_LIST_AGE_MS = 36 * 60 * 60 * 1000;

let cache: { loadedAt: number; codes: Set<string> } | null = null;
let loading: Promise<Set<string>> | null = null;

const load = async (): Promise<Set<string>> => {
  try {
    const parsed = JSON.parse(await readFile(AVAILABLE_FILE, "utf8")) as {
      generatedAt?: string;
      codes?: unknown;
    };
    const generatedAt = Date.parse(parsed.generatedAt || "");
    if (!Number.isFinite(generatedAt) || Date.now() - generatedAt > MAX_LIST_AGE_MS) return new Set();
    return new Set(
      Array.isArray(parsed.codes)
        ? parsed.codes.filter((code): code is string => typeof code === "string").map((code) => code.trim())
        : []
    );
  } catch {
    return new Set();
  }
};

/** 1C codes of products the supplier can deliver now (empty when unknown). */
export async function getSupplierAvailableCodes(): Promise<Set<string>> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return cache.codes;
  loading ??= load()
    .then((codes) => {
      cache = { loadedAt: Date.now(), codes };
      return codes;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export async function isSupplierAvailable(code: string | null | undefined): Promise<boolean> {
  const normalized = (code || "").trim();
  if (!normalized) return false;
  return (await getSupplierAvailableCodes()).has(normalized);
}
