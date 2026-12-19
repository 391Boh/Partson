import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { clearAllOneCCache } from "app/api/_lib/oneC";
import { checkRateLimit } from "app/api/_lib/rateLimit";
import { clearCatalogPageRouteCache } from "app/lib/catalog-page-route-cache";
import { recordCatalogChange } from "app/lib/catalog-change-log";
import {
  diffImportRow,
  IMPORT_FIELDS,
  MAX_IMPORT_ROWS,
  type CatalogCsvProduct,
  type ImportRow,
} from "app/lib/catalog-csv";
import { fetchCatalogProductsByCodes, invalidateFullCatalogSnapshot } from "app/lib/catalog-server";

export const runtime = "nodejs";

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

const BATCH = 50;

// Rows parsed in the browser; checked again here, since any admin client
// could send them.
const readRows = (value: unknown): ImportRow[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_IMPORT_ROWS) return null;
  const rows: ImportRow[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const source = item as Record<string, unknown>;
    const code = typeof source.code === "string" ? source.code.trim() : "";
    if (!code || code.length > 32) return null;
    const row: ImportRow = { line: Number(source.line) || 0, code };
    for (const field of IMPORT_FIELDS) {
      const raw = source[field];
      if (raw === undefined) continue;
      if (field === "name" || field === "producer") {
        if (typeof raw !== "string" || !raw.trim() || raw.length > 300) return null;
        row[field] = raw.trim();
      } else {
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
        if (field === "quantity" && !Number.isSafeInteger(raw)) return null;
        row[field] = raw;
      }
    }
    rows.push(row);
  }
  return rows;
};

// POST {action: "preview", rows}: what each row would change on the product
// as 1C holds it now (purchase price included), read in batches of 50 codes
// — 1 request per 50 rows. Nothing is written; the admin panel then saves the
// changed rows one by one through /api/product-update in bulk mode, with the
// values shown here as `expected`, so a change made meanwhile is not lost.
//
// POST {action: "finish", applied, failed, conflicts}: the import is over:
// drop the catalog caches once (bulk saves skip that per row) and journal it.
export async function POST(request: NextRequest) {
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Доступ заборонено" }, 403);
  const limit = checkRateLimit({ req: request, key: "admin-catalog-import", limit: 30, windowMs: 60_000 });
  if (!limit.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (body?.action === "finish") {
    const count = (key: string) => (typeof body[key] === "number" && Number.isFinite(body[key]) ? (body[key] as number) : 0);
    clearAllOneCCache();
    clearCatalogPageRouteCache();
    invalidateFullCatalogSnapshot();
    try {
      revalidateTag("product-page-data", { expire: 0 });
      revalidatePath("/katalog", "page");
    } catch {
      // outside a request context (tests)
    }
    if (count("applied") + count("failed") + count("conflicts") > 0) {
      void recordCatalogChange({
        action: "catalog.import",
        actor: admin.email,
        details: `Імпорт CSV: збережено ${count("applied")}, помилок ${count("failed")}, змінено в 1С іншими ${count("conflicts")}`,
        count: count("applied"),
      });
    }
    return json({ ok: true });
  }

  if (body?.action !== "preview") return json({ ok: false, error: "Невідома дія" }, 400);
  const rows = readRows(body.rows);
  if (!rows) return json({ ok: false, error: `Некоректні рядки (до ${MAX_IMPORT_ROWS})` }, 400);

  const current = new Map<string, CatalogCsvProduct & { article?: string }>();
  for (let index = 0; index < rows.length; index += BATCH) {
    const codes = rows.slice(index, index + BATCH).map((row) => row.code);
    const found = await fetchCatalogProductsByCodes(codes, { includeCostPrice: true, cacheTtlMs: 0, timeoutMs: 15_000 });
    if (!found) return json({ ok: false, error: "1С не відповіла на пакетне читання, спробуйте пізніше" }, 503);
    for (const [key, product] of found) {
      current.set(key.toLowerCase(), {
        code: product.code,
        article: product.article,
        name: product.name,
        producer: product.producer,
        priceEuro: typeof product.priceEuro === "number" ? product.priceEuro : null,
        costPriceEuro: typeof product.costPriceEuro === "number" ? product.costPriceEuro : null,
        quantity: product.quantity,
      });
    }
  }

  const items = rows.map((row) => {
    const product = current.get(row.code.toLowerCase());
    if (!product) return { line: row.line, code: row.code, found: false, changes: [], warnings: [] };
    const changes = diffImportRow(row, product);
    const price = row.priceEuro ?? product.priceEuro ?? null;
    const cost = row.costPriceEuro ?? product.costPriceEuro ?? null;
    const warnings: string[] = [];
    if (changes.some((change) => change.field === "priceEuro" || change.field === "costPriceEuro")) {
      if (typeof price === "number" && typeof cost === "number" && price > 0 && price < cost) {
        warnings.push("ціна продажу нижча за закупівлю");
      }
      if (row.priceEuro === 0) warnings.push("ціна 0 — товар зникне з продажу");
    }
    return {
      line: row.line,
      code: row.code,
      found: true,
      name: product.name,
      article: product.article,
      current: {
        name: product.name,
        article: product.article,
        producer: product.producer,
        priceEuro: product.priceEuro ?? null,
        costPriceEuro: product.costPriceEuro ?? null,
        quantity: product.quantity ?? null,
      },
      changes,
      warnings,
    };
  });
  return json({ ok: true, items });
}
