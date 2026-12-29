import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { ShiftError, listShiftInvoices, postShiftInvoice } from "app/lib/shift-server";

// Admin "Зміна" → PrivatBank PAX terminal. The site runs on a server on the
// internet and the PAX sits in the shop's Wi-Fi, so neither the server nor the
// phone's browser can reach it. A small bridge on the shop PC
// (public/downloads/partson-pax-bridge.ps1) keeps the TCP connection to the
// terminal (PrivatBank JSON protocol, port 2000) and polls this queue over
// HTTPS with its own token. Only one payment is ever in flight.
//
// Money safety: a payment that reached the terminal ("sent") is NEVER resent
// automatically. If no result comes back, it turns "unknown" and the seller
// checks the terminal; the bridge itself recovers lost answers with
// GetReceiptInfo by ecrRequestId (the job id). An approved payment posts the
// 1C invoice with the RRN and approval code in its comment.

export type TerminalInfo = {
  connected: boolean;
  vendor?: string;
  model?: string;
  address?: string;
  /** How the bridge reaches the PAX: USB (virtual COM port) or Wi-Fi/LAN. */
  connection?: "usb" | "wifi";
  error?: string;
  version?: string;
};

export type PaymentStatus =
  | "queued" // waiting for the bridge to take it
  | "sent" // on the terminal: the customer is paying
  | "paid" // approved and the 1C invoice is posted
  | "paid_unposted" // approved, but 1C did not post the invoice: post it by hand
  | "declined" // the terminal or the bank declined it, nothing charged
  | "cancelled" // cancelled before or during the payment, nothing charged
  | "expired" // the bridge never took it (offline), nothing sent
  | "unknown"; // sent, but no answer: check the terminal

export type TerminalPayment = {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
  admin: string;
  status: PaymentStatus;
  createdAt: number;
  sentAt?: number;
  finishedAt?: number;
  cancelRequested?: boolean;
  message?: string;
  responseCode?: string;
  approvalCode?: string;
  rrn?: string;
  receiptNumber?: string;
  cardMask?: string;
};

type BridgeRecord = {
  tokenHash: string;
  pairedAt: number;
  pairedBy: string;
  lastSeenAt?: number;
  terminal?: TerminalInfo;
};

type State = { bridge: BridgeRecord | null; payments: TerminalPayment[] };

const QUEUED_TTL_MS = 90_000;
const SENT_TTL_MS = 4 * 60_000;
const ONLINE_MS = 30_000;
const KEEP_PAYMENTS = 60;
const ACTIVE: PaymentStatus[] = ["queued", "sent"];

// Survives deploys: releases change directory, partson-data does not.
const dataDir = () =>
  process.env.SHIFT_DATA_DIR?.trim() ||
  (existsSync("/var/www/partson-data") ? "/var/www/partson-data/shift" : path.join(process.cwd(), ".cache", "shift"));
const statePath = () => path.join(dataDir(), "terminal.json");

let cached: State | null = null;
let chain: Promise<unknown> = Promise.resolve();

const load = async (): Promise<State> => {
  if (cached) return cached;
  try {
    const parsed = JSON.parse(await readFile(statePath(), "utf8")) as State;
    cached = { bridge: parsed.bridge ?? null, payments: Array.isArray(parsed.payments) ? parsed.payments : [] };
  } catch {
    cached = { bridge: null, payments: [] };
  }
  return cached;
};

const save = async (state: State) => {
  cached = state;
  await mkdir(dataDir(), { recursive: true });
  const file = statePath();
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
  await rename(temp, file);
};

/** Serializes every read-modify-write of the state file. */
const withState = <T,>(change: (state: State) => T | Promise<T>): Promise<T> => {
  const run = chain.then(async () => {
    const state = await load();
    const result = await change(state);
    expire(state);
    state.payments = state.payments.slice(-KEEP_PAYMENTS);
    await save(state);
    return result;
  });
  chain = run.catch(() => undefined);
  return run;
};

const expire = (state: State, now = Date.now()) => {
  for (const payment of state.payments) {
    if (payment.status === "queued" && now - payment.createdAt > QUEUED_TTL_MS) {
      payment.status = "expired";
      payment.finishedAt = now;
      payment.message = "Програма-міст не взяла оплату: перевірте, що ПК у магазині увімкнений";
    } else if (payment.status === "sent" && now - (payment.sentAt ?? payment.createdAt) > SENT_TTL_MS) {
      payment.status = "unknown";
      payment.finishedAt = now;
      payment.message = "Термінал не повідомив результат. Перевірте чек на PAX: якщо оплата пройшла — натисніть «Оплачено»";
    }
  }
};

const hashToken = (token: string) => createHash("sha256").update(token).digest();

export const toPublicPayment = (payment: TerminalPayment) => ({ ...payment });

const isOnline = (bridge: BridgeRecord | null, now = Date.now()) =>
  Boolean(bridge?.lastSeenAt && now - bridge.lastSeenAt < ONLINE_MS);

export const getTerminalStatus = async () => {
  const state = await load();
  const before = JSON.stringify(state.payments.map((payment) => payment.status));
  expire(state);
  if (JSON.stringify(state.payments.map((payment) => payment.status)) !== before) await withState(() => undefined);
  const active = state.payments.find((payment) => ACTIVE.includes(payment.status)) ?? null;
  return {
    paired: Boolean(state.bridge),
    online: isOnline(state.bridge),
    lastSeenAt: state.bridge?.lastSeenAt ?? null,
    terminal: state.bridge?.terminal ?? null,
    pairedBy: state.bridge?.pairedBy ?? "",
    active,
  };
};

/** New bridge token, shown to the admin once. Replaces the previous bridge. */
export const pairBridge = (admin: string) =>
  withState((state) => {
    const token = randomBytes(32).toString("base64url");
    state.bridge = { tokenHash: hashToken(token).toString("hex"), pairedAt: Date.now(), pairedBy: admin };
    return token;
  });

export const verifyBridgeToken = async (token: string) => {
  if (!token || token.length < 20 || token.length > 200) return false;
  const state = await load();
  if (!state.bridge) return false;
  const expected = Buffer.from(state.bridge.tokenHash, "hex");
  const actual = hashToken(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

const formatError = (error: unknown) => (error instanceof Error ? error.message : "Помилка");

/** Queues a payment of a 1C invoice on the terminal. The amount comes from 1C. */
export const requestTerminalPayment = async (invoiceId: string, admin: string) => {
  const status = await getTerminalStatus();
  if (!status.paired) throw new ShiftError("Термінал не підключено: налаштуйте програму-міст", 409);
  if (!status.online) throw new ShiftError("Програма-міст на ПК магазину не на зв'язку", 409);
  if (status.terminal && !status.terminal.connected) {
    throw new ShiftError(`PAX не відповідає: ${status.terminal.error || "перевірте кабель USB або Wi-Fi і «Касове суміщення» на терміналі"}`, 409);
  }

  const invoices = await listShiftInvoices(3);
  const invoice = invoices.find((item) => item.id === invoiceId);
  if (!invoice) throw new ShiftError("Накладну не знайдено серед накладних панелі за 3 дні", 404);
  if (invoice.cancelled) throw new ShiftError("Накладну скасовано", 409);
  if (invoice.posted) throw new ShiftError("Накладну вже проведено — оплата не потрібна", 409);
  if (!(invoice.sum > 0)) throw new ShiftError("Сума накладної нульова", 409);

  return withState((state) => {
    expire(state);
    const active = state.payments.find((payment) => ACTIVE.includes(payment.status));
    if (active) {
      if (active.invoiceId === invoiceId) return active;
      throw new ShiftError(`Термінал зайнятий оплатою накладної № ${active.invoiceNumber}`, 409);
    }
    const paid = state.payments.find(
      (payment) => payment.invoiceId === invoiceId && (payment.status === "paid" || payment.status === "paid_unposted")
    );
    if (paid) throw new ShiftError("Цю накладну вже оплачено на терміналі", 409);
    const payment: TerminalPayment = {
      // ecrRequestId: latin letters and digits only, ≤50, unique per batch.
      id: `PZ${Date.now().toString(36)}${randomBytes(6).toString("hex")}`.toUpperCase(),
      invoiceId,
      invoiceNumber: invoice.number,
      amount: Math.round(invoice.sum * 100) / 100,
      admin,
      status: "queued",
      createdAt: Date.now(),
    };
    state.payments.push(payment);
    return payment;
  });
};

export const getTerminalPayment = async (id: string) => {
  await getTerminalStatus();
  return (await load()).payments.find((payment) => payment.id === id) ?? null;
};

/** Queued → cancelled at once; on the terminal → the bridge sends interrupt. */
export const cancelTerminalPayment = (id: string) =>
  withState((state) => {
    const payment = state.payments.find((item) => item.id === id);
    if (!payment) throw new ShiftError("Оплату не знайдено", 404);
    if (payment.status === "queued") {
      payment.status = "cancelled";
      payment.finishedAt = Date.now();
      payment.message = "Скасовано до надсилання на термінал";
    } else if (payment.status === "sent") {
      payment.cancelRequested = true;
    }
    return payment;
  });

/** «Оплачено» by hand after an "unknown" result: the seller saw the slip. */
export const markTerminalPaymentChecked = (invoiceId: string) =>
  withState((state) => {
    for (const payment of state.payments) {
      if (payment.invoiceId === invoiceId && payment.status === "unknown") {
        payment.status = "paid";
        payment.message = "Оплату підтвердив продавець";
      }
    }
  });

// ---- the bridge side -------------------------------------------------------

/** Bridge heartbeat: records the terminal state; hands over the next payment,
 *  or tells it to interrupt the one in progress. */
export const bridgePoll = (info: TerminalInfo, activeId: string) =>
  withState((state) => {
    if (!state.bridge) throw new ShiftError("Міст не підключено", 401);
    state.bridge.lastSeenAt = Date.now();
    state.bridge.terminal = info;
    expire(state);

    if (activeId) {
      const active = state.payments.find((payment) => payment.id === activeId);
      return { cancel: Boolean(active?.cancelRequested) || !active || !ACTIVE.includes(active.status) };
    }
    if (!info.connected) return {};
    const next = state.payments.find((payment) => payment.status === "queued");
    if (!next) return {};
    next.status = "sent";
    next.sentAt = Date.now();
    return {
      payment: {
        id: next.id,
        amount: next.amount.toFixed(2),
        invoiceNumber: next.invoiceNumber,
      },
    };
  });

export type BridgeResult = {
  approved: boolean;
  /** true when the bridge cannot tell if the card was charged. */
  uncertain?: boolean;
  responseCode?: string;
  approvalCode?: string;
  rrn?: string;
  receiptNumber?: string;
  cardMask?: string;
  amount?: string;
  message?: string;
};

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max) : "");

export const bridgeReport = async (id: string, result: BridgeResult) => {
  const payment = await withState((state) => {
    const item = state.payments.find((entry) => entry.id === id);
    if (!item) throw new ShiftError("Оплату не знайдено", 404);
    if (!["sent", "unknown", "expired", "cancelled"].includes(item.status)) return null; // already settled
    const charged = Number(String(result.amount ?? "").replace(",", "."));
    item.responseCode = clip(result.responseCode, 8);
    item.approvalCode = clip(result.approvalCode, 12);
    item.rrn = clip(result.rrn, 24);
    item.receiptNumber = clip(result.receiptNumber, 24);
    item.cardMask = clip(result.cardMask, 8);
    item.finishedAt = Date.now();
    if (result.approved) {
      if (Number.isFinite(charged) && charged > 0 && Math.abs(charged - item.amount) > 0.009) {
        item.message = `Увага: термінал списав ${charged.toFixed(2)} ₴ замість ${item.amount.toFixed(2)} ₴`;
      }
      item.status = "paid_unposted"; // until 1C posts it below
      return { ...item };
    }
    item.status = result.uncertain ? "unknown" : item.cancelRequested ? "cancelled" : "declined";
    item.message =
      clip(result.message, 200) ||
      (result.uncertain ? "Невідомо, чи пройшла оплата: перевірте чек на PAX" : "Оплату відхилено, кошти не списано");
    return null;
  });
  if (!payment) return;

  // Approved: post the 1C invoice outside the state lock (1C can take seconds).
  const note = ["PAX", payment.rrn && `RRN ${payment.rrn}`, payment.approvalCode && `код ${payment.approvalCode}`, payment.cardMask && `картка *${payment.cardMask}`]
    .filter(Boolean)
    .join(" ");
  let status: PaymentStatus = "paid";
  let message = payment.message;
  try {
    await postShiftInvoice(payment.invoiceId, note);
  } catch (error) {
    status = "paid_unposted";
    message = `Оплату отримано, але 1С не провела накладну: ${formatError(error)}. Проведіть її в панелі кнопкою «Оплачено» або в 1С`;
  }
  await withState((state) => {
    const item = state.payments.find((entry) => entry.id === id);
    if (item) {
      item.status = status;
      if (message) item.message = message;
    }
  });
};
