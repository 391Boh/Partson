// Client module: imported by ShiftPanel.tsx ("use client").
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Ban,
  Banknote,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  KeyRound,
  Loader2,
  RotateCcw,
  TriangleAlert,
  Usb,
  Wifi,
  WifiOff,
} from "lucide-react";

import {
  PAYMENT_DONE,
  api,
  errorText,
  formatUah,
  vibrate,
  type Operation,
  type Payment,
  type TerminalStatus,
} from "./shift-client";

/** Bring a card that just opened into view: on the phone it sits below the
 *  scanner and the draft. */
function useRevealOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    if (rect.top < 0 || rect.top > window.innerHeight - 120) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      node.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    }
  }, []);
  return ref;
}

// The PAX side of the panel: the terminal state pill, the pairing block for the
// shop PC bridge and the payment card shown after an invoice is created.

export function useTerminalStatus() {
  const [status, setStatus] = useState<TerminalStatus | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      const data = await api<{ terminal: TerminalStatus }>("/api/admin/shift?view=terminal");
      setStatus(data.terminal);
      setError("");
    } catch (cause) {
      setError(errorText(cause, "Стан термінала невідомий"));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  return { status, error, refresh };
}

export const terminalReady = (status: TerminalStatus | null) =>
  Boolean(status?.paired && status.online && status.terminal?.connected);

export function terminalLabel(status: TerminalStatus | null) {
  if (!status) return { tone: "muted" as const, text: "PAX: перевіряємо" };
  if (!status.paired) return { tone: "muted" as const, text: "PAX не підключено" };
  if (!status.online) return { tone: "warn" as const, text: "Міст не на зв'язку" };
  if (!status.terminal?.connected) return { tone: "warn" as const, text: "PAX не відповідає" };
  const via = status.terminal.connection === "usb" ? " · USB" : status.terminal.connection === "wifi" ? " · Wi-Fi" : "";
  return { tone: "ok" as const, text: `${status.terminal.vendor || "PAX"} ${status.terminal.model || ""}`.trim() + " на зв'язку" + via };
}

export function TerminalPill({ status, onClick, expanded }: { status: TerminalStatus | null; onClick: () => void; expanded: boolean }) {
  const label = terminalLabel(status);
  return (
    <button
      type="button"
      className={`shift-pill shift-pill-${label.tone}`}
      onClick={onClick}
      aria-expanded={expanded}
      aria-controls="shift-terminal"
    >
      {label.tone === "ok" ? <Wifi className="h-3.5 w-3.5" aria-hidden /> : <WifiOff className="h-3.5 w-3.5" aria-hidden />}
      <span>{label.text}</span>
    </button>
  );
}

export function TerminalPanel({ status, onChanged }: { status: TerminalStatus | null; onChanged: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [via, setVia] = useState<"usb" | "wifi">(status?.terminal?.connection === "wifi" ? "wifi" : "usb");
  const label = terminalLabel(status);
  const sectionRef = useRevealOnMount<HTMLElement>();

  const pair = async () => {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ token: string }>("/api/admin/shift", { method: "POST", body: { op: "pair-terminal" } });
      setToken(data.token);
      setConfirming(false);
      onChanged();
    } catch (cause) {
      setError(errorText(cause, "Не вдалося створити токен"));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  // The bridge reads this file on its first start: no questions, it finds the
  // PAX on USB or in the shop network itself and encrypts the token.
  const downloadConfig = () => {
    const config = { site: window.location.origin, connection: "auto", merchantId: "0", token: `plain:${token}` };
    const url = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "partson-pax-bridge.json";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const seen = status?.lastSeenAt ? new Date(status.lastSeenAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";

  return (
    <section ref={sectionRef} id="shift-terminal" className="shift-card shift-reveal" aria-labelledby="shift-terminal-title">
      <h2 id="shift-terminal-title" className="shift-section-title">Термінал PAX</h2>
      <dl className="shift-facts mt-2">
        <div><dt>Стан</dt><dd className={`shift-tone-${label.tone}`}>{label.text}</dd></div>
        {status?.terminal?.address ? <div><dt>Підключення</dt><dd className="tabular-nums">{status.terminal.address}</dd></div> : null}
        {status?.terminal?.error && !status.terminal.connected ? <div><dt>Помилка</dt><dd>{status.terminal.error}</dd></div> : null}
        {seen ? <div><dt>Міст на зв&apos;язку</dt><dd className="tabular-nums">{seen}</dd></div> : null}
        {status?.pairedBy ? <div><dt>Підключив</dt><dd>{status.pairedBy}</dd></div> : null}
      </dl>

      {token ? (
        <div className="shift-token mt-3" role="status">
          <p className="text-sm font-semibold text-white">Токен створено. Завантажте файл налаштувань — він показується лише зараз</p>
          <button type="button" className="shift-button shift-button-primary mt-2 w-full" onClick={downloadConfig}>
            <Download className="h-4 w-4" aria-hidden /> Файл налаштувань (.json)
          </button>
          <details className="mt-2">
            <summary className="shift-summary">Показати токен для ручного налаштування</summary>
            <code className="shift-token-value">{token}</code>
            <button type="button" className="shift-button mt-2 w-full" onClick={() => void copy()}>
              {copied ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
              {copied ? "Скопійовано" : "Скопіювати токен"}
            </button>
          </details>
        </div>
      ) : null}

      <div className="shift-segment mt-3" role="group" aria-label="Як підключено PAX до ПК">
        <button type="button" aria-pressed={via === "usb"} onClick={() => setVia("usb")}>
          <Usb className="h-4 w-4" aria-hidden /> Кабель USB
        </button>
        <button type="button" aria-pressed={via === "wifi"} onClick={() => setVia("wifi")}>
          <Wifi className="h-4 w-4" aria-hidden /> Wi-Fi
        </button>
      </div>
      <ol className="shift-steps mt-3">
        {via === "usb" ? (
          <>
            <li>Попросіть ПриватБанк (0 800 500 030) увімкнути на PAX «Касове суміщення» за протоколом JSON через <b>USB</b> і дати драйвер USB для PAX під Windows.</li>
            <li>Встановіть драйвер і з&apos;єднайте PAX з ПК кабелем USB, що йшов у комплекті.</li>
          </>
        ) : (
          <>
            <li>Попросіть ПриватБанк (0 800 500 030) увімкнути на PAX «Касове суміщення» за протоколом JSON через <b>Wi-Fi</b>, «не жорстке», друк чека — на терміналі.</li>
            <li>Підключіть PAX до тієї ж Wi-Fi мережі, що й ПК. Краще закріпити за ним постійну IP-адресу в роутері.</li>
          </>
        )}
        <li>Натисніть «Підключити програму-міст» нижче й завантажте файл налаштувань, а також два файли програми — в одну папку на ПК магазину.</li>
        <li>Запустіть <b>start-partson-pax-bridge.cmd</b>. Програма сама знайде термінал{via === "usb" ? " на USB" : " у мережі"} і запускатиметься разом з Windows.</li>
      </ol>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <a className="shift-button" href="/downloads/start-partson-pax-bridge.cmd" download>
          <Download className="h-4 w-4" aria-hidden /> Запуск (.cmd)
        </a>
        <a className="shift-button" href="/downloads/partson-pax-bridge.ps1" download>
          <Download className="h-4 w-4" aria-hidden /> Програма-міст (.ps1)
        </a>
      </div>

      {error ? <p className="shift-notice shift-notice-error mt-3">{error}</p> : null}
      {confirming ? (
        <div className="shift-confirm mt-3">
          <p className="text-sm text-amber-100">
            {status?.paired ? "Старий токен перестане працювати, і міст потрібно буде налаштувати заново." : "Створити токен для програми-моста?"}
          </p>
          <div className="mt-2 flex gap-2">
            <button type="button" className="shift-button shift-button-primary flex-1" onClick={() => void pair()} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="h-4 w-4" aria-hidden />}
              Створити токен
            </button>
            <button type="button" className="shift-button" onClick={() => setConfirming(false)}>Ні</button>
          </div>
        </div>
      ) : (
        <button type="button" className="shift-button mt-3 w-full" onClick={() => setConfirming(true)}>
          <KeyRound className="h-4 w-4" aria-hidden /> {status?.paired ? "Підключити міст заново" : "Підключити програму-міст"}
        </button>
      )}
    </section>
  );
}

const STEP_ORDER = ["queued", "sent", "done"] as const;

function PaymentSteps({ payment }: { payment: Payment | null }) {
  const step = !payment ? -1 : payment.status === "queued" ? 0 : payment.status === "sent" ? 1 : 2;
  const labels = ["Надіслано", "Оплата на PAX", "Проведено в 1С"];
  return (
    <ol className="shift-progress" aria-label="Хід оплати">
      {STEP_ORDER.map((key, index) => (
        <li key={key} data-state={index < step ? "done" : index === step ? "current" : "todo"}>
          <span>{labels[index]}</span>
        </li>
      ))}
    </ol>
  );
}

const paymentTone = (payment: Payment | null) => {
  if (!payment) return "idle";
  if (payment.status === "paid") return "ok";
  if (payment.status === "queued" || payment.status === "sent") return "busy";
  if (payment.status === "declined" || payment.status === "cancelled" || payment.status === "expired") return "fail";
  return "warn";
};

/** After the invoice is created: send its sum to the PAX, follow the payment,
 *  or confirm a manual payment. */
export function PaymentCard({
  invoice,
  terminal,
  onChanged,
  onClose,
  onTerminalChanged,
}: {
  invoice: Operation;
  terminal: TerminalStatus | null;
  /** The invoice changed in 1C (posted): reload the operations log. */
  onChanged: () => void;
  /** «Наступний покупець»: hide the card. */
  onClose: () => void;
  onTerminalChanged: () => void;
}) {
  const [payment, setPayment] = useState<Payment | null>(
    terminal?.active && terminal.active.invoiceId === invoice.id ? terminal.active : null
  );
  const [busy, setBusy] = useState<"" | "send" | "cancel" | "manual">("");
  const [askManual, setAskManual] = useState(false);
  const [error, setError] = useState("");
  const [posted, setPosted] = useState(invoice.posted);
  const [confirmResend, setConfirmResend] = useState(false);
  const settledRef = useRef(false);
  const sectionRef = useRevealOnMount<HTMLElement>();

  // Follow the payment while it is on its way or on the terminal.
  useEffect(() => {
    if (!payment || PAYMENT_DONE.includes(payment.status)) return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      try {
        const data = await api<{ payment: Payment }>(`/api/admin/shift?view=payment&id=${encodeURIComponent(payment.id)}`);
        if (!stopped) setPayment(data.payment);
      } catch {
        /* keep polling */
      }
    }, 1200);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [payment]);

  useEffect(() => {
    if (!payment || settledRef.current) return;
    if (payment.status === "paid") {
      settledRef.current = true;
      setPosted(true);
      vibrate([60, 40, 60]);
      onChanged();
      onTerminalChanged();
    } else if (PAYMENT_DONE.includes(payment.status)) {
      vibrate(120);
      onTerminalChanged();
    }
  }, [payment, onChanged, onTerminalChanged]);

  const send = async () => {
    setBusy("send");
    setError("");
    setConfirmResend(false);
    settledRef.current = false;
    try {
      const data = await api<{ payment: Payment }>("/api/admin/shift", { method: "POST", body: { op: "pay", id: invoice.id } });
      setPayment(data.payment);
      onTerminalChanged();
    } catch (cause) {
      setError(errorText(cause, "Не вдалося надіслати суму на PAX"));
    } finally {
      setBusy("");
    }
  };

  const cancel = async () => {
    if (!payment) return;
    setBusy("cancel");
    try {
      const data = await api<{ payment: Payment }>("/api/admin/shift", { method: "POST", body: { op: "pay-cancel", id: payment.id } });
      setPayment(data.payment);
    } catch (cause) {
      setError(errorText(cause, "Не вдалося скасувати оплату"));
    } finally {
      setBusy("");
    }
  };

  /** Posted by hand; the payment form goes to the ПРРО receipt. */
  const manual = async (payType: "cash" | "card") => {
    setBusy("manual");
    setError("");
    try {
      await api<{ invoice: Operation }>("/api/admin/shift", { method: "POST", body: { op: "post", id: invoice.id, payType } });
      setPosted(true);
      setAskManual(false);
      vibrate([60, 40, 60]);
      onChanged();
    } catch (cause) {
      setError(errorText(cause, "Не вдалося провести накладну"));
    } finally {
      setBusy("");
    }
  };

  const ready = terminalReady(terminal);
  const active = payment && !PAYMENT_DONE.includes(payment.status);
  const tone = posted && !payment ? "ok" : paymentTone(payment);
  const card = payment?.cardMask ? ` · картка *${payment.cardMask}` : "";

  return (
    <section ref={sectionRef} className="shift-card shift-pay shift-reveal" data-tone={tone} aria-live="polite" aria-labelledby="shift-pay-title">
      <p id="shift-pay-title" className="shift-pay-head">
        Накладна № {invoice.number}
        <span className="shift-muted"> · {invoice.lines.length} поз.</span>
      </p>
      <p className="shift-pay-sum">{formatUah(invoice.sum)}</p>

      {payment ? <PaymentSteps payment={payment} /> : null}

      {payment?.status === "queued" ? <p className="shift-pay-text">Передаємо суму на PAX…</p> : null}
      {payment?.status === "sent" ? (
        <p className="shift-pay-text">
          {payment.cancelRequested ? "Скасовуємо на терміналі…" : "Сума на терміналі. Покупець прикладає картку або телефон."}
        </p>
      ) : null}
      {payment?.status === "paid" || (posted && !payment) ? (
        <p className="shift-pay-text shift-tone-ok">
          <CheckCircle2 className="h-4 w-4" aria-hidden />
          {payment ? `Оплачено${card}${payment.rrn ? ` · RRN ${payment.rrn}` : ""}. Накладну проведено, сліп надруковано на PAX.` : "Накладну проведено, залишки списано."}
        </p>
      ) : null}
      {payment && ["declined", "cancelled", "expired", "unknown", "paid_unposted"].includes(payment.status) ? (
        <p className={`shift-pay-text ${payment.status === "unknown" || payment.status === "paid_unposted" ? "shift-tone-warn" : "shift-tone-fail"}`}>
          <TriangleAlert className="h-4 w-4 flex-none" aria-hidden />
          {payment.message || "Оплата не пройшла"}
        </p>
      ) : null}
      {error ? <p className="shift-notice shift-notice-error mt-2">{error}</p> : null}

      {!posted ? (
        <div className="shift-pay-actions">
          {active ? (
            <button type="button" className="shift-button w-full" onClick={() => void cancel()} disabled={busy !== "" || payment?.cancelRequested}>
              {busy === "cancel" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Ban className="h-4 w-4" aria-hidden />}
              Скасувати оплату
            </button>
          ) : payment?.status === "paid_unposted" ? (
            <button type="button" className="shift-button shift-button-primary w-full" onClick={() => void manual("card")} disabled={busy !== ""}>
              {busy === "manual" ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <CheckCircle2 className="h-5 w-5" aria-hidden />}
              Провести накладну
            </button>
          ) : payment?.status === "unknown" && !confirmResend ? (
            <>
              <button type="button" className="shift-button shift-button-primary w-full" onClick={() => void manual("card")} disabled={busy !== ""}>
                {busy === "manual" ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <CheckCircle2 className="h-5 w-5" aria-hidden />}
                На PAX є чек — оплачено
              </button>
              <button type="button" className="shift-button w-full" onClick={() => setConfirmResend(true)} disabled={busy !== ""}>
                <RotateCcw className="h-4 w-4" aria-hidden /> Чека немає — надіслати ще раз
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="shift-button shift-button-primary shift-button-lg w-full"
                onClick={() => void send()}
                disabled={busy !== "" || !ready}
              >
                {busy === "send" ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : payment ? <RotateCcw className="h-5 w-5" aria-hidden /> : <CreditCard className="h-5 w-5" aria-hidden />}
                {payment ? "Надіслати на PAX ще раз" : "Надіслати суму на PAX"}
              </button>
              {!ready ? <p className="shift-muted text-center">{terminalLabel(terminal).text}. Можна ввести суму на PAX вручну.</p> : null}
              {askManual ? (
                <div className="shift-confirm" role="group" aria-label="Як оплатили">
                  <p className="text-sm text-amber-50">Як покупець заплатив {formatUah(invoice.sum)}?</p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button type="button" className="shift-button" onClick={() => void manual("cash")} disabled={busy !== ""}>
                      {busy === "manual" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Banknote className="h-4 w-4" aria-hidden />}
                      Готівкою
                    </button>
                    <button type="button" className="shift-button" onClick={() => void manual("card")} disabled={busy !== ""}>
                      <CreditCard className="h-4 w-4" aria-hidden /> Карткою
                    </button>
                  </div>
                  <button type="button" className="shift-link mt-1" onClick={() => setAskManual(false)}>Назад</button>
                </div>
              ) : (
                <button type="button" className="shift-button w-full" onClick={() => setAskManual(true)} disabled={busy !== ""}>
                  <CheckCircle2 className="h-4 w-4" aria-hidden /> Оплачено без PAX (готівка або вручну)
                </button>
              )}
            </>
          )}
          {confirmResend ? (
            <div className="shift-confirm">
              <p className="text-sm text-amber-100">Надсилайте вдруге лише якщо на PAX немає чека цієї оплати, інакше покупець заплатить двічі.</p>
              <div className="mt-2 flex gap-2">
                <button type="button" className="shift-button shift-button-primary flex-1" onClick={() => void send()} disabled={busy !== "" || !ready}>
                  Надіслати ще раз
                </button>
                <button type="button" className="shift-button" onClick={() => setConfirmResend(false)}>Ні</button>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <button type="button" className="shift-button mt-3 w-full" onClick={onClose}>
          Наступний покупець
        </button>
      )}
    </section>
  );
}
