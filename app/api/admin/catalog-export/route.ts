import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { checkRateLimit } from "app/api/_lib/rateLimit";
import { recordCatalogChange } from "app/lib/catalog-change-log";
import { buildCatalogCsv } from "app/lib/catalog-csv";
import { getSnapshotProductsForExport, scanCatalogWithCostPrices } from "app/lib/catalog-server";

export const runtime = "nodejs";

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

const facet = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

// GET ?cost=1&group=&producer=&inStock=1: the catalog as a CSV for Excel.
// Without cost it reads the warm snapshot (no 1C call); with the purchase
// price it walks 1C once (~30 requests), so that variant is rate-limited.
export async function GET(request: NextRequest) {
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Доступ заборонено" }, 403);

  const params = request.nextUrl.searchParams;
  const includeCostPrice = params.get("cost") === "1";
  const limit = checkRateLimit({
    req: request,
    key: includeCostPrice ? "admin-catalog-export-cost" : "admin-catalog-export",
    limit: includeCostPrice ? 3 : 20,
    windowMs: includeCostPrice ? 10 * 60_000 : 60_000,
  });
  if (!limit.ok) {
    return json({ ok: false, error: includeCostPrice ? "Експорт із закупівлею — не частіше 3 разів на 10 хвилин" : "Забагато запитів, спробуйте за хвилину" }, 429);
  }

  let products;
  try {
    products = includeCostPrice ? await scanCatalogWithCostPrices() : await getSnapshotProductsForExport();
  } catch (error) {
    console.warn("[catalog-export] failed:", error instanceof Error ? error.message : error);
    return json({ ok: false, error: "1С не віддала каталог, спробуйте пізніше" }, 503);
  }

  const group = facet(params.get("group"));
  const producer = facet(params.get("producer"));
  const inStock = params.get("inStock") === "1";
  const selected = products
    .filter((product) => !group || facet(product.group) === group || facet(product.subGroup) === group)
    .filter((product) => !producer || facet(product.producer) === producer)
    .filter((product) => !inStock || product.quantity > 0)
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  if (includeCostPrice) {
    void recordCatalogChange({
      action: "catalog.export",
      actor: admin.email,
      details: `CSV із закупівельними цінами: ${selected.length} товарів`,
      count: selected.length,
    }).catch(() => undefined);
  }

  const csv = buildCatalogCsv(selected, { includeCostPrice });
  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="partson-catalog-${stamp}${includeCostPrice ? "-cost" : ""}.csv"`,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
