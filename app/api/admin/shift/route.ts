import { NextRequest, NextResponse } from "next/server";

import { verifyAdminRequest } from "app/api/_lib/admin-auth";
import { checkRateLimit } from "app/api/_lib/rateLimit";
import {
  ShiftError,
  attachShiftBarcode,
  buildShiftInvoice,
  cancelShiftInvoice,
  findShiftProducts,
  getShiftReturnable,
  getShiftSettings,
  listShiftInvoices,
  listShiftOperations,
  moveShiftStock,
  pickShiftReturnLines,
  postShiftInvoice,
  returnShiftSale,
  sumShiftLines,
  type ShiftDraftLine,
} from "app/lib/shift-server";
import {
  closePrroShift,
  getPrroPublic,
  getPrroShift,
  listRecentFiscal,
  openPrroShift,
  savePrroSettings,
} from "app/lib/shift-prro";
import {
  cancelTerminalPayment,
  confirmTerminalRefund,
  getSaleRefundInfo,
  getTerminalPayment,
  getTerminalStatus,
  markTerminalPaymentChecked,
  pairBridge,
  queueFiscalPrint,
  requestTerminalPayment,
  requestTerminalRefund,
  retryRefundReturn,
  runFiscal,
} from "app/lib/shift-terminal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Admin "Зміна" (app/admin/zmina): scan → 1C lookup, invoice preview, an
// unposted «Реалізація товарів» in 1C, today's invoices, «Оплачено» (post it)
// or cancel an unposted one; stock receipts and write-offs (posted at once);
// barcodes; the PAX terminal queue (app/lib/shift-terminal.ts): the amount of a
// 1C invoice goes to the PrivatBank terminal through the shop's bridge, and an
// approved payment posts the invoice. Returns of a posted sale: back to the card
// through the PAX (by the sale's RRN) or in cash, then a posted «Повернення від
// покупця» in 1C. Prices are computed server-side; every 1C document carries
// the admin's name.

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const MAX_LINES = 100;
const MAX_SALE_QUANTITY = 1000;
const MAX_STOCK_QUANTITY = 10000;
const KEY_PATTERN = /^[0-9A-Za-z-]{8,40}$/;
const UUID_PATTERN = /^[0-9a-f-]{36}$/i;
const PAYMENT_PATTERN = /^[0-9A-Z]{8,50}$/;

const readText = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

const readLines = (value: unknown, maxQuantity = MAX_SALE_QUANTITY): ShiftDraftLine[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LINES) return null;
  const merged = new Map<string, number>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const code = readText((entry as Record<string, unknown>).code, 40);
    const quantity = Number((entry as Record<string, unknown>).quantity);
    if (!code || !Number.isFinite(quantity) || quantity <= 0 || quantity > maxQuantity) return null;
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
  const admin = await verifyAdminRequest(request);
  if (!admin) return json({ ok: false, error: "Доступ заборонено" }, 403);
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
      case "operations": {
        const days = Math.min(31, Math.max(1, Math.round(Number(params.get("days")) || 1)));
        const [items, fiscal] = await Promise.all([listShiftOperations(days), listRecentFiscal(days + 1)]);
        return json({ ok: true, items, fiscal });
      }
      case "prro": {
        const settings = await getPrroPublic();
        let shift = null;
        let shiftError = "";
        if (settings.ready) {
          try {
            shift = await getPrroShift();
          } catch (error) {
            shiftError = error instanceof Error ? error.message : "Checkbox недоступний";
          }
        }
        return json({ ok: true, settings, shift, shiftError });
      }
      case "settings":
        return json({ ok: true, settings: await getShiftSettings(), admin: admin.name });
      case "terminal":
        return json({ ok: true, terminal: await getTerminalStatus() });
      case "returnable": {
        const id = readText(params.get("id"), 40);
        if (!UUID_PATTERN.test(id)) return json({ ok: false, error: "Невірний продаж" }, 400);
        const returnable = await getShiftReturnable(id);
        const refund = await getSaleRefundInfo(id, returnable.sale.comment);
        return json({
          ok: true,
          sale: returnable.sale,
          lines: returnable.lines,
          returned: returnable.returned,
          card: Boolean(refund.rrn),
          bridgeReady: refund.bridgeReady,
        });
      }
      case "payment": {
        const id = readText(params.get("id"), 60);
        if (!PAYMENT_PATTERN.test(id)) return json({ ok: false, error: "Невірна оплата" }, 400);
        const payment = await getTerminalPayment(id);
        return payment ? json({ ok: true, payment }) : json({ ok: false, error: "Оплату не знайдено" }, 404);
      }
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
        if (write && !KEY_PATTERN.test(key)) {
          return json({ ok: false, error: "Немає ключа запиту, оновіть сторінку" }, 400);
        }
        const note = readText(body.comment, 160);
        const comment = [admin.name, note].filter(Boolean).join(" · ");
        const promo = body.promo !== false;
        const result = await buildShiftInvoice(lines, { write, promo, key: write ? key : undefined, comment });
        if (write && result.written) {
          console.info("[admin-shift] invoice", result.invoice.number, result.invoice.sum, admin.email);
        }
        return json({ ok: result.problems.length === 0, ...result });
      }
      case "post": {
        const id = readText(body.id, 40);
        if (!UUID_PATTERN.test(id)) return json({ ok: false, error: "Невірна накладна" }, 400);
        const payType = body.payType === "cash" ? "cash" : body.payType === "card" ? "card" : null;
        const invoice = await postShiftInvoice(id, `оплату підтвердив ${admin.name}${payType === "cash" ? " · готівкою" : payType === "card" ? " · карткою" : ""}`);
        await markTerminalPaymentChecked(id);
        console.info("[admin-shift] posted invoice", invoice.number, invoice.sum, admin.email);
        const fiscal = payType
          ? await runFiscal({
              key: invoice.id,
              kind: "sell",
              invoiceNumber: invoice.number,
              lines: invoice.lines.map((line) => ({ code: line.code, name: line.name, quantity: line.quantity, sum: line.sum })),
              payment: { type: payType },
              cashier: admin.name,
            })
          : null;
        return json({ ok: true, invoice, fiscal });
      }
      case "move": {
        const kind = body.kind === "in" ? "in" : body.kind === "out" ? "out" : null;
        if (!kind) return json({ ok: false, error: "Невідомий вид руху" }, 400);
        const lines = readLines(body.lines, MAX_STOCK_QUANTITY);
        if (!lines) return json({ ok: false, error: "Перевірте товари й кількість" }, 400);
        const key = readText(body.key, 40);
        if (!KEY_PATTERN.test(key)) return json({ ok: false, error: "Немає ключа запиту, оновіть сторінку" }, 400);
        const reason = readText(body.reason, 120);
        if (kind === "out" && !reason) return json({ ok: false, error: "Вкажіть причину списання" }, 400);
        const note = readText(body.comment, 160);
        const result = await moveShiftStock(kind, lines, {
          key,
          reason,
          comment: [admin.name, note].filter(Boolean).join(" · "),
        });
        console.info("[admin-shift]", kind === "in" ? "receipt" : "write-off", result.invoice.number, admin.email);
        return json({ ok: true, ...result });
      }
      case "barcode": {
        const code = readText(body.code, 40);
        const barcode = readText(body.barcode, 64);
        if (!code || barcode.length < 4) return json({ ok: false, error: "Вкажіть товар і штрихкод" }, 400);
        const result = await attachShiftBarcode(code, barcode);
        console.info("[admin-shift] barcode", code, admin.email);
        return json({ ok: true, ...result });
      }
      case "pay": {
        const id = readText(body.id, 40);
        if (!UUID_PATTERN.test(id)) return json({ ok: false, error: "Невірна накладна" }, 400);
        const payment = await requestTerminalPayment(id, admin.name);
        console.info("[admin-shift] terminal payment", payment.invoiceNumber, payment.amount, admin.email);
        return json({ ok: true, payment });
      }
      case "refund":
      case "return-cash": {
        const id = readText(body.id, 40);
        if (!UUID_PATTERN.test(id)) return json({ ok: false, error: "Невірний продаж" }, 400);
        const key = readText(body.key, 40);
        if (!KEY_PATTERN.test(key)) return json({ ok: false, error: "Немає ключа запиту, оновіть сторінку" }, 400);
        const lines = body.lines == null ? null : readLines(body.lines);
        if (body.lines != null && !lines) return json({ ok: false, error: "Перевірте товари й кількість повернення" }, 400);
        if (body.op === "refund") {
          const payment = await requestTerminalRefund(id, lines, admin.name, key);
          console.info("[admin-shift] terminal refund", payment.invoiceNumber, payment.amount, admin.email);
          return json({ ok: true, payment });
        }
        // Cash: check what can be returned, then the 1C return at once.
        const picked = pickShiftReturnLines(await getShiftReturnable(id), lines);
        const result = await returnShiftSale(id, lines, {
          key,
          comment: admin.name,
          payment: `готівкою ${sumShiftLines(picked).toFixed(2)} грн`,
        });
        console.info("[admin-shift] cash return", result.invoice.number, result.invoice.sum, admin.email);
        const fiscal = await runFiscal({
          key: `return:${key}`,
          kind: "return",
          invoiceNumber: result.invoice.number,
          lines: picked.map((line) => ({ code: line.code, name: line.name, quantity: line.quantity, sum: line.sum })),
          payment: { type: "cash" },
          cashier: admin.name,
          relatedKey: id,
        });
        return json({ ok: true, ...result, fiscal });
      }
      case "refund-confirm":
      case "refund-retry": {
        const id = readText(body.id, 60);
        if (!PAYMENT_PATTERN.test(id)) return json({ ok: false, error: "Невірне повернення" }, 400);
        const payment = body.op === "refund-confirm" ? await confirmTerminalRefund(id, admin.name) : await retryRefundReturn(id);
        return json({ ok: true, payment });
      }
      case "prro-settings": {
        const input = body.settings && typeof body.settings === "object" ? (body.settings as Record<string, unknown>) : {};
        const field = (name: string, max: number) => (typeof input[name] === "string" ? String(input[name]).trim().slice(0, max) : undefined);
        await savePrroSettings(
          {
            enabled: typeof input.enabled === "boolean" ? input.enabled : undefined,
            printOnPax: typeof input.printOnPax === "boolean" ? input.printOnPax : undefined,
            baseUrl: field("baseUrl", 120),
            licenseKey: field("licenseKey", 200),
            login: field("login", 120),
            password: field("password", 200),
            pinCode: field("pinCode", 40),
          },
          admin.name
        );
        console.info("[admin-shift] prro settings saved by", admin.email);
        return json({ ok: true, settings: await getPrroPublic() });
      }
      case "prro-open":
        return json({ ok: true, shift: await openPrroShift() });
      case "prro-close": {
        const shift = await closePrroShift();
        console.info("[admin-shift] prro Z-report by", admin.email);
        return json({ ok: true, shift });
      }
      case "fiscal-retry":
      case "fiscal-print": {
        const key = readText(body.key, 80);
        if (!/^(return:)?[0-9A-Za-z-]{8,40}$/.test(key)) return json({ ok: false, error: "Невірний чек" }, 400);
        if (body.op === "fiscal-print") {
          await queueFiscalPrint(key);
          return json({ ok: true });
        }
        const record = await runFiscal({ retryKey: key });
        if (!record) return json({ ok: false, error: "ПРРО не налаштовано або чек не знайдено" }, 409);
        return json({ ok: record.status === "done", fiscal: record, error: record.error });
      }
      case "pay-cancel": {
        const id = readText(body.id, 60);
        if (!PAYMENT_PATTERN.test(id)) return json({ ok: false, error: "Невірна оплата" }, 400);
        return json({ ok: true, payment: await cancelTerminalPayment(id) });
      }
      case "pair-terminal": {
        const token = await pairBridge(admin.name);
        console.info("[admin-shift] bridge paired by", admin.email);
        return json({ ok: true, token });
      }
      case "cancel": {
        const id = readText(body.id, 40);
        if (!UUID_PATTERN.test(id)) return json({ ok: false, error: "Невірна накладна" }, 400);
        const terminal = await getTerminalStatus();
        if (terminal.active?.invoiceId === id) {
          return json({ ok: false, error: "Накладна зараз оплачується на терміналі — спершу скасуйте оплату" }, 409);
        }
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
