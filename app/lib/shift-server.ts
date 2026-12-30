import "server-only";

import { oneCRequest } from "app/api/_lib/oneC";
import {
  fetchCatalogPriceDetailsByLookupKeys,
  fetchConfirmedEuroRate,
  searchCatalogIndex,
  toPriceUah,
} from "app/lib/catalog-server";
import { resolvePublicProductPriceEuro } from "app/lib/public-product-price";

// Admin "Зміна": in-store sale from a phone. 1C does the real work through the
// edit endpoint's "Дія" actions (ЗмінаНалаштування / ЗмінаПошук / ЗмінаНакладна /
// ЗмінаНакладні / ЗмінаПровести / ЗмінаСкасувати in ОбщегоНазначения). The sale
// is written to 1C as an UNPOSTED «Реалізація товарів» for «Роздрібний покупець»;
// the seller enters the amount on the PrivatBank PAX terminal by hand and taps
// «Оплачено», which posts it (stock goes down). The site never sends money.
// Prices are the partson.shop UAH prices, computed here on the server (the
// «Ціна» catalog in EUR × the confirmed PrivatBank rate, rounded like the site);
// the phone never supplies a price. 1C's own shop prices are empty.
// Stock receipts (Оприходування) and write-offs (Списання товарів) are posted at
// once (ЗмінаРух); ЗмінаШтрихкод attaches a scanned barcode to a product;
// ЗмінаОперації lists every panel document. The admin's name is the first part
// of the comment after the marker, so 1C shows who did what.

const ONEC_EDIT_ENDPOINT = (process.env.ONEC_PRODUCT_UPDATE_ENDPOINT || "edit").trim();

export class ShiftError extends Error {
  constructor(message: string, readonly status = 502, readonly retryable = false) {
    super(message);
  }
}

export type ShiftProduct = {
  code: string;
  name: string;
  article: string;
  producer: string;
  /** Regular public UAH price; 0 when the product has none. */
  price: number;
  /** Promo (partner) UAH price when it is lower than the regular one. */
  promoPrice: number | null;
  stock: number;
};

export type ShiftInvoiceLine = { code: string; name: string; quantity: number; price: number; sum: number };

export type ShiftOperationKind = "sale" | "in" | "out" | "return";

export type ShiftInvoice = {
  kind: ShiftOperationKind;
  /** Who made it: the first comment part after the marker. */
  admin: string;
  /** The rest of the comment (note, write-off reason, payment). */
  note: string;
  /** A return: the id of the sale it returns. */
  baseId: string;
  id: string;
  number: string;
  date: string;
  posted: boolean;
  cancelled: boolean;
  sum: number;
  comment: string;
  lines: ShiftInvoiceLine[];
};

export type ShiftSettings = {
  customer: string;
  customerExists: boolean;
  warehouse: string;
  shop: string;
  organization: string;
  invoices60d: number;
  source: string;
  ready: boolean;
};

type Raw = Record<string, unknown>;

const str = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const num = (value: unknown) => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const list = (value: unknown): Raw[] =>
  Array.isArray(value) ? value.filter((item): item is Raw => Boolean(item) && typeof item === "object") : [];

/** Runs a 1C admin action. `allowProblems` keeps a success:false answer that
 *  carries `problems` (an invoice preview with missing prices) instead of throwing. */
const runShiftAction = async (action: string, params: Raw, options: { timeoutMs?: number; allowProblems?: boolean } = {}) => {
  const response = await oneCRequest(ONEC_EDIT_ENDPOINT, {
    method: "POST",
    body: { Дія: action, ...params },
    timeoutMs: options.timeoutMs ?? 20_000,
    retries: 0,
    cacheTtlMs: 0,
  });
  let parsed: Raw | null = null;
  try {
    parsed = JSON.parse(response.text) as Raw;
  } catch {
    parsed = null;
  }
  if (response.status < 200 || response.status >= 300 || !parsed) {
    throw new ShiftError("1С не відповіла на запит");
  }
  if (parsed.success === true) return parsed;
  if (parsed.retry === true) throw new ShiftError(str(parsed.error_message) || "1С зайнята, спробуйте ще раз", 409, true);
  if (options.allowProblems && Array.isArray(parsed.problems) && parsed.problems.length > 0) return parsed;

  const message = [parsed.error_message, parsed.error, parsed.details].map(str).filter(Boolean).join(": ");
  if (/Не передан Код|Невідома дія/i.test(message)) {
    throw new ShiftError("1С ще не підтримує панель «Зміна»: оновіть модуль ОбщегоНазначения", 501);
  }
  throw new ShiftError(message || "1С повернула помилку", 422);
};

type SitePrice = { price: number; promoPrice: number | null; costPrice: number | null };

/** The UAH prices partson.shop shows: regular public price and the promo price;
 *  with `cost`, also the purchase price (stock receipts and write-offs). */
const getSitePrices = async (codes: string[], options: { cost?: boolean } = {}): Promise<Map<string, SitePrice>> => {
  const unique = [...new Set(codes.map((code) => code.trim()).filter(Boolean))];
  const result = new Map<string, SitePrice>();
  if (unique.length === 0) return result;
  const [rate, details] = await Promise.all([
    fetchConfirmedEuroRate(),
    fetchCatalogPriceDetailsByLookupKeys(unique, { includeCostPrices: options.cost === true, timeoutMs: 8_000 }),
  ]);
  if (rate == null) throw new ShiftError("Немає підтвердженого курсу євро ПриватБанку, спробуйте за хвилину", 503);
  for (const code of unique) {
    const key = code.toLowerCase();
    const regular = toPriceUah(resolvePublicProductPriceEuro({ code, priceEuro: details.prices[key] ?? null }), rate);
    const promoEuro = details.promoPrices[key];
    const promo = toPriceUah(typeof promoEuro === "number" ? promoEuro : null, rate);
    const costEuro = details.costPrices[key];
    result.set(code, {
      price: regular ?? 0,
      promoPrice: promo != null && regular != null && promo < regular ? promo : null,
      costPrice: toPriceUah(typeof costEuro === "number" ? costEuro : null, rate),
    });
  }
  return result;
};

const toProduct = (item: Raw, prices: Map<string, SitePrice>): ShiftProduct => {
  const code = str(item["Код"]);
  const price = prices.get(code);
  return {
    code,
    name: str(item["Назва"]),
    article: str(item["Артикул"]),
    producer: str(item["Виробник"]),
    price: price?.price ?? 0,
    promoPrice: price?.promoPrice ?? null,
    stock: num(item["Залишок"]),
  };
};

const describeProducts = async (items: Raw[]) => {
  const prices = await getSitePrices(items.map((item) => str(item["Код"])));
  return items.map((item) => toProduct(item, prices)).filter((item) => item.code);
};

const MARKER = "PartsON Зміна";
const KINDS: Record<string, ShiftOperationKind> = { Продаж: "sale", Прихід: "in", Списання: "out", Повернення: "return" };

/** "PartsON Зміна <key> · Олена · note · PAX RRN …" → admin "Олена", note "note · PAX RRN …". */
export const splitShiftComment = (comment: string) => {
  const text = comment.startsWith(MARKER) ? comment.slice(MARKER.length).trim().replace(/^\S+/, "").trim() : comment.trim();
  const parts = text.replace(/^·\s*/, "").split(" · ").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts[0].startsWith("Причина:") || parts[0].startsWith("PAX")) return { admin: "", note: parts.join(" · ") };
  return { admin: parts[0], note: parts.slice(1).join(" · ") };
};

const toInvoice = (item: Raw): ShiftInvoice => ({
  kind: KINDS[str(item["Вид"])] ?? "sale",
  ...splitShiftComment(str(item["Коментар"])),
  baseId: str(item["Основа"]),
  id: str(item["Ід"]),
  number: str(item["Номер"]),
  date: str(item["Дата"]),
  posted: item["Проведена"] === true,
  cancelled: item["Скасована"] === true,
  sum: num(item["Сума"]),
  comment: str(item["Коментар"]),
  lines: list(item["Рядки"]).map((line) => ({
    code: str(line["Код"]),
    name: str(line["Назва"]),
    quantity: num(line["Кількість"]),
    price: num(line["Ціна"]),
    sum: num(line["Сума"]),
  })),
});

export const getShiftSettings = async (): Promise<ShiftSettings> => {
  const result = await runShiftAction("ЗмінаНалаштування", {});
  const item = result.settings && typeof result.settings === "object" ? (result.settings as Raw) : {};
  return {
    customer: str(item["Покупець"]),
    customerExists: item["ПокупецьІснує"] === true,
    warehouse: str(item["Склад"]),
    shop: str(item["Магазин"]),
    organization: str(item["Організація"]),
    invoices60d: num(item["Накладних"]),
    source: str(item["Джерело"]),
    ready: item["Готово"] === true,
  };
};

/** Scanned or typed value → products. 1C first (barcode register, exact code,
 *  exact article); then the site's article search for spelling variants
 *  ("OC 90", "oc-90"), described by 1C so price and stock are the shop's. */
export const findShiftProducts = async (value: string): Promise<{ items: ShiftProduct[]; source: "1c" | "search" }> => {
  const exact = await runShiftAction("ЗмінаПошук", { Значення: value });
  if (list(exact.items).length > 0) return { items: await describeProducts(list(exact.items)), source: "1c" };

  const found = await searchCatalogIndex(value, { filter: "all", limit: 12, rank: true }).catch(() => null);
  const codes = [...new Set((found?.items ?? []).map((item) => str(item.code)).filter(Boolean))].slice(0, 12);
  if (codes.length === 0) return { items: [], source: "search" };

  const described = await runShiftAction("ЗмінаПошук", { Коди: codes });
  const byCode = new Map((await describeProducts(list(described.items))).map((item) => [item.code, item]));
  return { items: codes.map((code) => byCode.get(code)).filter((item): item is ShiftProduct => Boolean(item)), source: "search" };
};

export type ShiftDraftLine = { code: string; quantity: number };

/** Preview or write an invoice. Prices come from getSitePrices, never from
 *  the request: the promo price where `promo` is on and one exists. */
export const buildShiftInvoice = async (
  lines: ShiftDraftLine[],
  options: { write: boolean; promo: boolean; key?: string; comment?: string }
): Promise<{ invoice: ShiftInvoice; written: boolean; repeated: boolean; problems: string[] }> => {
  const prices = await getSitePrices(lines.map((line) => line.code));
  const result = await runShiftAction(
    "ЗмінаНакладна",
    {
      Записати: options.write,
      ...(options.key ? { Ключ: options.key } : {}),
      ...(options.comment ? { Коментар: options.comment } : {}),
      Рядки: lines.map((line) => {
        const price = prices.get(line.code);
        const unit = options.promo && price?.promoPrice ? price.promoPrice : price?.price ?? 0;
        return { Код: line.code, Кількість: line.quantity, Ціна: unit };
      }),
    },
    { allowProblems: true, timeoutMs: 30_000 }
  );
  const invoice = result.invoice && typeof result.invoice === "object" ? toInvoice(result.invoice as Raw) : null;
  if (!invoice) throw new ShiftError("1С не повернула накладну");
  return {
    invoice,
    written: result.written === true,
    repeated: result.repeated === true,
    problems: Array.isArray(result.problems) ? result.problems.map(str).filter(Boolean) : [],
  };
};

export const listShiftInvoices = async (days: number): Promise<ShiftInvoice[]> => {
  const result = await runShiftAction("ЗмінаНакладні", { Днів: days });
  return list(result.items).map(toInvoice);
};

/** All panel documents (sales, receipts, write-offs), newest first. */
export const listShiftOperations = async (days: number): Promise<ShiftInvoice[]> => {
  const result = await runShiftAction("ЗмінаОперації", { Днів: days }, { timeoutMs: 30_000 });
  return list(result.items).map(toInvoice);
};

/** «Оплачено»: posts the invoice in 1C, which writes the stock off. `payment`
 *  (terminal RRN and approval code) is appended to the 1C comment. */
export const postShiftInvoice = async (id: string, payment?: string): Promise<ShiftInvoice> => {
  const result = await runShiftAction("ЗмінаПровести", { Ід: id, ...(payment ? { Оплата: payment } : {}) }, { timeoutMs: 45_000 });
  if (!result.invoice || typeof result.invoice !== "object") throw new ShiftError("1С не повернула накладну");
  return toInvoice(result.invoice as Raw);
};

export const cancelShiftInvoice = async (id: string): Promise<ShiftInvoice> => {
  const result = await runShiftAction("ЗмінаСкасувати", { Ід: id });
  if (!result.invoice || typeof result.invoice !== "object") throw new ShiftError("1С не повернула накладну");
  return toInvoice(result.invoice as Raw);
};

/** Receipt (Оприходування) or write-off (Списання товарів), posted at once.
 *  Lines are priced at the purchase price, or the regular price without one. */
export const moveShiftStock = async (
  kind: "in" | "out",
  lines: ShiftDraftLine[],
  options: { key: string; comment?: string; reason?: string }
): Promise<{ invoice: ShiftInvoice; repeated: boolean }> => {
  const prices = await getSitePrices(lines.map((line) => line.code), { cost: true });
  const result = await runShiftAction(
    "ЗмінаРух",
    {
      Вид: kind === "in" ? "Прихід" : "Списання",
      Ключ: options.key,
      ...(options.comment ? { Коментар: options.comment } : {}),
      ...(options.reason ? { Причина: options.reason } : {}),
      Рядки: lines.map((line) => {
        const price = prices.get(line.code);
        return { Код: line.code, Кількість: line.quantity, Ціна: price?.costPrice || price?.price || 0 };
      }),
    },
    { timeoutMs: 45_000 }
  );
  if (!result.invoice || typeof result.invoice !== "object") throw new ShiftError("1С не повернула документ");
  return { invoice: toInvoice(result.invoice as Raw), repeated: result.repeated === true };
};

/** Attaches a barcode to a product; refuses one that belongs to another product. */
export const attachShiftBarcode = async (code: string, barcode: string): Promise<{ existed: boolean }> => {
  const result = await runShiftAction("ЗмінаШтрихкод", { Код: code, Штрихкод: barcode });
  return { existed: result.existed === true };
};

/** RRN of the terminal payment written into a sale's 1C comment ("PAX RRN 123…"). */
export const readCommentRrn = (comment: string) => /\bRRN\s+(\d{6,24})\b/.exec(comment)?.[1] ?? "";

/** `saleSum` / `saleQuantity`: the whole sale line, which 1C prices a return from. */
export type ShiftReturnLine = ShiftDraftLine & { name: string; price: number; sum: number; saleSum: number; saleQuantity: number };

export type ShiftReturnable = { sale: ShiftInvoice; lines: ShiftReturnLine[]; returned: ShiftInvoice[] };

const round2 = (value: number) => Math.round(value * 100) / 100;

/** A posted panel sale and what of it can still be returned: its lines minus
 *  the posted returns already made against it. */
export const getShiftReturnable = async (saleId: string): Promise<ShiftReturnable> => {
  const operations = await listShiftOperations(31);
  const sale = operations.find((item) => item.id === saleId && item.kind === "sale");
  if (!sale) throw new ShiftError("Продаж не знайдено серед операцій панелі за 31 день", 404);
  if (sale.cancelled || !sale.posted) throw new ShiftError("Повернути можна лише проведений продаж", 409);
  const returned = operations.filter((item) => item.kind === "return" && item.baseId === saleId && item.posted && !item.cancelled);
  // Returned quantities per code, taken off the sale lines in order.
  const back = new Map<string, number>();
  for (const item of returned) for (const line of item.lines) back.set(line.code, (back.get(line.code) ?? 0) + line.quantity);
  const lines: ShiftReturnLine[] = [];
  for (const line of sale.lines) {
    const taken = Math.min(line.quantity, back.get(line.code) ?? 0);
    back.set(line.code, (back.get(line.code) ?? 0) - taken);
    const free = line.quantity - taken;
    if (free <= 0 || line.quantity <= 0) continue;
    lines.push({
      code: line.code,
      name: line.name,
      quantity: free,
      price: round2(line.sum / line.quantity),
      sum: round2((line.sum * free) / line.quantity),
      saleSum: line.sum,
      saleQuantity: line.quantity,
    });
  }
  return { sale, lines, returned };
};

/** The lines a return takes (all that is left without `requested`), priced like
 *  1C prices them: the sale line sum × the returned share, rounded to kopecks. */
export const pickShiftReturnLines = (returnable: ShiftReturnable, requested: ShiftDraftLine[] | null) => {
  if (!requested) return returnable.lines;
  const want = new Map<string, number>();
  for (const line of requested) want.set(line.code, (want.get(line.code) ?? 0) + line.quantity);
  const picked: ShiftReturnLine[] = [];
  for (const [code, quantity] of want) {
    const free = returnable.lines.filter((line) => line.code === code).reduce((total, line) => total + line.quantity, 0);
    if (free <= 0) throw new ShiftError(`Товар ${code} у цьому продажу вже повернуто або його там немає`, 409);
    if (quantity > free) throw new ShiftError(`Товар ${code}: можна повернути не більше ${free}`, 409);
  }
  for (const line of returnable.lines) {
    const need = want.get(line.code) ?? 0;
    if (need <= 0) continue;
    const quantity = Math.min(need, line.quantity);
    want.set(line.code, need - quantity);
    picked.push({ ...line, quantity, sum: round2((line.saleSum * quantity) / line.saleQuantity) });
  }
  if (picked.length === 0) throw new ShiftError("Немає товарів для повернення", 409);
  return picked;
};

export const sumShiftLines = (lines: { sum: number }[]) => round2(lines.reduce((total, line) => total + line.sum, 0));

/** «Повернення від покупця» in 1C for a posted panel sale, posted at once:
 *  the goods go back to stock. `key` makes a repeated request return the same document. */
const RETURN_RETRIES = 10;
const RETURN_RETRY_MS = 3000;

export const returnShiftSale = async (
  saleId: string,
  lines: ShiftDraftLine[] | null,
  options: { key: string; comment?: string; payment?: string }
): Promise<{ invoice: ShiftInvoice; repeated: boolean }> => {
  const params = {
    Ід: saleId,
    Ключ: options.key,
    ...(options.comment ? { Коментар: options.comment } : {}),
    ...(options.payment ? { Оплата: options.payment } : {}),
    ...(lines ? { Рядки: lines.map((line) => ({ Код: line.code, Кількість: line.quantity })) } : {}),
  };
  // A sale posted seconds ago may still look unposted to the 1C session that
  // takes the call (its object cache refreshes in ~20 s): 1C answers "retry",
  // and the same key makes a repeat safe.
  let result: Raw | null = null;
  for (let attempt = 0; !result; attempt += 1) {
    try {
      result = await runShiftAction("ЗмінаПовернення", params, { timeoutMs: 45_000 });
    } catch (error) {
      if (!(error instanceof ShiftError && error.retryable) || attempt >= RETURN_RETRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETURN_RETRY_MS));
    }
  }
  if (!result.invoice || typeof result.invoice !== "object") throw new ShiftError("1С не повернула документ повернення");
  return { invoice: toInvoice(result.invoice as Raw), repeated: result.repeated === true };
};
