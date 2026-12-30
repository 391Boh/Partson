// Client module: imported by ShiftPanel.tsx ("use client").
import { useEffect, useMemo, useRef, useState } from "react";
import { Banknote, CheckCircle2, CreditCard, Loader2, Minus, Plus, TriangleAlert, Undo2, X } from "lucide-react";

import { terminalLabel } from "./ShiftPayment";
import {
  PAYMENT_DONE,
  api,
  errorText,
  formatCount,
  formatUah,
  newKey,
  vibrate,
  type Operation,
  type Payment,
  type ReturnLine,
  type TerminalStatus,
} from "./shift-client";

// Return of a posted panel sale: pick what comes back (all of it by default),
// then refund it to the card on the PAX (by the sale's RRN) or in cash. Either
// way 1C gets a posted «Повернення від покупця» and, with the ПРРО on, a return
// receipt is registered. The amounts are the 1C sale prices, computed on the
// server; one request key per card, so a repeated tap never refunds twice.

type Returnable = { sale: Operation; lines: ReturnLine[]; returned: Operation[]; card: boolean; bridgeReady: boolean };

const round2 = (value: number) => Math.round(value * 100) / 100;

export function ReturnCard({
  sale,
  terminal,
  onChanged,
  onClose,
}: {
  sale: Operation;
  terminal: TerminalStatus | null;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<Returnable | null>(null);
  const [loadError, setLoadError] = useState("");
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<"" | "card" | "cash" | "confirm" | "retry">("");
  const [confirmCash, setConfirmCash] = useState(false);
  const [error, setError] = useState("");
  const [payment, setPayment] = useState<Payment | null>(null);
  const [doneNumber, setDoneNumber] = useState("");
  const keyRef = useRef(newKey());
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let cancelled = false;
    api<Returnable>(`/api/admin/shift?view=returnable&id=${encodeURIComponent(sale.id)}`)
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setPicked(Object.fromEntries(result.lines.map((line) => [line.code, line.quantity])));
      })
      .catch((cause) => !cancelled && setLoadError(errorText(cause, "Не вдалося завантажити продаж")));
    sectionRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    return () => {
      cancelled = true;
    };
  }, [sale.id]);

  // Follow the refund on the terminal.
  useEffect(() => {
    if (!payment || PAYMENT_DONE.includes(payment.status)) return;
    const timer = window.setInterval(async () => {
      try {
        const result = await api<{ payment: Payment }>(`/api/admin/shift?view=payment&id=${encodeURIComponent(payment.id)}`);
        setPayment(result.payment);
        if (result.payment.status === "paid") {
          vibrate([60, 40, 60]);
          onChanged();
        }
      } catch {
        /* keep polling */
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [payment, onChanged]);

  const lines = useMemo(
    () =>
      (data?.lines ?? [])
        .map((line) => ({ ...line, take: Math.min(line.quantity, Math.max(0, picked[line.code] ?? 0)) }))
        .map((line) => ({ ...line, refund: round2((line.sum * line.take) / line.quantity) })),
    [data, picked]
  );
  const chosen = lines.filter((line) => line.take > 0);
  const total = round2(chosen.reduce((sum, line) => sum + line.refund, 0));
  const all = chosen.length === lines.length && lines.every((line) => line.take === line.quantity);
  const requestLines = all ? undefined : chosen.map((line) => ({ code: line.code, quantity: line.take }));
  const cardReady = Boolean(data?.card && data.bridgeReady && terminal?.online && terminal.terminal?.connected);

  const refundToCard = async () => {
    setBusy("card");
    setError("");
    try {
      const result = await api<{ payment: Payment }>("/api/admin/shift", {
        method: "POST",
        body: { op: "refund", id: sale.id, key: keyRef.current, ...(requestLines ? { lines: requestLines } : {}) },
      });
      setPayment(result.payment);
    } catch (cause) {
      setError(errorText(cause, "Не вдалося надіслати повернення на PAX"));
    } finally {
      setBusy("");
    }
  };

  const refundCash = async () => {
    setBusy("cash");
    setError("");
    try {
      const result = await api<{ invoice: Operation }>("/api/admin/shift", {
        method: "POST",
        body: { op: "return-cash", id: sale.id, key: keyRef.current, ...(requestLines ? { lines: requestLines } : {}) },
      });
      setDoneNumber(result.invoice.number);
      vibrate([60, 40, 60]);
      onChanged();
    } catch (cause) {
      setError(errorText(cause, "Повернення не проведено, спробуйте ще раз"));
    } finally {
      setBusy("");
      setConfirmCash(false);
    }
  };

  const settle = async (op: "refund-confirm" | "refund-retry") => {
    if (!payment) return;
    setBusy(op === "refund-confirm" ? "confirm" : "retry");
    setError("");
    try {
      const result = await api<{ payment: Payment }>("/api/admin/shift", { method: "POST", body: { op, id: payment.id } });
      setPayment(result.payment);
      if (result.payment.status === "paid") onChanged();
    } catch (cause) {
      setError(errorText(cause, "Не вдалося провести повернення"));
    } finally {
      setBusy("");
    }
  };

  const finished = Boolean(doneNumber) || payment?.status === "paid";
  const inFlight = payment && !PAYMENT_DONE.includes(payment.status);
  const failed = payment && ["declined", "cancelled", "expired"].includes(payment.status);

  return (
    <section ref={sectionRef} className="shift-card shift-pay shift-reveal" data-tone={finished ? "ok" : failed ? "fail" : "return"} aria-live="polite" aria-labelledby="shift-return-title">
      <div className="shift-panel-head">
        <p id="shift-return-title" className="shift-pay-head">
          <Undo2 className="h-4 w-4" aria-hidden /> Повернення за № {sale.number}
        </p>
        {!inFlight ? (
          <button type="button" className="shift-icon-button" onClick={onClose} aria-label="Закрити повернення">
            <X className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
      </div>

      {loadError ? <p className="shift-notice shift-notice-error"><TriangleAlert className="h-4 w-4 flex-none" aria-hidden />{loadError}</p> : null}
      {!data && !loadError ? <p className="shift-muted"><Loader2 className="inline h-4 w-4 animate-spin" aria-hidden /> Завантажуємо продаж…</p> : null}
      {data && data.lines.length === 0 ? <p className="shift-empty">Усі товари цього продажу вже повернуто</p> : null}

      {data && data.lines.length > 0 && !finished && !payment ? (
        <>
          <ul className="shift-list">
            {lines.map((line) => (
              <li key={line.code} className="shift-return-line" data-off={line.take === 0}>
                <div className="min-w-0 flex-1">
                  <p className="shift-line-name">{line.name}</p>
                  <p className="shift-muted">{formatUah(line.price)} / шт. · можна повернути {formatCount(line.quantity)}</p>
                </div>
                <div className="shift-stepper" role="group" aria-label={`Скільки повернути: ${line.name}`}>
                  <button type="button" className="shift-icon-button" onClick={() => setPicked({ ...picked, [line.code]: line.take - 1 })} disabled={line.take <= 0} aria-label="Менше">
                    <Minus className="h-4 w-4" aria-hidden />
                  </button>
                  <span className="shift-qty shift-qty-static" aria-live="polite">{line.take}</span>
                  <button type="button" className="shift-icon-button" onClick={() => setPicked({ ...picked, [line.code]: line.take + 1 })} disabled={line.take >= line.quantity} aria-label="Більше">
                    <Plus className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="shift-total">
            <div>
              <p className="shift-muted">Повернути покупцю</p>
              <p className="shift-total-sum">{formatUah(total)}</p>
            </div>
          </div>
          {error ? <p className="shift-notice shift-notice-error"><TriangleAlert className="h-4 w-4 flex-none" aria-hidden />{error}</p> : null}
          <div className="shift-pay-actions">
            {data.card ? (
              <button type="button" className="shift-button shift-button-return shift-button-lg w-full" onClick={() => void refundToCard()} disabled={busy !== "" || total <= 0 || !cardReady}>
                {busy === "card" ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <CreditCard className="h-5 w-5" aria-hidden />}
                Повернути на картку через PAX
              </button>
            ) : null}
            {data.card && !cardReady ? (
              <p className="shift-muted text-center">
                {data.bridgeReady ? terminalLabel(terminal).text : "Для повернення на картку оновіть програму-міст до 1.2"}
              </p>
            ) : null}
            {!data.card ? <p className="shift-muted">Продаж оплачено не через PAX — кошти повертаються готівкою.</p> : null}
            {confirmCash ? (
              <div className="shift-confirm">
                <p className="text-sm text-amber-50">Видайте покупцю {formatUah(total)} готівкою. Повернення одразу проведеться в 1С.</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className="shift-button shift-button-primary flex-1" onClick={() => void refundCash()} disabled={busy !== ""}>
                    {busy === "cash" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
                    Видано готівкою
                  </button>
                  <button type="button" className="shift-button" onClick={() => setConfirmCash(false)}>Ні</button>
                </div>
              </div>
            ) : (
              <button type="button" className="shift-button w-full" onClick={() => setConfirmCash(true)} disabled={busy !== "" || total <= 0}>
                <Banknote className="h-4 w-4" aria-hidden /> Повернути готівкою
              </button>
            )}
          </div>
        </>
      ) : null}

      {payment && !finished ? (
        <>
          <p className="shift-pay-sum">{formatUah(payment.amount)}</p>
          {inFlight ? (
            <p className="shift-pay-text">
              <Loader2 className="h-4 w-4 flex-none animate-spin" aria-hidden />
              {payment.status === "queued" ? "Передаємо повернення на PAX…" : "Повернення на терміналі: покупець прикладає ту саму картку."}
            </p>
          ) : (
            <p className={`shift-pay-text ${failed ? "shift-tone-fail" : "shift-tone-warn"}`}>
              <TriangleAlert className="h-4 w-4 flex-none" aria-hidden />
              {payment.message || "Повернення не пройшло"}
            </p>
          )}
          {error ? <p className="shift-notice shift-notice-error">{error}</p> : null}
          {payment.status === "unknown" ? (
            <button type="button" className="shift-button shift-button-primary w-full" onClick={() => void settle("refund-confirm")} disabled={busy !== ""}>
              {busy === "confirm" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
              На PAX є чек повернення — повернено
            </button>
          ) : null}
          {payment.status === "paid_unposted" ? (
            <button type="button" className="shift-button shift-button-primary w-full" onClick={() => void settle("refund-retry")} disabled={busy !== ""}>
              {busy === "retry" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
              Провести повернення в 1С
            </button>
          ) : null}
          {failed ? (
            <button type="button" className="shift-button w-full" onClick={() => { setPayment(null); keyRef.current = newKey(); }}>
              Спробувати інакше
            </button>
          ) : null}
        </>
      ) : null}

      {finished ? (
        <>
          <p className="shift-pay-sum">{formatUah(payment?.amount ?? total)}</p>
          <p className="shift-pay-text shift-tone-ok">
            <CheckCircle2 className="h-4 w-4 flex-none" aria-hidden />
            {payment
              ? `Кошти повернено на картку${payment.cardMask ? ` *${payment.cardMask}` : ""}. Повернення № ${payment.returnNumber || "—"} проведено в 1С, товар повернувся на склад.`
              : `Видано готівкою. Повернення № ${doneNumber} проведено в 1С, товар повернувся на склад.`}
          </p>
          <button type="button" className="shift-button w-full" onClick={onClose}>Готово</button>
        </>
      ) : null}
    </section>
  );
}
