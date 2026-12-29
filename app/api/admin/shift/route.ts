import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { checkRateLimit } from "app/api/_lib/rateLimit";
import {
  ShiftError,
  buildShiftInvoice,
  cancelShiftInvoice,
  findShiftProducts,
  getShiftSettings,
  listShiftInvoices,
  postShiftInvoice,
  type ShiftDraftLine,
} from "app/lib/shift-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Admin "Зміна" (app/admin/zmina): scan → 1C lookup, invoice preview, an
// unposted «Реалізація товарів» in 1C, today's invoices, «Оплачено» (post it)
// or cancel an unposted one. Payment is taken on the PrivatBank PAX terminal by
// hand — the site never moves money. Prices are computed server-side.

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const MAX_LINES = 100;
const MAX_QUANTITY = 1000;

const readText = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

const readLines = (value: unknown): ShiftDraftLine[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LINES) return null;
  const merged = new Map<string, number>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const code = readText((entry as Record<string, unknown>).code, 40);
    const quantity = Number((entry as Record<string, unknown>).quantity);
    if (!code || !Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_QUANTITY) return null;
    merged.set(code, Math.round(((merged.get(code) || 0) + quantity) * 1000) / 1000);
  }
  return [...merged].map(([code, quantity]) => ({ code, quantity }));
};

const failure = (error: unknown) => {
  if (error instanceof ShiftError) return json({ ok: false, error: error.message }, error.status);
  console.error("[admin-shift]", error instanceof Error ? error.message : error);
  return json({ ok: false, error: "1С тимчасово недоступна" }, 503);
};

export async function GET(request: NextRequest) {
  if (!(await verifyAdminRequest(request))) return json({ ok: false, error: "Доступ заборонено" }, 403);
  const rate = checkRateLimit({ req: request, key: "admin-shift-read", limit: 120, windowMs: 60_000 });
  if (!rate.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);

  const params = request.nextUrl.searchParams;
  try {
    switch (params.get("view")) {
      case "find": {
        const value = readText(params.get("q"), 100);
        if (value.length < 2) return json({ ok: false, error: "Введіть щонайменше 2 символи" }, 400);
        return json({ ok: true, ...(await findShiftProducts(value)) });
      }
      case "invoices": {
        const days = Math.min(31, Math.max(1, Math.round(Number(params.get("days")) || 1)));
        return json({ ok: true, items: await listShiftInvoices(days) });
      }
      case "settings":
        return json({ ok: true, settings: await getShiftSettings() });
      default:
        return json({ ok: false, error: "Невідомий запит" }, 400);
    }
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Доступ заборонено" }, 403);
  const rate = checkRateLimit({ req: request, key: "admin-shift-write", limit: 40, windowMs: 60_000 });
  if (!rate.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "Невірний запит" }, 400);
  }

  try {
    switch (body.op) {
      case "preview":
      case "write": {
        const lines = readLines(body.lines);
        if (!lines) return json({ ok: false, error: "Перевірте товари й кількість у накладній" }, 400);
        const write = body.op === "write";
        const key = readText(body.key, 40);
        if (write && !/^[0-9A-Za-z-]{8,40}$/.test(key)) {
          return json({ ok: false, error: "Немає ключа запиту, оновіть сторінку" }, 400);
        }
        const note = readText(body.comment, 160);
        const comment = [admin.email, note].filter(Boolean).join(" · ");
        const promo = body.promo !== false;
        const result = await buildShiftInvoice(lines, { write, promo, key: write ? key : undefined, comment });
        if (write && result.written) {
          console.info("[admin-shift] invoice", result.invoice.number, result.invoice.sum, admin.email);
        }
        return json({ ok: result.problems.length === 0, ...result });
      }
      case "post": {
        const id = readText(body.id, 40);
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: "Невірна накладна" }, 400);
        const invoice = await postShiftInvoice(id);
        console.info("[admin-shift] posted invoice", invoice.number, invoice.sum, admin.email);
        return json({ ok: true, invoice });
      }
      case "cancel": {
        const id = readText(body.id, 40);
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: "Невірна накладна" }, 400);
        const invoice = await cancelShiftInvoice(id);
        console.info("[admin-shift] cancelled invoice", invoice.number, admin.email);
        return json({ ok: true, invoice });
      }
      default:
        return json({ ok: false, error: "Невідома дія" }, 400);
    }
  } catch (error) {
    return failure(error);
  }
}
