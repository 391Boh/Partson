// Client module: imported by ShiftPanel.tsx ("use client").
import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import { CheckCircle2, ExternalLink, FileCheck2, Loader2, Printer, ReceiptText, RotateCcw, Settings2, TriangleAlert } from "lucide-react";

import { api, errorText, formatUah, type FiscalRecord, type PrroSettingsView, type PrroShift } from "./shift-client";

// The ПРРО side of the panel (Checkbox, app/lib/shift-prro.ts): the cash
// register pill, its settings and shift (Z-report), and the fiscal receipt
// chip shown on each sale and return in the log.

export type PrroStatus = { settings: PrroSettingsView; shift: PrroShift | null; shiftError: string };

export function usePrroStatus() {
  const [status, setStatus] = useState<PrroStatus | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await api<PrroStatus>("/api/admin/shift?view=prro"));
    } catch {
      setStatus(null);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  return { status, refresh };
}

export function prroLabel(status: PrroStatus | null) {
  if (!status) return { tone: "muted" as const, text: "Каса: перевіряємо" };
  if (!status.settings.ready) return { tone: "muted" as const, text: status.settings.enabled ? "Каса не налаштована" : "ПРРО вимкнено" };
  if (status.shiftError) return { tone: "warn" as const, text: "Checkbox недоступний" };
  if (status.shift?.status === "OPENED") return { tone: "ok" as const, text: `Зміна ПРРО${status.shift.serial ? ` № ${status.shift.serial}` : ""} відкрита` };
  return { tone: "idle" as const, text: "Зміна ПРРО закрита" };
}

export function PrroPill({ status, onClick, expanded }: { status: PrroStatus | null; onClick: () => void; expanded: boolean }) {
  const label = prroLabel(status);
  return (
    <button type="button" className={`shift-pill shift-pill-${label.tone}`} onClick={onClick} aria-expanded={expanded} aria-controls="shift-prro">
      <ReceiptText className="h-3.5 w-3.5" aria-hidden />
      <span>{label.text}</span>
    </button>
  );
}

const shiftTime = (iso: string | null) => {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};

export function PrroPanel({ status, onChanged }: { status: PrroStatus | null; onChanged: () => void }) {
  const settings = status?.settings;
  const [editing, setEditing] = useState(!settings?.ready);
  const [form, setForm] = useState({ licenseKey: "", pinCode: "", login: settings?.login ?? "", password: "", printOnPax: settings?.printOnPax !== false, usePin: settings ? settings.hasPin || !settings.hasPassword : true });
  const [busy, setBusy] = useState<"" | "save" | "open" | "close" | "off">("");
  const [confirmClose, setConfirmClose] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    if (settings && !settings.ready) setEditing(true);
  }, [settings]);

  const run = async (kind: typeof busy, action: () => Promise<string>) => {
    setBusy(kind);
    setError("");
    setDone("");
    try {
      setDone(await action());
      onChanged();
    } catch (cause) {
      setError(errorText(cause, "Checkbox не відповів"));
    } finally {
      setBusy("");
    }
  };

  const save = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    void run("save", async () => {
      await api("/api/admin/shift", {
        method: "POST",
        body: {
          op: "prro-settings",
          settings: {
            enabled: true,
            printOnPax: form.printOnPax,
            licenseKey: form.licenseKey.trim(),
            ...(form.usePin
              ? { pinCode: form.pinCode.trim(), login: "", password: "-" }
              : { login: form.login.trim(), password: form.password, pinCode: "-" }),
          },
        },
      });
      setForm((current) => ({ ...current, licenseKey: "", pinCode: "", password: "" }));
      setEditing(false);
      return "Налаштування збережено. Чеки реєструватимуться після кожної оплати";
    });
  };

  const needsLicense = !settings?.licenseKey;
  const needsCashier = form.usePin ? !settings?.hasPin : !(settings?.login && settings.hasPassword);
  const canSave = (!needsLicense || form.licenseKey.trim().length >= 8) &&
    (form.usePin ? !needsCashier || form.pinCode.trim().length >= 4 : form.login.trim().length > 0 && (!needsCashier || form.password.length > 0));
  const opened = status?.shift?.status === "OPENED";

  return (
    <section id="shift-prro" className="shift-card shift-panel shift-reveal" aria-labelledby="shift-prro-title" data-kind="prro">
      <div className="shift-panel-head">
        <h2 id="shift-prro-title" className="shift-section-title">Каса ПРРО · Checkbox</h2>
        {settings?.ready && !editing ? (
          <button type="button" className="shift-link" onClick={() => setEditing(true)}>
            <Settings2 className="h-4 w-4" aria-hidden /> Налаштування
          </button>
        ) : null}
      </div>

      {settings?.ready && !editing ? (
        <>
          <dl className="shift-facts">
            <div><dt>Зміна</dt><dd className={opened ? "shift-tone-ok" : ""}>{prroLabel(status).text}</dd></div>
            {opened && status?.shift?.openedAt ? <div><dt>Відкрита</dt><dd>{shiftTime(status.shift.openedAt)}</dd></div> : null}
            <div><dt>Ключ каси</dt><dd>{settings.licenseKey}</dd></div>
            <div><dt>Касир</dt><dd>{settings.hasPin ? "PIN-код" : settings.login}</dd></div>
            <div><dt>Друк чека</dt><dd>{settings.printOnPax ? "на PAX після сліпу" : "лише електронний"}</dd></div>
          </dl>
          {status?.shiftError ? <p className="shift-notice shift-notice-warn"><TriangleAlert className="h-4 w-4 flex-none" aria-hidden />{status.shiftError}</p> : null}
          <p className="shift-muted">Зміна відкривається сама з першим чеком. Наприкінці дня закрийте її Z-звітом.</p>
          {confirmClose ? (
            <div className="shift-confirm">
              <p className="text-sm text-amber-50">Закрити зміну й надіслати Z-звіт у податкову? Наступний чек відкриє нову зміну.</p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  className="shift-button shift-button-primary flex-1"
                  disabled={busy !== ""}
                  onClick={() => void run("close", async () => {
                    await api("/api/admin/shift", { method: "POST", body: { op: "prro-close" } });
                    setConfirmClose(false);
                    return "Зміну закрито, Z-звіт надіслано";
                  })}
                >
                  {busy === "close" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileCheck2 className="h-4 w-4" aria-hidden />}
                  Так, Z-звіт
                </button>
                <button type="button" className="shift-button" onClick={() => setConfirmClose(false)}>Ні</button>
              </div>
            </div>
          ) : opened ? (
            <button type="button" className="shift-button w-full" onClick={() => setConfirmClose(true)} disabled={busy !== ""}>
              <FileCheck2 className="h-4 w-4" aria-hidden /> Закрити зміну (Z-звіт)
            </button>
          ) : (
            <button
              type="button"
              className="shift-button w-full"
              disabled={busy !== ""}
              onClick={() => void run("open", async () => {
                await api("/api/admin/shift", { method: "POST", body: { op: "prro-open" } });
                return "Зміну відкрито";
              })}
            >
              {busy === "open" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
              Відкрити зміну зараз
            </button>
          )}
        </>
      ) : (
        <form className="grid gap-3" onSubmit={save}>
          <p className="shift-muted">
            Фіскальний чек із товарами й цінами реєструється в податковій після кожної оплати. Потрібна каса в кабінеті Checkbox
            і ключ КЕП касира, завантажений туди ж.
          </p>
          <label className="shift-field">
            <span>Ключ ліцензії каси</span>
            <input
              className="shift-input"
              value={form.licenseKey}
              onChange={(event) => setForm({ ...form, licenseKey: event.target.value })}
              placeholder={settings?.licenseKey ? `Збережено ${settings.licenseKey} — залиште порожнім` : "Кабінет Checkbox → Каси → ключ ліцензії"}
              autoComplete="off"
              spellCheck={false}
              data-no-scan
            />
          </label>
          <div className="shift-segment" role="group" aria-label="Вхід касира">
            <button type="button" aria-pressed={form.usePin} onClick={() => setForm({ ...form, usePin: true })}>PIN-код касира</button>
            <button type="button" aria-pressed={!form.usePin} onClick={() => setForm({ ...form, usePin: false })}>Логін і пароль</button>
          </div>
          {form.usePin ? (
            <label className="shift-field">
              <span>PIN-код касира</span>
              <input
                className="shift-input"
                type="password"
                inputMode="numeric"
                value={form.pinCode}
                onChange={(event) => setForm({ ...form, pinCode: event.target.value })}
                placeholder={settings?.hasPin ? "Збережено — залиште порожнім" : "PIN касира з кабінету Checkbox"}
                autoComplete="off"
                data-no-scan
              />
            </label>
          ) : (
            <>
              <label className="shift-field">
                <span>Логін касира</span>
                <input className="shift-input" value={form.login} onChange={(event) => setForm({ ...form, login: event.target.value })} autoComplete="off" data-no-scan />
              </label>
              <label className="shift-field">
                <span>Пароль касира</span>
                <input
                  className="shift-input"
                  type="password"
                  value={form.password}
                  onChange={(event) => setForm({ ...form, password: event.target.value })}
                  placeholder={settings?.hasPassword ? "Збережено — залиште порожнім" : ""}
                  autoComplete="new-password"
                  data-no-scan
                />
              </label>
            </>
          )}
          <label className="shift-toggle">
            <input type="checkbox" checked={form.printOnPax} onChange={(event) => setForm({ ...form, printOnPax: event.target.checked })} />
            <span>Друкувати фіскальний чек на PAX після банківського сліпу</span>
          </label>
          <div className="flex gap-2">
            <button type="submit" className="shift-button shift-button-primary flex-1" disabled={busy !== "" || !canSave}>
              {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
              {settings?.ready ? "Зберегти" : "Увімкнути ПРРО"}
            </button>
            {settings?.ready ? <button type="button" className="shift-button" onClick={() => setEditing(false)}>Скасувати</button> : null}
          </div>
          {settings?.ready ? (
            <button
              type="button"
              className="shift-link justify-self-start"
              disabled={busy !== ""}
              onClick={() => void run("off", async () => {
                await api("/api/admin/shift", { method: "POST", body: { op: "prro-settings", settings: { enabled: false } } });
                setEditing(false);
                return "ПРРО вимкнено: чеки більше не реєструються";
              })}
            >
              Вимкнути ПРРО
            </button>
          ) : null}
        </form>
      )}
      {error ? <p className="shift-notice shift-notice-error"><TriangleAlert className="h-4 w-4 flex-none" aria-hidden />{error}</p> : null}
      {done ? <p className="shift-notice shift-notice-ok" role="status"><CheckCircle2 className="h-4 w-4 flex-none" aria-hidden />{done}</p> : null}
    </section>
  );
}

/** A sale's or return's fiscal receipt in the log: state, link, retry, reprint. */
export function FiscalChip({ record, canPrint, onChanged }: { record: FiscalRecord; canPrint: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState<"" | "retry" | "print">("");
  const [error, setError] = useState("");
  const act = async (kind: "retry" | "print") => {
    setBusy(kind);
    setError("");
    try {
      await api("/api/admin/shift", { method: "POST", body: { op: kind === "retry" ? "fiscal-retry" : "fiscal-print", key: record.key } });
      onChanged();
    } catch (cause) {
      setError(errorText(cause, kind === "retry" ? "Чек не зареєстровано" : "Не вдалося надрукувати"));
    } finally {
      setBusy("");
    }
  };
  const tone = record.status === "done" ? "ok" : record.status === "pending" ? "wait" : "fail";
  return (
    <div className="shift-fiscal" data-tone={tone}>
      <ReceiptText className="h-3.5 w-3.5 flex-none" aria-hidden />
      <span className="min-w-0 flex-1" title={`${formatUah(record.total)} · ${record.payment === "cash" ? "готівка" : "картка"}`}>
        {record.status === "done"
          ? `${record.kind === "return" ? "Чек повернення" : "Чек"}${record.fiscalCode ? ` ФН ${record.fiscalCode}` : ""}${record.printed === "done" ? " · надруковано" : record.printed === "queued" ? " · друкується" : record.printed === "error" ? " · не надруковано" : ""}`
          : record.status === "pending"
            ? "Чек підписується в Checkbox…"
            : `Чек не зареєстровано: ${record.error || "помилка Checkbox"}`}
      </span>
      {record.status === "done" && record.taxUrl ? (
        <a className="shift-fiscal-action" href={record.taxUrl} target="_blank" rel="noreferrer" aria-label="Відкрити чек на сайті податкової">
          <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </a>
      ) : null}
      {record.status === "done" && canPrint ? (
        <button type="button" className="shift-fiscal-action" onClick={() => void act("print")} disabled={busy !== ""} aria-label="Надрукувати чек на PAX">
          {busy === "print" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Printer className="h-3.5 w-3.5" aria-hidden />}
        </button>
      ) : null}
      {record.status !== "done" ? (
        <button type="button" className="shift-fiscal-action" onClick={() => void act("retry")} disabled={busy !== ""} aria-label="Повторити реєстрацію чека">
          {busy === "retry" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <RotateCcw className="h-3.5 w-3.5" aria-hidden />}
        </button>
      ) : null}
      {error ? <span className="sr-only" role="alert">{error}</span> : null}
      {error ? <span className="shift-fiscal-error">{error}</span> : null}
    </div>
  );
}
