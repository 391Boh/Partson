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
import {
  deletePricingRule,
  listPriceHistory,
  listPricingRules,
  recordPriceHistory,
  savePricingRule,
  type PricingRule,
} from "app/lib/pricing-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Admin "Огляд → Ціни й маржа".
// - Reports (sales/margin, dead stock, catalog quality) and repricing run in 1C.
// - Markup rules and price history are kept in Firestore (app/lib/pricing-store.ts);
//   the rules are sent to 1C with every repricing run.
// Rule edits and bulk repricing are written to the catalog change journal.

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const SALES_SLICES = ["товар", "група", "розділ", "виробник", "магазин", "день", "місяць"] as const;
const SALES_SORTS = ["виручка", "маржа", "кількість"] as const;
const REPRICE_WRITE_LIMIT = 5000;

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

const readReport = (params: URLSearchParams): { action: PricingOneCAction; body: Record<string, unknown> } | null => {
  switch (params.get("view")) {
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

const historyResponse = async (params: URLSearchParams) => {
  const query = readCode(params.get("code")) || readCode(params.get("article"));
  const byCode = Boolean(readCode(params.get("code")));
  const fromMs = Date.now() - 30 * 86_400_000;
  const limit = readInt(params.get("limit"), 1, 500, 200);
  const items = await listPriceHistory({
    ...(query ? (byCode ? { code: query } : { article: query }) : {}),
    fromMs,
    limit,
  });
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.source, (counts.get(item.source) || 0) + 1);
  return json({
    ok: true,
    currency: "EUR",
    from: query ? "" : new Date(fromMs).toISOString().slice(0, 10),
    article: query,
    bySource: [...counts].map(([source, count]) => ({ source, count })),
    items,
  });
};

// GET ?view=rules | history(&code|&article,&limit) | sales(&from,&to,&slice,&sort,&limit)
//     | dead(&days,&limit) | quality(&minMargin,&limit)
export async function GET(request: NextRequest) {
  if (!(await verifyAdminRequest(request))) return json({ ok: false, error: "Доступ заборонено" }, 403);
  const rate = checkRateLimit({ req: request, key: "admin-pricing-read", limit: 40, windowMs: 60_000 });
  if (!rate.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);

  const params = request.nextUrl.searchParams;
  try {
    if (params.get("view") === "rules") return json({ ok: true, currency: "EUR", items: await listPricingRules() });
    if (params.get("view") === "history") return await historyResponse(params);
  } catch (error) {
    return failure(error, "Не вдалося прочитати дані");
  }

  const report = readReport(params);
  if (!report) return json({ ok: false, error: "Невідомий звіт" }, 400);
  try {
    const result = await runPricingAction(report.action, report.body);
    return json({ ok: true, ...result });
  } catch (error) {
    return failure(error, "1С не відповіла — спробуйте ще раз");
  }
}

const readRuleKey = (body: Record<string, unknown> | null) => {
  const purchaseFrom = readMoney(body?.purchaseFrom ?? 0, 1_000_000);
  if (purchaseFrom === null) return null;
  return { groupCode: readCode(body?.groupCode), producerId: readCode(body?.producerId), purchaseFrom };
};

const ruleLabel = (rule: Pick<PricingRule, "groupName" | "producerName">) =>
  [rule.groupName || "усі групи", rule.producerName || "усі виробники"].join(" · ");

const rulesForOneC = (rules: PricingRule[]) =>
  rules.map((rule) => ({
    КодГрупи: rule.groupCode,
    ВиробникІд: rule.producerId,
    ЗакупкаВід: rule.purchaseFrom,
    Націнка: rule.markupPercent,
    МінНацінка: rule.minMarkup,
  }));

type RepriceItem = {
  code: string; article: string; purchase: number; promo?: number; current: number; next: number; written: boolean;
};

// POST {op:"saveRule", groupCode?, groupName?, producerId?, producerName?, purchaseFrom?, markupPercent, minMarkup?, comment?}
//      {op:"deleteRule", groupCode?, producerId?, purchaseFrom?, groupName?, producerName?}
//      {op:"reprice", apply?, groupCode?, producerId?, codes?, excludeGroups?, allowDecrease?, limit?, scopeLabel?}
export async function POST(request: NextRequest) {
  const rate = checkRateLimit({ req: request, key: "admin-pricing-write", limit: 20, windowMs: 60_000 });
  if (!rate.ok) return json({ ok: false, error: "Забагато запитів, спробуйте за хвилину" }, 429);
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Доступ заборонено" }, 403);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const op = body?.op;

  try {
    if (op === "saveRule" || op === "deleteRule") {
      const key = readRuleKey(body);
      if (!key) return json({ ok: false, error: "Некоректний поріг закупки" }, 400);
      const names = { groupName: readText(body?.groupName, 120), producerName: readText(body?.producerName, 120) };
      if (op === "deleteRule") {
        if (!(await deletePricingRule(key))) return json({ ok: false, error: "Правило не знайдено" }, 404);
        void recordCatalogChange({
          action: "pricing.rule",
          actor: admin.email,
          target: ruleLabel(names),
          details: `Видалено правило націнки${key.purchaseFrom > 0 ? `, закупка від ${key.purchaseFrom} €` : ""}`,
        });
        return json({ ok: true, items: await listPricingRules() });
      }
      const markup = readMoney(body?.markupPercent, 1000);
      const minMarkup = readMoney(body?.minMarkup ?? 0, 100_000);
      if (markup === null) return json({ ok: false, error: "Націнка має бути від 0 до 1000%" }, 400);
      if (minMarkup === null) return json({ ok: false, error: "Некоректна мінімальна націнка" }, 400);
      const comment = readText(body?.comment, 150);
      await savePricingRule(
        {
          ...key,
          groupName: key.groupCode ? names.groupName : "",
          producerName: key.producerId ? names.producerName : "",
          markupPercent: markup,
          minMarkup,
          comment,
        },
        admin.email
      );
      void recordCatalogChange({
        action: "pricing.rule",
        actor: admin.email,
        target: ruleLabel(names),
        details: `Націнка ${markup}%${minMarkup > 0 ? `, не менше ${minMarkup} €` : ""}${
          key.purchaseFrom > 0 ? `, закупка від ${key.purchaseFrom} €` : ""
        }${comment ? ` — ${comment}` : ""}`,
      });
      return json({ ok: true, items: await listPricingRules() });
    }

    if (op === "reprice") {
      const rules = await listPricingRules();
      if (!rules.length) return json({ ok: false, error: "Спершу додайте правило націнки" }, 400);
      const apply = body?.apply === true;
      const shown = readInt(body?.limit, 1, 2000, 300);
      const params: Record<string, unknown> = {
        Правила: rulesForOneC(rules),
        Записати: apply,
        ДозволитиЗниження: body?.allowDecrease !== false,
        // A run that writes returns every change, so each lands in the history.
        Ліміт: apply ? REPRICE_WRITE_LIMIT : shown,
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
      const items = Array.isArray(result.items) ? (result.items as RepriceItem[]) : [];
      if (apply && Number(summary.written) > 0) {
        invalidateCatalogPrices();
        await recordPriceHistory(
          items
            .filter((item) => item.written)
            .map((item) => ({
              code: item.code,
              article: item.article,
              price: item.next,
              purchase: item.purchase,
              promo: Number(item.promo) || 0,
              previousPrice: item.current,
              previousPurchase: item.purchase,
              previousPromo: Number(item.promo) || 0,
              source: "Правила націнки",
              user: admin.email,
            }))
        );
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
      return json({ ok: true, ...result, items: items.slice(0, shown) });
    }
  } catch (error) {
    // A timed-out bulk write keeps running in 1C: drop the price caches anyway.
    if (op === "reprice" && body?.apply === true) invalidateCatalogPrices();
    return failure(
      error,
      op === "reprice" && body?.apply === true
        ? "1С не встигла відповісти — ціни могли записатися частково. Оновіть попередній перегляд."
        : "Не вдалося виконати дію — спробуйте ще раз"
    );
  }

  return json({ ok: false, error: "Невідома дія" }, 400);
}
