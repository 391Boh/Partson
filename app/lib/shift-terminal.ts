import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  ShiftError,
  getShiftReturnable,
  listShiftInvoices,
  pickShiftReturnLines,
  postShiftInvoice,
  readCommentRrn,
  returnShiftSale,
  sumShiftLines,
  type ShiftDraftLine,
} from "app/lib/shift-server";
import {
  buildFiscalPrintHtml,
  findFiscalRecord,
  fiscalize,
  getPrroPublic,
  markFiscalPrinted,
  retryFiscal,
  shouldPrintOnPax,
  type FiscalLine,
  type FiscalPayment,
  type FiscalRecord,
} from "app/lib/shift-prro";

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
//
// Refunds go the same way: the PAX «Refund» of a sale's RRN, then a posted
// «Повернення від покупця» in 1C. A bridge older than 1.2 does not know
// refunds (it would run a purchase), so it is never handed one.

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
  /** purchase (default) or refund of a sale's card payment. */
  kind?: "purchase" | "refund";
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
  /** Refund: the sale payment's RRN, the returned lines and the 1C request key. */
  refundRrn?: string;
  lines?: ShiftDraftLine[];
  returnKey?: string;
  /** Refund: the posted 1C return document. */
  returnNumber?: string;
  /** Refund: the returned lines with names and sums, for the return receipt. */
  fiscalLines?: FiscalLine[];
};

/** A fiscal receipt waiting to be printed on the PAX. */
type PrintJob = {
  id: string;
  /** The fiscal record key. */
  key: string;
  html: string;
  status: "queued" | "sent" | "done" | "error";
  createdAt: number;
  sentAt?: number;
  message?: string;
};

type BridgeRecord = {
  tokenHash: string;
  pairedAt: number;
  pairedBy: string;
  lastSeenAt?: number;
  terminal?: TerminalInfo;
};

type State = { bridge: BridgeRecord | null; payments: TerminalPayment[]; prints?: PrintJob[] };

const QUEUED_TTL_MS = 90_000;
const SENT_TTL_MS = 4 * 60_000;
const ONLINE_MS = 30_000;
const KEEP_PAYMENTS = 60;
const ACTIVE: PaymentStatus[] = ["queued", "sent"];
const REFUND_BRIDGE_VERSION = [1, 2];

const isPurchase = (payment: TerminalPayment) => payment.kind !== "refund";

/** "1.2" ≥ [1, 2]. */
const bridgeSupports = (version: string | undefined, [major, minor]: number[]) => {
  const [a = 0, b = 0] = String(version ?? "").split(".").map((part) => Number(part) || 0);
  return a > major || (a === major && b >= minor);
};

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
    cached = {
      bridge: parsed.bridge ?? null,
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
      prints: Array.isArray(parsed.prints) ? parsed.prints : [],
    };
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
    state.prints = (state.prints ?? []).slice(-30);
    await save(state);
    return result;
  });
  chain = run.catch(() => undefined);
  return run;
};

const expire = (state: State, now = Date.now()) => {
  for (const job of state.prints ?? []) {
    if ((job.status === "queued" && now - job.createdAt > 10 * 60_000) || (job.status === "sent" && now - (job.sentAt ?? now) > 2 * 60_000)) {
      job.message = job.status === "queued" ? "Міст не взяв друк" : "PAX не повідомив про друк";
      job.status = "error";
      job.html = "";
    }
  }
  for (const payment of state.payments) {
    if (payment.status === "queued" && now - payment.createdAt > QUEUED_TTL_MS) {
      payment.status = "expired";
      payment.finishedAt = now;
      payment.message = "Програма-міст не взяла оплату: перевірте, що ПК у магазині увімкнений";
    } else if (payment.status === "sent" && now - (payment.sentAt ?? payment.createdAt) > SENT_TTL_MS) {
      payment.status = "unknown";
      payment.finishedAt = now;
      payment.message = isPurchase(payment)
        ? "Термінал не повідомив результат. Перевірте чек на PAX: якщо оплата пройшла — натисніть «Оплачено»"
        : "Термінал не повідомив результат повернення. Перевірте чек на PAX: якщо повернення пройшло — натисніть «Повернено»";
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
    printQueued: (state.prints ?? []).some((job) => job.status === "queued"),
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
const requireTerminal = async () => {
  const status = await getTerminalStatus();
  if (!status.paired) throw new ShiftError("Термінал не підключено: налаштуйте програму-міст", 409);
  if (!status.online) throw new ShiftError("Програма-міст на ПК магазину не на зв'язку", 409);
  if (status.terminal && !status.terminal.connected) {
    throw new ShiftError(`PAX не відповідає: ${status.terminal.error || "перевірте кабель USB або Wi-Fi і «Касове суміщення» на терміналі"}`, 409);
  }
  return status;
};

const newPaymentId = (prefix: string) =>
  // ecrRequestId: latin letters and digits only, ≤50, unique per batch.
  `${prefix}${Date.now().toString(36)}${randomBytes(6).toString("hex")}`.toUpperCase();

export const requestTerminalPayment = async (invoiceId: string, admin: string) => {
  await requireTerminal();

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
      (payment) => isPurchase(payment) && payment.invoiceId === invoiceId && (payment.status === "paid" || payment.status === "paid_unposted")
    );
    if (paid) throw new ShiftError("Цю накладну вже оплачено на терміналі", 409);
    const payment: TerminalPayment = {
      id: newPaymentId("PZ"),
      kind: "purchase",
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

/** The RRN of a sale's card payment: from the terminal queue, else from the 1C comment. */
const findSaleRrn = (state: State, saleId: string, comment: string) =>
  state.payments.find((payment) => isPurchase(payment) && payment.invoiceId === saleId && payment.rrn && payment.status !== "declined")?.rrn ||
  readCommentRrn(comment);

/** Queues a card refund of a posted sale (all that is left, or `lines`). The
 *  amount is priced from the 1C sale; `key` makes a repeated tap return the same refund. */
export const requestTerminalRefund = async (saleId: string, lines: ShiftDraftLine[] | null, admin: string, key: string) => {
  const existing = (await load()).payments.find((payment) => payment.returnKey === key);
  if (existing) return existing;
  const status = await requireTerminal();
  if (!bridgeSupports(status.terminal?.version, REFUND_BRIDGE_VERSION)) {
    throw new ShiftError("Програма-міст застаріла для повернень: завантажте нову версію в «Зміна» → PAX і перезапустіть її", 409);
  }
  const returnable = await getShiftReturnable(saleId);
  const picked = pickShiftReturnLines(returnable, lines);
  const amount = sumShiftLines(picked);
  if (!(amount > 0)) throw new ShiftError("Сума повернення нульова", 409);

  return withState((state) => {
    expire(state);
    const repeated = state.payments.find((payment) => payment.returnKey === key);
    if (repeated) return repeated;
    const active = state.payments.find((payment) => ACTIVE.includes(payment.status));
    if (active) throw new ShiftError(`Термінал зайнятий операцією за накладною № ${active.invoiceNumber}`, 409);
    const rrn = findSaleRrn(state, saleId, returnable.sale.comment);
    if (!rrn) throw new ShiftError("Цей продаж оплачено не карткою через PAX (немає RRN): поверніть готівкою", 409);
    const payment: TerminalPayment = {
      id: newPaymentId("PR"),
      kind: "refund",
      invoiceId: saleId,
      invoiceNumber: returnable.sale.number,
      amount,
      admin,
      status: "queued",
      createdAt: Date.now(),
      refundRrn: rrn,
      lines: picked.map((line) => ({ code: line.code, quantity: line.quantity })),
      fiscalLines: picked.map((line) => ({ code: line.code, name: line.name, quantity: line.quantity, sum: line.sum })),
      returnKey: key,
    };
    state.payments.push(payment);
    return payment;
  });
};

/** Whether a sale was paid by card on the PAX (a refund can go back to the card). */
export const getSaleRefundInfo = async (saleId: string, comment: string) => {
  const state = await load();
  const status = await getTerminalStatus();
  return {
    rrn: findSaleRrn(state, saleId, comment),
    bridgeReady: status.online && bridgeSupports(status.terminal?.version, REFUND_BRIDGE_VERSION),
  };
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
      if (isPurchase(payment) && payment.invoiceId === invoiceId && payment.status === "unknown") {
        payment.status = "paid";
        payment.message = "Оплату підтвердив продавець";
      }
    }
  });

/** «Повернено» by hand after an "unknown" refund: the seller saw the refund
 *  slip on the PAX. Writes the 1C return like an approved refund. */
export const confirmTerminalRefund = async (id: string, admin: string) => {
  const payment = await withState((state) => {
    const item = state.payments.find((entry) => entry.id === id);
    if (!item || item.kind !== "refund") throw new ShiftError("Повернення не знайдено", 404);
    if (item.status !== "unknown" && item.status !== "paid_unposted") throw new ShiftError("Це повернення не чекає підтвердження", 409);
    item.status = "paid_unposted";
    item.message = `Повернення підтвердив ${admin}`;
    return { ...item };
  });
  await finishRefund(payment, `повернення підтвердив ${admin}`);
  return (await load()).payments.find((entry) => entry.id === id) ?? payment;
};

/** Approved refund → the posted 1C return (same key: a retry never doubles it). */
const finishRefund = async (payment: TerminalPayment, note: string) => {
  let status: PaymentStatus = "paid";
  let message = payment.message;
  let returnNumber = payment.returnNumber;
  try {
    const result = await returnShiftSale(payment.invoiceId, payment.lines ?? null, {
      key: payment.returnKey || payment.id,
      comment: payment.admin,
      payment: note,
    });
    returnNumber = result.invoice.number;
  } catch (error) {
    status = "paid_unposted";
    message = `Кошти повернено на картку, але 1С не створила повернення: ${formatError(error)}. Натисніть «Провести повернення»`;
  }
  if (payment.fiscalLines?.length) {
    void runFiscal({
      key: `return:${payment.returnKey || payment.id}`,
      kind: "return",
      invoiceNumber: returnNumber || payment.invoiceNumber,
      lines: payment.fiscalLines,
      payment: { type: "card", rrn: payment.rrn, approvalCode: payment.approvalCode, cardMask: payment.cardMask, receiptNumber: payment.receiptNumber },
      cashier: payment.admin,
      relatedKey: payment.invoiceId,
    });
  }
  await withState((state) => {
    const item = state.payments.find((entry) => entry.id === payment.id);
    if (item) {
      item.status = status;
      if (message) item.message = message;
      if (returnNumber) item.returnNumber = returnNumber;
    }
  });
};

/** «Провести повернення» again after 1C failed: the money is already back on the card. */
export const retryRefundReturn = async (id: string) => {
  const payment = (await load()).payments.find((entry) => entry.id === id);
  if (!payment || payment.kind !== "refund") throw new ShiftError("Повернення не знайдено", 404);
  if (payment.status !== "paid_unposted") throw new ShiftError("Це повернення вже проведено", 409);
  await finishRefund(payment, refundNote(payment));
  return (await load()).payments.find((entry) => entry.id === id) ?? payment;
};

const refundNote = (payment: TerminalPayment) =>
  ["PAX повернення", payment.rrn && `RRN ${payment.rrn}`, payment.approvalCode && `код ${payment.approvalCode}`, payment.cardMask && `картка *${payment.cardMask}`]
    .filter(Boolean)
    .join(" ");

// ---- fiscal receipts (Checkbox) ------------------------------------------------

/** Registers the receipt when the ПРРО is set up, then prints it on the PAX.
 *  Never throws: a failure stays on the fiscal record for «Повторити чек». */
export const runFiscal = async (input: Parameters<typeof fiscalize>[0] | { retryKey: string }): Promise<FiscalRecord | null> => {
  try {
    if (!(await getPrroPublic()).ready) return null;
    const record = "retryKey" in input ? await retryFiscal(input.retryKey) : await fiscalize(input);
    if (record.status === "done" && !record.printed && (await shouldPrintOnPax())) await queueFiscalPrint(record.key).catch(() => undefined);
    return record;
  } catch (error) {
    console.error("[shift-prro]", formatError(error));
    return null;
  }
};

/** Puts a done fiscal receipt into the PAX print queue (a reprint too). */
export const queueFiscalPrint = async (key: string) => {
  const record = await findFiscalRecord(key);
  if (!record || record.status !== "done") throw new ShiftError("Чек ще не фіскалізовано", 409);
  const status = await getTerminalStatus();
  if (!status.online || !bridgeSupports(status.terminal?.version, REFUND_BRIDGE_VERSION)) {
    throw new ShiftError("Друк на PAX потребує програми-моста 1.2 на зв'язку", 409);
  }
  const html = await buildFiscalPrintHtml(record);
  await withState((state) => {
    state.prints = state.prints ?? [];
    state.prints.push({ id: newPaymentId("PP"), key, html, status: "queued", createdAt: Date.now() });
  });
  await markFiscalPrinted(key, "queued");
};

export const bridgePrinted = async (id: string, ok: boolean, message: string) => {
  const job = await withState((state) => {
    const item = (state.prints ?? []).find((entry) => entry.id === id);
    if (!item) return null;
    item.status = ok ? "done" : "error";
    item.message = clip(message, 200);
    item.html = "";
    return { ...item };
  });
  if (job) await markFiscalPrinted(job.key, ok ? "done" : "error");
};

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
    if (!next) {
      const job = bridgeSupports(info.version, REFUND_BRIDGE_VERSION) ? (state.prints ?? []).find((item) => item.status === "queued") : undefined;
      if (!job) return {};
      job.status = "sent";
      job.sentAt = Date.now();
      return { print: { id: job.id, html: job.html } };
    }
    if (!isPurchase(next) && !bridgeSupports(info.version, REFUND_BRIDGE_VERSION)) {
      // An old bridge would run a purchase instead: never hand it a refund.
      next.status = "declined";
      next.finishedAt = Date.now();
      next.message = "Програма-міст застаріла для повернень: оновіть її в «Зміна» → PAX. Кошти не рухались";
      return {};
    }
    next.status = "sent";
    next.sentAt = Date.now();
    return {
      payment: {
        id: next.id,
        kind: isPurchase(next) ? "purchase" : "refund",
        amount: next.amount.toFixed(2),
        invoiceNumber: next.invoiceNumber,
        ...(isPurchase(next) ? {} : { rrn: next.refundRrn }),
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
      (isPurchase(item)
        ? result.uncertain
          ? "Невідомо, чи пройшла оплата: перевірте чек на PAX"
          : "Оплату відхилено, кошти не списано"
        : result.uncertain
          ? "Невідомо, чи пройшло повернення: перевірте чек на PAX"
          : "Повернення відхилено, кошти не рухались");
    return null;
  });
  if (!payment) return;
  if (!isPurchase(payment)) {
    await finishRefund(payment, refundNote(payment));
    return;
  }

  // Approved: post the 1C invoice outside the state lock (1C can take seconds).
  const note = ["PAX", payment.rrn && `RRN ${payment.rrn}`, payment.approvalCode && `код ${payment.approvalCode}`, payment.cardMask && `картка *${payment.cardMask}`]
    .filter(Boolean)
    .join(" ");
  let status: PaymentStatus = "paid";
  let message = payment.message;
  const fiscalPayment: FiscalPayment = {
    type: "card",
    rrn: payment.rrn,
    approvalCode: payment.approvalCode,
    cardMask: payment.cardMask,
    receiptNumber: payment.receiptNumber,
  };
  try {
    const invoice = await postShiftInvoice(payment.invoiceId, note);
    void runFiscal({
      key: invoice.id,
      kind: "sell",
      invoiceNumber: invoice.number,
      lines: invoice.lines.map((line) => ({ code: line.code, name: line.name, quantity: line.quantity, sum: line.sum })),
      payment: fiscalPayment,
      cashier: payment.admin,
    });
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
