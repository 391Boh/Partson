import { getAdminIdToken } from "app/lib/get-admin-token";

// Client side of the "Зміна" panel: types mirrored from app/lib/shift-server.ts
// and app/lib/shift-terminal.ts, the admin API call and formatting helpers.

export type Mode = "sale" | "in" | "out" | "barcode";
export type OperationKind = "sale" | "in" | "out" | "return";
/** The kinds with a draft (a return starts from a sale in the log). */
export type DraftKind = "sale" | "in" | "out";

export type Product = {
  code: string;
  name: string;
  article: string;
  producer: string;
  price: number;
  promoPrice: number | null;
  stock: number;
};

export type InvoiceLine = { code: string; name: string; quantity: number; price: number; sum: number };

export type Operation = {
  kind: OperationKind;
  admin: string;
  note: string;
  /** A return: the sale it returns. */
  baseId?: string;
  id: string;
  number: string;
  date: string;
  posted: boolean;
  cancelled: boolean;
  sum: number;
  lines: InvoiceLine[];
};

export type Settings = {
  customer: string;
  customerExists: boolean;
  warehouse: string;
  shop: string;
  organization: string;
  invoices60d: number;
  source: string;
  ready: boolean;
};

export type PaymentStatus = "queued" | "sent" | "paid" | "paid_unposted" | "declined" | "cancelled" | "expired" | "unknown";

export type Payment = {
  id: string;
  kind?: "purchase" | "refund";
  returnNumber?: string;
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
  admin: string;
  status: PaymentStatus;
  createdAt: number;
  message?: string;
  responseCode?: string;
  approvalCode?: string;
  rrn?: string;
  receiptNumber?: string;
  cardMask?: string;
  cancelRequested?: boolean;
};

export type TerminalStatus = {
  paired: boolean;
  online: boolean;
  lastSeenAt: number | null;
  terminal: { connected: boolean; vendor?: string; model?: string; address?: string; connection?: "usb" | "wifi"; error?: string; version?: string } | null;
  pairedBy: string;
  active: Payment | null;
};

export type FiscalRecord = {
  key: string;
  kind: "sell" | "return";
  invoiceNumber: string;
  receiptId: string;
  status: "pending" | "done" | "error";
  total: number;
  payment: "card" | "cash";
  createdAt: number;
  fiscalCode?: string;
  serial?: number;
  taxUrl?: string;
  error?: string;
  printed?: "queued" | "done" | "error";
};

export type PrroSettingsView = {
  enabled: boolean;
  ready: boolean;
  baseUrl: string;
  licenseKey: string;
  login: string;
  hasPassword: boolean;
  hasPin: boolean;
  printOnPax: boolean;
  updatedBy: string;
  updatedAt: number | null;
};

export type PrroShift = { status: string; serial: number | null; openedAt: string | null };

export type ReturnLine = { code: string; name: string; quantity: number; price: number; sum: number };

export type DraftLine = {
  code: string;
  name: string;
  article: string;
  quantity: number;
  price: number;
  promoPrice: number | null;
  stock: number;
};

export type Draft = { key: string; lines: DraftLine[]; comment: string; promo: boolean; reason: string };

export const PAYMENT_DONE: PaymentStatus[] = ["paid", "paid_unposted", "declined", "cancelled", "expired", "unknown"];

const money = new Intl.NumberFormat("uk-UA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const formatUah = (value: number) => `${money.format(value)} ₴`;
export const formatTime = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
};
export const formatCount = (value: number) => `${Number.isInteger(value) ? value : value.toFixed(2)} шт.`;

export const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export const emptyDraft = (): Draft => ({ key: newKey(), lines: [], comment: "", promo: true, reason: "" });

const draftStorageKey = (mode: DraftKind) => `partson:shift-draft:v2:${mode}`;

export const readDraft = (mode: DraftKind): Draft => {
  try {
    const raw = localStorage.getItem(draftStorageKey(mode)) ?? (mode === "sale" ? localStorage.getItem("partson:shift-draft:v1") : null);
    const parsed = JSON.parse(raw || "null") as Partial<Draft> | null;
    if (parsed && typeof parsed.key === "string" && Array.isArray(parsed.lines)) {
      return { ...emptyDraft(), ...parsed, promo: parsed.promo !== false, reason: parsed.reason ?? "" } as Draft;
    }
  } catch {
    /* fall through */
  }
  return emptyDraft();
};

export const saveDraft = (mode: DraftKind, draft: Draft) => {
  try {
    localStorage.setItem(draftStorageKey(mode), JSON.stringify(draft));
  } catch {
    /* private mode: the draft lives in memory only */
  }
};

export class ApiError extends Error {}

export const api = async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
  const token = await getAdminIdToken();
  if (!token) throw new ApiError("Увійдіть в обліковий запис адміністратора");
  const response = await fetch(path, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const data = (await response.json().catch(() => null)) as (T & { ok?: boolean; error?: string }) | null;
  if (!data) throw new ApiError("Сервер не відповів, спробуйте ще раз");
  if (!response.ok && !(data as { problems?: unknown }).problems) throw new ApiError(data.error || "Помилка запиту");
  return data;
};

export const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

export const vibrate = (pattern: number | number[] = 40) => {
  if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(pattern);
};
