import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { checkRateLimit } from "app/api/_lib/rateLimit";
import { readAdminProductState } from "app/lib/admin-product-state";

export const runtime = "nodejs";

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

// GET ?code=<1C code>: the product's current values straight from 1C (one
// uncached exact read), so an edit form starts from what 1C holds now rather
// than a cached page. Admin-only — the answer carries the purchase price.
export async function GET(request: NextRequest) {
  const limit = checkRateLimit({ req: request, key: "admin-product-state", limit: 60, windowMs: 60_000 });
  if (!limit.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);
  if (!(await verifyAdminRequest(request))) return json({ ok: false, error: "Доступ заборонено" }, 403);

  const code = request.nextUrl.searchParams.get("code")?.trim() ?? "";
  if (!code || code.length > 32) return json({ ok: false, error: "Не вказано товар" }, 400);

  const state = await readAdminProductState(code);
  if (!state) return json({ ok: false, error: "1С не відповіла, показано дані сторінки" }, 503);
  return json({ ok: true, product: state });
}
