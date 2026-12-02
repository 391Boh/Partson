import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { checkRateLimit } from "app/api/_lib/rateLimit";
import { recordCatalogChange } from "app/lib/catalog-change-log";
import {
  CatalogAdminError,
  invalidateCatalogPrices,
  runPricingAction,
  type PricingOneCAction,
} from "app/lib/catalog-admin-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Admin "Огляд → Ціни й аналітика": a thin, validated proxy to the 1C
// pricing/analytics actions. Reports are read-only GETs; markup rules and
// the bulk repricing are POSTs and land in the catalog change journal.

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const SALES_SLICES = ["товар", "група", "розділ", "виробник", "канал", "магазин", "день", "місяць"] as const;
const SALES_SORTS = ["виручка", "маржа", "кількість"] as const;

const isDay = (value: string | null): value is string => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
const readInt = (value: unknown, min: number, max: number, fallback: number) => {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
};
const readMoney = (value: unknown, max: number) => {
  const number = typeof value === "number" ? value : Number(String(value ?? "").replace(",", "."));
  return Number.isFinite(number) && number >= 0 && number <= max ? Math.round(number * 100) / 100 : null;
};
const readCode = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= 40 ? value.trim() : "";
const readCodes = (value: unknown, max: number) =>
  Array.isArray(value) ? [...new Set(value.map(readCode).filter(Boolean))].slice(0, max) : [];
const readText = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

const failure = (error: unknown, fallback: string) => {
  if (error instanceof CatalogAdminError) return json({ ok: false, error: error.message }, error.status);
  console.error("[admin-pricing]", error instanceof Error ? error.message : error);
  return json({ ok: false, error: fallback }, 503);
};

const readRequest = (params: URLSearchParams): { action: PricingOneCAction; body: Record<string, unknown> } | null => {
  switch (params.get("view")) {
    case "rules":
      return { action: "ПравилаНацінки", body: {} };
    case "history": {
      const body: Record<string, unknown> = { Ліміт: readInt(params.get("limit"), 1, 1000, 100) };
      const code = readCode(params.get("code"));
      const article = readCode(params.get("article"));
      if (code) body.Код = code;
      else if (article) body.Артикул = article;
      if (isDay(params.get("from"))) body.ДатаВід = params.get("from");
      return { action: "ІсторіяЦін", body };
    }
    case "sales": {
      const slice = params.get("slice") || "товар";
      const sort = params.get("sort") || "виручка";
      const body: Record<string, unknown> = {
        Розріз: (SALES_SLICES as readonly string[]).includes(slice) ? slice : "товар",
        Сортування: (SALES_SORTS as readonly string[]).includes(sort) ? sort : "виручка",
        Ліміт: readInt(params.get("limit"), 1, 500, 50),
      };
      if (isDay(params.get("from"))) body.ДатаВід = params.get("from");
      if (isDay(params.get("to"))) body.ДатаДо = params.get("to");
      return { action: "АналітикаПродажів", body };
    }
    case "dead":
      return {
        action: "Неліквід",
        body: { Днів: readInt(params.get("days"), 7, 1095, 90), Ліміт: readInt(params.get("limit"), 1, 500, 100) },
      };
    case "quality":
      return {
        action: "ЯкістьКаталогу",
        body: { МінМаржа: readInt(params.get("minMargin"), 0, 90, 10), Ліміт: readInt(params.get("limit"), 1, 100, 20) },
      };
    default:
      return null;
  }
};

// GET ?view=rules | history(&code|&article,&from,&limit) | sales(&from,&to,&slice,&sort,&limit)
//     | dead(&days,&limit) | quality(&minMargin,&limit)
export async function GET(request: NextRequest) {
  if (!(await verifyAdminRequest(request))) return json({ ok: false, error: "Доступ заборонено" }, 403);
  const rate = checkRateLimit({ req: request, key: "admin-pricing-read", limit: 40, windowMs: 60_000 });
  if (!rate.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);

  const query = readRequest(request.nextUrl.searchParams);
  if (!query) return json({ ok: false, error: "Невідомий звіт" }, 400);
  try {
    const result = await runPricingAction(query.action, query.body);
    return json({ ok: true, ...result });
  } catch (error) {
    return failure(error, "1С не відповіла — спробуйте ще раз");
  }
}

const ruleKey = (body: Record<string, unknown> | null) => {
  const key: Record<string, unknown> = {};
  const groupCode = readCode(body?.groupCode);
  const producerId = readCode(body?.producerId);
  const purchaseFrom = readMoney(body?.purchaseFrom ?? 0, 1_000_000);
  if (purchaseFrom === null) return null;
  if (groupCode) key.КодГрупи = groupCode;
  if (producerId) key.ВиробникІд = producerId;
  key.ЗакупкаВід = purchaseFrom;
  return key;
};

const ruleLabel = (body: Record<string, unknown> | null) =>
  [readText(body?.groupName, 80) || "усі групи", readText(body?.producerName, 80) || "усі виробники"].join(" · ");

// POST {op:"saveRule", groupCode?, producerId?, purchaseFrom?, markupPercent, minMarkup?, comment?}
//      {op:"deleteRule", groupCode?, producerId?, purchaseFrom?}
//      {op:"reprice", apply?, groupCode?, producerId?, codes?, excludeGroups?, allowDecrease?, limit?}
export async function POST(request: NextRequest) {
  const rate = checkRateLimit({ req: request, key: "admin-pricing-write", limit: 20, windowMs: 60_000 });
  if (!rate.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Доступ заборонено" }, 403);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const op = body?.op;

  try {
    if (op === "saveRule" || op === "deleteRule") {
      const key = ruleKey(body);
      if (!key) return json({ ok: false, error: "Некоректний поріг закупки" }, 400);
      if (op === "deleteRule") {
        const result = await runPricingAction("ВидалитиПравилоНацінки", key);
        void recordCatalogChange({
          action: "pricing.rule",
          actor: admin.email,
          target: ruleLabel(body),
          details: `Видалено правило націнки${Number(key.ЗакупкаВід) > 0 ? `, закупка від ${key.ЗакупкаВід} €` : ""}`,
        });
        return json({ ok: true, ...result });
      }
      const markup = readMoney(body?.markupPercent, 1000);
      const minMarkup = readMoney(body?.minMarkup ?? 0, 100_000);
      if (markup === null) return json({ ok: false, error: "Націнка має бути від 0 до 1000%" }, 400);
      if (minMarkup === null) return json({ ok: false, error: "Некоректна мінімальна націнка" }, 400);
      const comment = readText(body?.comment, 150);
      const result = await runPricingAction("ЗаписатиПравилоНацінки", {
        ...key,
        Націнка: markup,
        МінНацінка: minMarkup,
        Коментар: comment,
      });
      void recordCatalogChange({
        action: "pricing.rule",
        actor: admin.email,
        target: ruleLabel(body),
        details: `Націнка ${markup}%${minMarkup > 0 ? `, не менше ${minMarkup} €` : ""}${
          Number(key.ЗакупкаВід) > 0 ? `, закупка від ${key.ЗакупкаВід} €` : ""
        }${comment ? ` — ${comment}` : ""}`,
      });
      return json({ ok: true, ...result });
    }

    if (op === "reprice") {
      const apply = body?.apply === true;
      const params: Record<string, unknown> = {
        Записати: apply,
        ДозволитиЗниження: body?.allowDecrease !== false,
        Ліміт: readInt(body?.limit, 1, 2000, 300),
      };
      const groupCode = readCode(body?.groupCode);
      const producerId = readCode(body?.producerId);
      const codes = readCodes(body?.codes, 2000);
      const exclude = readCodes(body?.excludeGroups, 100);
      if (groupCode) params.КодГрупи = groupCode;
      if (producerId) params.ВиробникІд = producerId;
      if (codes.length) params.Коди = codes;
      if (exclude.length) params.ВиключитиГрупи = exclude;

      const result = await runPricingAction("РозрахуватиЦіни", params);
      const summary = (result.summary || {}) as Record<string, number>;
      if (apply && Number(summary.written) > 0) {
        invalidateCatalogPrices();
        void recordCatalogChange({
          action: "pricing.reprice",
          actor: admin.email,
          target: readText(body?.scopeLabel, 160) || "Увесь каталог",
          count: Number(summary.written),
          details: `Ціни за правилами націнки: ↑ ${summary.increase ?? 0}, ↓ ${summary.decrease ?? 0}, записано ${
            summary.written
          }${Number(summary.errors) > 0 ? `, помилок ${summary.errors}` : ""}`,
        });
      }
      return json({ ok: true, ...result });
    }
  } catch (error) {
    // A timed-out bulk write keeps running in 1C: drop the price caches anyway.
    if (op === "reprice" && body?.apply === true) invalidateCatalogPrices();
    return failure(
      error,
      op === "reprice" && body?.apply === true
        ? "1С не встигла відповісти — ціни могли записатися частково. Оновіть попередній перегляд."
        : "1С не відповіла — спробуйте ще раз"
    );
  }

  return json({ ok: false, error: "Невідома дія" }, 400);
}
