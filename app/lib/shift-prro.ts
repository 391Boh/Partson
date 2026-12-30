import "server-only";

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { ShiftError } from "app/lib/shift-server";

// Admin "Зміна" → Checkbox (ПРРО, api.checkbox.ua). After a sale is paid (PAX,
// or confirmed by hand with the payment form) the site registers a fiscal
// receipt with the goods and prices of the 1C invoice; a return gets a return
// receipt linked to the sale's receipt. The cashier's shift opens on the first
// receipt and closes with «Z-звіт» in the panel. The cashier signs receipts in
// Checkbox (cloud key), the site only calls the API.
//
// Settings (licence key of the cash register, cashier login/password or PIN)
// are entered in the panel and kept in partson-data/shift/prro.json (0600);
// they are never sent back to the browser. Each receipt carries our own UUID,
// so a retry never registers a receipt twice. Amounts: kopecks; quantities:
// thousandths (Checkbox units).

export type PrroSettings = {
  enabled: boolean;
  baseUrl: string;
  licenseKey: string;
  login: string;
  password: string;
  pinCode: string;
  /** Print the fiscal receipt on the PAX after the bank slip. */
  printOnPax: boolean;
  updatedBy: string;
  updatedAt: number;
};

export type FiscalStatus = "pending" | "done" | "error";

export type FiscalRecord = {
  /** Sale invoice id, or `return:<key>` for a return. */
  key: string;
  kind: "sell" | "return";
  invoiceNumber: string;
  receiptId: string;
  status: FiscalStatus;
  total: number;
  payment: "card" | "cash";
  createdAt: number;
  fiscalCode?: string;
  serial?: number;
  taxUrl?: string;
  error?: string;
  /** Return: the sale's receipt. */
  relatedReceiptId?: string;
  printed?: "queued" | "done" | "error";
  /** What was sent, for «Повторити чек». */
  request?: { lines: FiscalLine[]; payment: FiscalPayment; cashier: string; relatedKey?: string };
};

type PrroState = {
  settings: PrroSettings | null;
  token?: { value: string; at: number };
  records: FiscalRecord[];
};

export type FiscalLine = { code: string; name: string; quantity: number; sum: number };

export type FiscalPayment = {
  type: "card" | "cash";
  rrn?: string;
  approvalCode?: string;
  cardMask?: string;
  receiptNumber?: string;
};

const DEFAULT_BASE_URL = "https://api.checkbox.ua";
const CLIENT = { "X-Client-Name": "PartsON Zmina", "X-Client-Version": "1.0" };
const KEEP_RECORDS = 400;
const TOKEN_TTL_MS = 6 * 3600_000;

const dataDir = () =>
  process.env.SHIFT_DATA_DIR?.trim() ||
  (existsSync("/var/www/partson-data") ? "/var/www/partson-data/shift" : path.join(process.cwd(), ".cache", "shift"));
const statePath = () => path.join(dataDir(), "prro.json");

let cached: PrroState | null = null;
let chain: Promise<unknown> = Promise.resolve();

const load = async (): Promise<PrroState> => {
  if (cached) return cached;
  try {
    const parsed = JSON.parse(await readFile(statePath(), "utf8")) as PrroState;
    cached = { settings: parsed.settings ?? null, token: parsed.token, records: Array.isArray(parsed.records) ? parsed.records : [] };
  } catch {
    cached = { settings: null, records: [] };
  }
  return cached;
};

const save = async (state: PrroState) => {
  cached = state;
  await mkdir(dataDir(), { recursive: true });
  const file = statePath();
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
  await rename(temp, file);
};

const withState = <T,>(change: (state: PrroState) => T | Promise<T>): Promise<T> => {
  const run = chain.then(async () => {
    const state = await load();
    const result = await change(state);
    state.records = state.records.slice(-KEEP_RECORDS);
    await save(state);
    return result;
  });
  chain = run.catch(() => undefined);
  return run;
};

const kop = (uah: number) => Math.round(uah * 100);
const mask = (value: string) => (value ? `•••• ${value.slice(-4)}` : "");

// ---- settings ----------------------------------------------------------------

export const isPrroReady = (settings: PrroSettings | null): settings is PrroSettings =>
  Boolean(settings?.enabled && settings.licenseKey && (settings.pinCode || (settings.login && settings.password)));

/** What the panel may see: no secrets, only whether they are set. */
export const getPrroPublic = async () => {
  const state = await load();
  const settings = state.settings;
  return {
    enabled: Boolean(settings?.enabled),
    ready: isPrroReady(settings),
    baseUrl: settings?.baseUrl || DEFAULT_BASE_URL,
    licenseKey: mask(settings?.licenseKey ?? ""),
    login: settings?.login ?? "",
    hasPassword: Boolean(settings?.password),
    hasPin: Boolean(settings?.pinCode),
    printOnPax: settings?.printOnPax !== false,
    updatedBy: settings?.updatedBy ?? "",
    updatedAt: settings?.updatedAt ?? null,
  };
};

export type PrroSettingsInput = {
  enabled?: boolean;
  baseUrl?: string;
  licenseKey?: string;
  login?: string;
  password?: string;
  pinCode?: string;
  printOnPax?: boolean;
};

const cleanBaseUrl = (value: string) => {
  const url = value.trim().replace(/\/+$/, "");
  if (!url) return DEFAULT_BASE_URL;
  if (!/^https:\/\/[a-z0-9.-]*checkbox\.(ua|in\.ua)$/i.test(url)) throw new ShiftError("Адреса API має бути сервером Checkbox (https://…checkbox.ua)", 400);
  return url;
};

/** Empty secret fields keep the stored value; "-" clears it. */
export const savePrroSettings = (input: PrroSettingsInput, admin: string) =>
  withState((state) => {
    const before = state.settings;
    const secret = (next: string | undefined, current: string | undefined) =>
      next === undefined || next === "" ? current ?? "" : next === "-" ? "" : next;
    const settings: PrroSettings = {
      enabled: input.enabled ?? before?.enabled ?? false,
      baseUrl: input.baseUrl !== undefined ? cleanBaseUrl(input.baseUrl) : before?.baseUrl || DEFAULT_BASE_URL,
      licenseKey: secret(input.licenseKey, before?.licenseKey),
      login: input.login !== undefined ? input.login : before?.login ?? "",
      password: secret(input.password, before?.password),
      pinCode: secret(input.pinCode, before?.pinCode),
      printOnPax: input.printOnPax ?? before?.printOnPax ?? true,
      updatedBy: admin,
      updatedAt: Date.now(),
    };
    if (settings.enabled && !isPrroReady(settings)) {
      throw new ShiftError("Для увімкнення потрібні ключ ліцензії каси та PIN касира (або логін і пароль)", 400);
    }
    const credentialsChanged =
      !before || before.baseUrl !== settings.baseUrl || before.licenseKey !== settings.licenseKey ||
      before.login !== settings.login || before.password !== settings.password || before.pinCode !== settings.pinCode;
    state.settings = settings;
    if (credentialsChanged) state.token = undefined;
  });

// ---- Checkbox API ------------------------------------------------------------

type ApiOptions = { method?: string; body?: unknown; auth?: boolean; accept?: "json" | "text" | "bytes"; timeoutMs?: number };

const describeApiError = (status: number, text: string) => {
  let message = "";
  try {
    const parsed = JSON.parse(text) as { message?: unknown; detail?: unknown };
    message = typeof parsed.message === "string" ? parsed.message : "";
    if (!message && Array.isArray(parsed.detail)) {
      message = parsed.detail.map((item) => (item && typeof item === "object" && "msg" in item ? String(item.msg) : "")).filter(Boolean).join("; ");
    } else if (!message && typeof parsed.detail === "string") message = parsed.detail;
  } catch {
    message = "";
  }
  return `Checkbox ${status}${message ? `: ${message.slice(0, 240)}` : ""}`;
};

const request = async (settings: PrroSettings, pathname: string, options: ApiOptions & { token?: string }) => {
  const headers: Record<string, string> = { ...CLIENT, "X-License-Key": settings.licenseKey };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`${settings.baseUrl || DEFAULT_BASE_URL}${pathname}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      cache: "no-store",
    });
  } catch (error) {
    throw new ShiftError(`Checkbox недоступний: ${error instanceof Error ? error.message : "мережа"}`, 503);
  }
  return response;
};

const signIn = async (settings: PrroSettings) => {
  const response = settings.pinCode
    ? await request(settings, "/api/v1/cashier/signinPinCode", { method: "POST", body: { pin_code: settings.pinCode } })
    : await request(settings, "/api/v1/cashier/signin", { method: "POST", body: { login: settings.login, password: settings.password } });
  const text = await response.text();
  if (!response.ok) throw new ShiftError(`Вхід касира Checkbox не вдався — ${describeApiError(response.status, text)}`, 502);
  const token = (JSON.parse(text) as { access_token?: string }).access_token;
  if (!token) throw new ShiftError("Checkbox не видав токен касира", 502);
  await withState((state) => {
    state.token = { value: token, at: Date.now() };
  });
  return token;
};

const getSettings = async () => {
  const settings = (await load()).settings;
  if (!isPrroReady(settings)) throw new ShiftError("ПРРО Checkbox не налаштовано: «Зміна» → Каса ПРРО", 409);
  return settings;
};

/** Cashier API call; signs in (again) when the token is missing or rejected. */
const api = async <T = unknown,>(pathname: string, options: ApiOptions = {}): Promise<T> => {
  const settings = await getSettings();
  const state = await load();
  let token = state.token && Date.now() - state.token.at < TOKEN_TTL_MS ? state.token.value : await signIn(settings);
  let response = await request(settings, pathname, { ...options, token });
  if (response.status === 401) {
    token = await signIn(settings);
    response = await request(settings, pathname, { ...options, token });
  }
  if (!response.ok) throw new ShiftError(describeApiError(response.status, await response.text()), response.status >= 500 ? 503 : 502);
  if (options.accept === "bytes") return Buffer.from(await response.arrayBuffer()) as T;
  const text = await response.text();
  if (options.accept === "text") return text as T;
  return (text ? JSON.parse(text) : null) as T;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Shift = { id: string; serial?: number; status: string; opened_at?: string | null; closed_at?: string | null; z_report?: unknown };

const currentShift = async () => {
  try {
    return await api<Shift | null>("/api/v1/cashier/shift");
  } catch (error) {
    // No open shift: Checkbox may answer 404 instead of null.
    if (error instanceof ShiftError && /Checkbox 404/.test(error.message)) return null;
    throw error;
  }
};

/** The cashier's open shift; opens one (and waits for it) when there is none. */
const ensureShift = async () => {
  let shift = await currentShift();
  if (!shift || shift.status === "CLOSED") {
    shift = await api<Shift>("/api/v1/shifts", { method: "POST", body: {} });
  }
  for (let attempt = 0; shift && shift.status !== "OPENED" && attempt < 20; attempt += 1) {
    await sleep(1000);
    shift = await currentShift();
  }
  if (!shift || shift.status !== "OPENED") throw new ShiftError("Checkbox не відкрив зміну: перевірте ключ касира (КЕП) у кабінеті Checkbox", 502);
  return shift;
};

export const getPrroShift = async () => {
  const settings = (await load()).settings;
  if (!isPrroReady(settings)) return null;
  const shift = await currentShift();
  return shift ? { status: shift.status, serial: shift.serial ?? null, openedAt: shift.opened_at ?? null } : { status: "CLOSED", serial: null, openedAt: null };
};

export const openPrroShift = async () => {
  const shift = await ensureShift();
  return { status: shift.status, serial: shift.serial ?? null, openedAt: shift.opened_at ?? null };
};

/** «Z-звіт»: closes the cashier's shift. */
export const closePrroShift = async () => {
  const shift = await currentShift();
  if (!shift || shift.status === "CLOSED") throw new ShiftError("Зміна Checkbox уже закрита", 409);
  const closing = await api<Shift>("/api/v1/shifts/close", { method: "POST", body: {} });
  let state = closing;
  for (let attempt = 0; state && state.status !== "CLOSED" && attempt < 20; attempt += 1) {
    await sleep(1000);
    state = (await currentShift()) ?? { ...state, status: "CLOSED" };
  }
  return { status: state?.status ?? "CLOSED", serial: closing.serial ?? null };
};

type Receipt = { id: string; status: string; fiscal_code?: string | null; serial?: number | null; tax_url?: string | null; transaction?: { response_error_message?: string | null } | null };

// ---- receipts ----------------------------------------------------------------

/** Goods in Checkbox units. The price is the line sum per unit, so the lines add
 *  up to the 1C invoice; the payment is their sum. */
const toGoods = (lines: FiscalLine[], isReturn: boolean) =>
  lines.map((line) => {
    const quantity = Math.round(line.quantity * 1000);
    return {
      good: { code: line.code.slice(0, 64), name: line.name.slice(0, 256) || line.code, price: Math.round(kop(line.sum) / line.quantity) },
      quantity,
      ...(isReturn ? { is_return: true } : {}),
    };
  });

const goodsTotal = (goods: ReturnType<typeof toGoods>) =>
  goods.reduce((total, item) => total + Math.round((item.good.price * item.quantity) / 1000), 0);

const toPayment = (payment: FiscalPayment, value: number) =>
  payment.type === "cash"
    ? { type: "CASH", value, label: "Готівка" }
    : {
        type: "CASHLESS",
        value,
        label: "Картка",
        ...(payment.cardMask ? { card_mask: `****${payment.cardMask}` } : {}),
        ...(payment.rrn ? { rrn: payment.rrn } : {}),
        ...(payment.approvalCode ? { auth_code: payment.approvalCode } : {}),
        ...(payment.receiptNumber ? { receipt_no: payment.receiptNumber } : {}),
        bank_name: "ПриватБанк",
        terminal: "PAX A930",
      };

const waitReceipt = async (id: string) => {
  let receipt: Receipt | null = null;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    receipt = await api<Receipt>(`/api/v1/receipts/${id}`);
    if (receipt.status === "DONE" || receipt.status === "ERROR") return receipt;
    await sleep(attempt < 5 ? 600 : 1500);
  }
  return receipt;
};

export const findFiscalRecord = async (key: string) => (await load()).records.find((record) => record.key === key) ?? null;

export const listFiscalRecords = async (keys: string[]) => {
  const wanted = new Set(keys);
  return (await load()).records.filter((record) => wanted.has(record.key));
};

const update = (key: string, change: Partial<FiscalRecord>) =>
  withState((state) => {
    const record = state.records.find((item) => item.key === key);
    if (record) Object.assign(record, change);
    return record ? { ...record } : null;
  });

/** Registers a sale or return receipt. Idempotent by `key`: a done receipt is
 *  returned as is; a pending or failed one is checked/sent again with the same
 *  UUID, so Checkbox never gets it twice. */
export const fiscalize = async (input: {
  key: string;
  kind: "sell" | "return";
  invoiceNumber: string;
  lines: FiscalLine[];
  payment: FiscalPayment;
  cashier: string;
  relatedKey?: string;
}): Promise<FiscalRecord> => {
  await getSettings();
  if (input.lines.length === 0) throw new ShiftError("Немає товарів для чека", 409);
  const isReturn = input.kind === "return";
  const goods = toGoods(input.lines, isReturn);
  const total = goodsTotal(goods);
  const related = input.relatedKey ? await findFiscalRecord(input.relatedKey) : null;

  const record = await withState((state) => {
    const existing = state.records.find((item) => item.key === input.key);
    if (existing) return { ...existing };
    const created: FiscalRecord = {
      key: input.key,
      kind: input.kind,
      invoiceNumber: input.invoiceNumber,
      receiptId: randomUUID(),
      status: "pending",
      total: total / 100,
      payment: input.payment.type,
      createdAt: Date.now(),
      ...(related?.status === "done" ? { relatedReceiptId: related.receiptId } : {}),
      request: { lines: input.lines, payment: input.payment, cashier: input.cashier, relatedKey: input.relatedKey },
    };
    state.records.push(created);
    return { ...created };
  });
  if (record.status === "done") return record;

  try {
    // Sent before? Then only its status is needed.
    let receipt: Receipt | null = null;
    try {
      receipt = await api<Receipt>(`/api/v1/receipts/${record.receiptId}`);
    } catch (error) {
      if (!(error instanceof ShiftError && /Checkbox 404/.test(error.message))) throw error;
    }
    if (!receipt || receipt.status === "ERROR") {
      if (receipt?.status === "ERROR") {
        // A failed receipt keeps its UUID in Checkbox: send the retry as a new one.
        record.receiptId = randomUUID();
        await update(record.key, { receiptId: record.receiptId });
      }
      await ensureShift();
      receipt = await api<Receipt>("/api/v1/receipts/sell", {
        method: "POST",
        timeoutMs: 30_000,
        body: {
          id: record.receiptId,
          cashier_name: input.cashier.slice(0, 64) || undefined,
          goods,
          payments: [toPayment(input.payment, total)],
          ...(record.relatedReceiptId ? { related_receipt_id: record.relatedReceiptId } : {}),
          footer: `PartsON · накладна ${input.invoiceNumber}`,
        },
      });
    }
    const final = receipt.status === "DONE" || receipt.status === "ERROR" ? receipt : await waitReceipt(record.receiptId);
    if (final?.status === "DONE") {
      return (await update(record.key, {
        status: "done",
        fiscalCode: final.fiscal_code ?? undefined,
        serial: final.serial ?? undefined,
        taxUrl: final.tax_url ?? undefined,
        error: undefined,
      })) ?? record;
    }
    const error = final?.status === "ERROR"
      ? `Checkbox відхилив чек${final.transaction?.response_error_message ? `: ${final.transaction.response_error_message}` : ""}`
      : "Чек ще підписується в Checkbox — перевірте за хвилину";
    return (await update(record.key, { status: final?.status === "ERROR" ? "error" : "pending", error })) ?? record;
  } catch (error) {
    return (await update(record.key, { status: "error", error: error instanceof Error ? error.message : "Помилка Checkbox" })) ?? record;
  }
};

export const markFiscalPrinted = (key: string, printed: FiscalRecord["printed"]) => update(key, { printed });

export const shouldPrintOnPax = async () => {
  const settings = (await load()).settings;
  return isPrroReady(settings) && settings.printOnPax !== false;
};

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The receipt as PAX PrintHTML: Checkbox's own text (every legal field), then
 *  its QR code. PrintHTML knows only simple tags; lines are kept one per <p>. */
export const buildFiscalPrintHtml = async (record: FiscalRecord) => {
  if (record.status !== "done") throw new ShiftError("Чек ще не фіскалізовано", 409);
  const text = await api<string>(`/api/v1/receipts/${record.receiptId}/text?width=32`, { accept: "text" });
  let qr = "";
  try {
    const png = await api<Buffer>(`/api/v1/receipts/${record.receiptId}/qrcode`, { accept: "bytes" });
    if (png.length > 0 && png.length < 120_000) qr = `<p align="center"><img src="data:image/png;base64,${png.toString("base64")}" />`;
  } catch {
    qr = "";
  }
  const lines = text.replace(/\r/g, "").split("\n").map((line) => `<p><small>${escapeHtml(line) || "&nbsp;"}</small>`);
  return `<html><body>${lines.join("")}${qr}</body></html>`;
};

/** «Повторити чек»: the stored request again (same receipt UUID unless Checkbox rejected it). */
export const retryFiscal = async (key: string) => {
  const record = await findFiscalRecord(key);
  if (!record?.request) throw new ShiftError("Чек не знайдено", 404);
  if (record.status === "done") return record;
  return fiscalize({ key, kind: record.kind, invoiceNumber: record.invoiceNumber, ...record.request });
};

/** Fiscal records of the last `days` days (newest last), for the operations log. */
export const listRecentFiscal = async (days: number) => {
  const since = Date.now() - days * 86_400_000;
  return (await load()).records.filter((record) => record.createdAt >= since).map((record) => {
    const rest = { ...record };
    delete rest.request;
    return rest;
  });
};
