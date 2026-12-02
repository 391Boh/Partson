import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { checkRateLimit } from "app/api/_lib/rateLimit";
import { recordCatalogChange } from "app/lib/catalog-change-log";
import { CatalogAdminError, markCatalogProductsDeleted } from "app/lib/catalog-admin-server";

export const runtime = "nodejs";

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

const readCode = (value: unknown) =>
  typeof value === "string" && value.trim() && value.trim().length <= 32 ? value.trim() : "";

const readLabel = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 160) : "";

// POST {code, restore?, name?}: marks one product for deletion in 1C (or
// clears the mark with restore: true). Reversible — nothing is erased.
export async function POST(request: NextRequest) {
  const limit = checkRateLimit({ req: request, key: "admin-product-delete", limit: 30, windowMs: 60_000 });
  if (!limit.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);

  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Доступ заборонено" }, 403);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const code = readCode(body?.code);
  if (!code) return json({ ok: false, error: "Не вказано товар" }, 400);
  const restore = body?.restore === true;

  try {
    const [item] = await markCatalogProductsDeleted([code], !restore);
    if (!item?.ok) {
      return json({ ok: false, error: item?.message === "не знайдено" ? "Товар не знайдено в 1С" : item?.message || "1С не змінила товар" }, 422);
    }
    void recordCatalogChange({
      action: restore ? "product.restore" : "product.delete",
      actor: admin.email,
      target: readLabel(body?.name) || code,
      code,
      details: restore ? "Знято позначку на видалення в 1С" : "Позначено на видалення в 1С (можна відновити)",
    });
    return json({ ok: true, code, deleted: !restore });
  } catch (error) {
    return error instanceof CatalogAdminError
      ? json({ ok: false, error: error.message }, error.status)
      : json({ ok: false, error: restore ? "Не вдалося відновити товар" : "Не вдалося видалити товар" }, 503);
  }
}
