"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import {
  Ban,
  Camera,
  CameraOff,
  CheckCircle2,
  Flashlight,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  ScanBarcode,
  Search,
  Send,
  Trash2,
  TriangleAlert,
} from "lucide-react";

import { getAdminIdToken } from "app/lib/get-admin-token";
import { cameraSupported, getBarcodeDetector, hasTorch, openRearCamera, setTorch } from "./barcode-scanner";

type Product = { code: string; name: string; article: string; producer: string; price: number; promoPrice: number | null; stock: number };
type InvoiceLine = { code: string; name: string; quantity: number; price: number; sum: number };
type Invoice = {
  id: string;
  number: string;
  date: string;
  posted: boolean;
  cancelled: boolean;
  sum: number;
  lines: InvoiceLine[];
};
type Settings = { customer: string; customerExists: boolean; warehouse: string; shop: string; organization: string; invoices60d: number; source: string; ready: boolean };
type DraftLine = { code: string; name: string; article: string; quantity: number; price: number; promoPrice: number | null; stock: number };
type Draft = { key: string; lines: DraftLine[]; comment: string; promo: boolean };

const DRAFT_STORAGE_KEY = "partson:shift-draft:v1";
const SCAN_REPEAT_MS = 2500;

const money = new Intl.NumberFormat("uk-UA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatUah = (value: number) => `${money.format(value)} ₴`;
const formatTime = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
};
const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
const emptyDraft = (): Draft => ({ key: newKey(), lines: [], comment: "", promo: true });

const readDraft = (): Draft => {
  try {
    const parsed = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) || "null") as Draft | null;
    if (parsed && typeof parsed.key === "string" && Array.isArray(parsed.lines)) return { ...parsed, promo: parsed.promo !== false };
  } catch {
    /* fall through */
  }
  return emptyDraft();
};

class ApiError extends Error {}

const api = async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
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

function useIsAdmin() {
  const [state, setState] = useState<"unknown" | "yes" | "no">("unknown");
  useEffect(() => {
    const read = () => {
      try {
        const uid = localStorage.getItem("user_id");
        setState(uid && localStorage.getItem(`partson:isAdmin:${uid}`) === "1" ? "yes" : "no");
      } catch {
        setState("no");
      }
    };
    const sync = (event: Event) =>
      setState((event as CustomEvent<{ isAdmin?: boolean }>).detail?.isAdmin === true ? "yes" : "no");
    read();
    window.addEventListener("partson:adminStateChange", sync);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("partson:adminStateChange", sync);
      window.removeEventListener("storage", read);
    };
  }, []);
  return state;
}

export default function ShiftPanel() {
  const isAdmin = useIsAdmin();
  if (isAdmin === "unknown") {
    return (
      <main className="shift-page">
        <p className="shift-muted flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Перевіряємо доступ…</p>
      </main>
    );
  }
  if (isAdmin === "no") {
    return (
      <main className="shift-page">
        <h1 className="shift-title">Зміна</h1>
        <p className="shift-muted mt-2">Панель доступна лише адміністраторам. Увійдіть в обліковий запис адміністратора й оновіть сторінку.</p>
        <Link href="/" className="shift-button mt-4 w-fit">На головну</Link>
      </main>
    );
  }
  return <ShiftWorkspace />;
}

function ShiftWorkspace() {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [draftReady, setDraftReady] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Product[] | null>(null);
  const [resultsNote, setResultsNote] = useState("");
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const [preview, setPreview] = useState<{ sum: number; problems: string[]; prices: Map<string, number> } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<Invoice | null>(null);
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [invoicesError, setInvoicesError] = useState("");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busyId, setBusyId] = useState("");

  useEffect(() => {
    setDraft(readDraft());
    setDraftReady(true);
  }, []);
  useEffect(() => {
    if (!draftReady) return;
    try {
      localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
    } catch {
      /* private mode: the draft lives in memory only */
    }
  }, [draft, draftReady]);

  const loadInvoices = useCallback(async () => {
    setInvoicesError("");
    try {
      const data = await api<{ items: Invoice[] }>("/api/admin/shift?view=invoices&days=1");
      setInvoices(data.items);
    } catch (error) {
      setInvoicesError(error instanceof Error ? error.message : "Не вдалося завантажити накладні");
    }
  }, []);
  useEffect(() => {
    void loadInvoices();
    api<{ settings: Settings }>("/api/admin/shift?view=settings")
      .then((data) => setSettings(data.settings))
      .catch(() => setSettings(null));
  }, [loadInvoices]);

  const addProduct = useCallback((product: Product) => {
    setSent(null);
    setDraft((current) => {
      const existing = current.lines.find((line) => line.code === product.code);
      const lines = existing
        ? current.lines.map((line) => (line.code === product.code ? { ...line, quantity: line.quantity + 1 } : line))
        : [
            ...current.lines,
            {
              code: product.code,
              name: product.name,
              article: product.article,
              quantity: 1,
              price: product.price,
              promoPrice: product.promoPrice,
              stock: product.stock,
            },
          ];
      return { ...current, lines };
    });
    setNotice({ tone: product.price > 0 ? "ok" : "warn", text: product.price > 0 ? `Додано: ${product.name}` : `Додано без ціни на сайті: ${product.name}` });
    if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(40);
  }, []);

  const find = useCallback(
    async (value: string, fromScan: boolean) => {
      const trimmed = value.trim();
      if (trimmed.length < 2) return;
      setSearching(true);
      setNotice(null);
      try {
        const data = await api<{ items: Product[]; source: "1c" | "search" }>(
          `/api/admin/shift?view=find&q=${encodeURIComponent(trimmed)}`
        );
        if (fromScan && data.source === "1c" && data.items.length === 1) {
          addProduct(data.items[0]);
          setResults(null);
          setResultsNote("");
        } else {
          setResults(data.items);
          setResultsNote(
            data.items.length === 0
              ? `За «${trimmed}» нічого не знайдено`
              : data.source === "search"
                ? `Точного збігу в 1С немає. Схожі товари за «${trimmed}»:`
                : `Знайдено за «${trimmed}»:`
          );
        }
      } catch (error) {
        setNotice({ tone: "error", text: error instanceof Error ? error.message : "Пошук не вдався" });
      } finally {
        setSearching(false);
      }
    },
    [addProduct]
  );

  const onSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    void find(query, false);
  };

  const onScan = useCallback(
    (value: string) => {
      setQuery(value);
      void find(value, true);
    },
    [find]
  );

  // The server prices the invoice (partson.shop prices) and 1C totals it, so the
  // total shown is the one written to 1C and entered on the terminal.
  const lineSignature = `${draft.promo ? "p" : "r"}|` + draft.lines.map((line) => `${line.code}:${line.quantity}`).join("|");
  useEffect(() => {
    if (!draftReady || draft.lines.length === 0) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setPreviewing(true);
      try {
        const data = await api<{ invoice?: Invoice; problems?: string[] }>("/api/admin/shift", {
          method: "POST",
          body: { op: "preview", promo: draft.promo, lines: draft.lines.map(({ code, quantity }) => ({ code, quantity })) },
        });
        if (cancelled) return;
        const prices = new Map((data.invoice?.lines ?? []).map((line) => [line.code, line.price]));
        setPreview({ sum: data.invoice?.sum ?? 0, problems: data.problems ?? [], prices });
      } catch (error) {
        if (!cancelled) setPreview({ sum: 0, problems: [error instanceof Error ? error.message : "1С не порахувала накладну"], prices: new Map() });
      } finally {
        if (!cancelled) setPreviewing(false);
      }
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineSignature, draftReady]);

  const changeQuantity = (code: string, delta: number) =>
    setDraft((current) => ({
      ...current,
      lines: current.lines
        .map((line) => (line.code === code ? { ...line, quantity: Math.max(0, Math.min(1000, line.quantity + delta)) } : line))
        .filter((line) => line.quantity > 0),
    }));
  const removeLine = (code: string) =>
    setDraft((current) => ({ ...current, lines: current.lines.filter((line) => line.code !== code) }));

  const send = async () => {
    if (draft.lines.length === 0 || sending) return;
    setSending(true);
    setNotice(null);
    try {
      const data = await api<{ ok: boolean; invoice?: Invoice; problems?: string[]; written?: boolean; error?: string }>(
        "/api/admin/shift",
        {
          method: "POST",
          body: {
            op: "write",
            key: draft.key,
            comment: draft.comment,
            promo: draft.promo,
            lines: draft.lines.map(({ code, quantity }) => ({ code, quantity })),
          },
        }
      );
      if (!data.written || !data.invoice) {
        setNotice({ tone: "error", text: (data.problems ?? []).join("; ") || data.error || "Накладну не записано" });
        return;
      }
      setSent(data.invoice);
      setDraft(emptyDraft());
      setResults(null);
      setQuery("");
      void loadInvoices();
    } catch (error) {
      // The same key is resent on retry, so 1C never makes the invoice twice.
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Накладну не записано, спробуйте ще раз" });
    } finally {
      setSending(false);
    }
  };

  const changeInvoice = async (invoice: Invoice, op: "post" | "cancel") => {
    setBusyId(invoice.id);
    setNotice(null);
    try {
      const data = await api<{ invoice: Invoice }>("/api/admin/shift", { method: "POST", body: { op, id: invoice.id } });
      if (sent?.id === invoice.id) setSent(op === "post" ? data.invoice : null);
      if (op === "post") setNotice({ tone: "ok", text: `Накладну № ${invoice.number} проведено, залишки списано` });
      await loadInvoices();
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : op === "post" ? "Не вдалося провести накладну" : "Не вдалося скасувати накладну",
      });
    } finally {
      setBusyId("");
    }
  };

  const unitPrice = (line: DraftLine) => (draft.promo && line.promoPrice ? line.promoPrice : line.price);
  const localSum = draft.lines.reduce((sum, line) => sum + unitPrice(line) * line.quantity, 0);
  const hasPromo = draft.lines.some((line) => line.promoPrice);
  const total = preview && preview.problems.length === 0 ? preview.sum : localSum;
  const canSend = draft.lines.length > 0 && !sending && !previewing && Boolean(preview) && preview!.problems.length === 0;

  return (
    <main className="shift-page">
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="shift-title">Зміна</h1>
          <p className="shift-muted">Скануйте товар, збирайте накладну й оформлюйте її в 1С</p>
        </div>
        <ScanBarcode className="h-7 w-7 flex-none text-sky-300" aria-hidden />
      </header>

      <Scanner onScan={onScan} />

      <form onSubmit={onSubmit} className="flex gap-2" role="search">
        <label htmlFor="shift-query" className="sr-only">Штрихкод, код або артикул</label>
        <input
          id="shift-query"
          className="shift-input min-w-0 flex-1"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Штрихкод, код або артикул"
          autoComplete="off"
          autoCapitalize="characters"
          enterKeyHint="search"
          inputMode="text"
          maxLength={100}
        />
        <button type="submit" className="shift-button" disabled={searching || query.trim().length < 2} aria-label="Знайти">
          {searching ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Search className="h-5 w-5" aria-hidden />}
        </button>
      </form>

      {notice ? (
        <p role="status" className={`shift-notice shift-notice-${notice.tone}`}>
          {notice.tone === "ok" ? <CheckCircle2 className="h-4 w-4 flex-none" aria-hidden /> : <TriangleAlert className="h-4 w-4 flex-none" aria-hidden />}
          <span>{notice.text}</span>
        </p>
      ) : null}

      {results ? (
        <section aria-label="Результати пошуку" className="shift-card">
          <p className="shift-muted">{resultsNote}</p>
          {results.length > 0 ? (
            <ul className="mt-2 divide-y divide-white/8">
              {results.map((product) => (
                <li key={product.code} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold leading-snug text-white">{product.name}</p>
                    <p className="shift-muted mt-0.5">
                      {[product.article, product.producer, `код ${product.code}`].filter(Boolean).join(" · ")}
                    </p>
                    <p className="mt-1 text-sm tabular-nums">
                      <span className={product.price > 0 ? "font-semibold text-white" : "text-amber-200"}>
                        {product.price > 0 ? formatUah(product.price) : "Немає ціни на сайті"}
                      </span>
                      {product.promoPrice ? <span className="ml-2 text-sky-200">акція {formatUah(product.promoPrice)}</span> : null}
                      <span className={product.stock > 0 ? "ml-2 text-emerald-200" : "ml-2 text-slate-400"}>
                        {product.stock > 0 ? `${product.stock} шт. на складі` : "Немає на складі"}
                      </span>
                    </p>
                  </div>
                  <button type="button" className="shift-button" onClick={() => addProduct(product)} aria-label={`Додати ${product.name}`}>
                    <Plus className="h-5 w-5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {sent ? (
        <section className="shift-card shift-sent" aria-live="polite">
          <p className="flex items-center gap-2 text-sm font-semibold text-emerald-100">
            <CheckCircle2 className="h-5 w-5 flex-none" aria-hidden /> Накладна № {sent.number} створена в 1С
          </p>
          <p className="mt-2 text-emerald-50/80 text-xs">Сума до оплати на терміналі</p>
          <p className="shift-pay-sum">{formatUah(sent.sum)}</p>
          {sent.posted ? (
            <p className="mt-2 text-sm text-emerald-50/90">Оплату підтверджено, накладну проведено.</p>
          ) : (
            <>
              <p className="mt-2 text-sm leading-relaxed text-emerald-50/90">
                Введіть цю суму на терміналі PAX ПриватБанку. Коли оплата пройде, натисніть «Оплачено» — накладна проведеться в 1С і спише залишки.
              </p>
              <button
                type="button"
                className="shift-button shift-button-primary mt-3 w-full"
                onClick={() => void changeInvoice(sent, "post")}
                disabled={busyId === sent.id}
              >
                {busyId === sent.id ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <CheckCircle2 className="h-5 w-5" aria-hidden />}
                Оплачено
              </button>
            </>
          )}
        </section>
      ) : null}

      <section aria-labelledby="shift-draft-title" className="shift-card">
        <div className="flex items-baseline justify-between gap-2">
          <h2 id="shift-draft-title" className="text-sm font-semibold text-white">Накладна</h2>
          {draft.lines.length > 0 ? (
            <button type="button" className="shift-link" onClick={() => setDraft(emptyDraft())}>Очистити</button>
          ) : null}
        </div>
        {draft.lines.length === 0 ? (
          <p className="shift-muted py-4 text-center">Відскануйте штрихкод або знайдіть товар за артикулом</p>
        ) : (
          <ul className="mt-2 divide-y divide-white/8">
            {draft.lines.map((line) => {
              const price = preview?.prices.get(line.code) ?? unitPrice(line);
              return (
                <li key={line.code} className="py-2.5">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold leading-snug text-white">{line.name}</p>
                      <p className="shift-muted mt-0.5">{[line.article, `код ${line.code}`].filter(Boolean).join(" · ")}</p>
                    </div>
                    <button type="button" className="shift-icon-button" onClick={() => removeLine(line.code)} aria-label={`Прибрати ${line.name}`}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1" role="group" aria-label={`Кількість ${line.name}`}>
                      <button type="button" className="shift-icon-button" onClick={() => changeQuantity(line.code, -1)} aria-label="Менше">
                        <Minus className="h-4 w-4" aria-hidden />
                      </button>
                      <span className="w-9 text-center text-base font-semibold tabular-nums text-white" aria-live="polite">{line.quantity}</span>
                      <button type="button" className="shift-icon-button" onClick={() => changeQuantity(line.code, 1)} aria-label="Більше">
                        <Plus className="h-4 w-4" aria-hidden />
                      </button>
                    </div>
                    <p className="text-right text-sm tabular-nums">
                      <span className="block font-semibold text-white">{price > 0 ? formatUah(price * line.quantity) : "—"}</span>
                      {line.quantity > 1 && price > 0 ? <span className="shift-muted">{formatUah(price)} / шт.</span> : null}
                      {line.stock < line.quantity ? <span className="block text-xs text-amber-200">На складі {line.stock} шт.</span> : null}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {draft.lines.length > 0 ? (
          <>
            {hasPromo ? (
              <label className="shift-toggle mt-3">
                <input
                  type="checkbox"
                  checked={draft.promo}
                  onChange={(event) => setDraft((current) => ({ ...current, promo: event.target.checked }))}
                />
                <span>Акційні ціни (ціна партнера, де є акція)</span>
              </label>
            ) : null}
            <label htmlFor="shift-comment" className="shift-muted mt-3 block">Коментар до накладної (необов&apos;язково)</label>
            <input
              id="shift-comment"
              className="shift-input mt-1 w-full"
              value={draft.comment}
              maxLength={160}
              onChange={(event) => setDraft((current) => ({ ...current, comment: event.target.value }))}
              placeholder="Наприклад, ім'я покупця"
            />
            {settings ? (
              <p className={settings.ready ? "shift-muted mt-3" : "shift-notice shift-notice-warn mt-3"}>
                {settings.ready
                  ? `Покупець: ${settings.customer}${settings.customerExists ? "" : " (створиться з першою накладною)"} · склад ${settings.warehouse}`
                  : "1С не визначила покупця чи склад для накладної — перевірте останні реалізації в 1С"}
              </p>
            ) : null}
            {preview && preview.problems.length > 0 ? (
              <ul className="shift-notice shift-notice-warn mt-3 block space-y-1">
                {preview.problems.map((problem) => <li key={problem}>{problem}</li>)}
              </ul>
            ) : null}
            <div className="mt-4 flex items-center justify-between gap-3">
              <div>
                <p className="shift-muted">Разом за цінами сайту</p>
                <p className="text-2xl font-bold tabular-nums text-white">
                  {previewing ? <Loader2 className="inline h-5 w-5 animate-spin" aria-label="Рахуємо" /> : formatUah(total)}
                </p>
              </div>
              <button type="button" className="shift-button shift-button-primary" onClick={send} disabled={!canSend}>
                {sending ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Send className="h-5 w-5" aria-hidden />}
                Створити накладну
              </button>
            </div>
          </>
        ) : null}
      </section>

      <section aria-labelledby="shift-invoices-title" className="shift-card">
        <div className="flex items-center justify-between gap-2">
          <h2 id="shift-invoices-title" className="text-sm font-semibold text-white">Накладні за сьогодні</h2>
          <button type="button" className="shift-icon-button" onClick={() => void loadInvoices()} aria-label="Оновити накладні">
            <RefreshCw className="h-4 w-4" aria-hidden />
          </button>
        </div>
        {invoicesError ? <p className="shift-notice shift-notice-error mt-2">{invoicesError}</p> : null}
        {invoices === null && !invoicesError ? (
          <p className="shift-muted py-3 text-center"><Loader2 className="inline h-4 w-4 animate-spin" aria-hidden /> Завантажуємо…</p>
        ) : null}
        {invoices && invoices.length === 0 ? <p className="shift-muted py-3 text-center">Сьогодні накладних із панелі ще немає</p> : null}
        {invoices && invoices.length > 0 ? (
          <ul className="mt-2 divide-y divide-white/8">
            {invoices.map((invoice) => (
              <li key={invoice.id} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold tabular-nums text-white">
                    № {invoice.number} · {formatUah(invoice.sum)}
                  </p>
                  <p className="shift-muted mt-0.5">
                    {formatTime(invoice.date)} · {invoice.lines.length} {invoice.lines.length === 1 ? "позиція" : "позицій"}
                  </p>
                </div>
                <StatusChip invoice={invoice} />
                {!invoice.posted && !invoice.cancelled ? (
                  <>
                    <button
                      type="button"
                      className="shift-icon-button shift-icon-button-ok"
                      onClick={() => void changeInvoice(invoice, "post")}
                      disabled={busyId === invoice.id}
                      aria-label={`Оплачено: провести накладну № ${invoice.number}`}
                      title="Оплачено — провести"
                    >
                      {busyId === invoice.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
                    </button>
                    <button
                      type="button"
                      className="shift-icon-button"
                      onClick={() => void changeInvoice(invoice, "cancel")}
                      disabled={busyId === invoice.id}
                      aria-label={`Скасувати накладну № ${invoice.number}`}
                      title="Скасувати непроведену накладну"
                    >
                      <Ban className="h-4 w-4" aria-hidden />
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </main>
  );
}

function StatusChip({ invoice }: { invoice: Invoice }) {
  if (invoice.cancelled) return <span className="shift-chip shift-chip-muted">Скасовано</span>;
  if (invoice.posted) return <span className="shift-chip shift-chip-ok">Проведено</span>;
  return <span className="shift-chip shift-chip-wait">Чекає оплати</span>;
}

function Scanner({ onScan }: { onScan: (value: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastRef = useRef<{ value: string; at: number }>({ value: "", at: 0 });
  const onScanRef = useRef(onScan);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [torch, setTorchState] = useState<boolean | null>(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setActive(false);
    setTorchState(null);
  }, []);

  const start = useCallback(async () => {
    setError("");
    if (!cameraSupported()) {
      setError("Камера недоступна в цьому браузері. Введіть код вручну.");
      return;
    }
    setStarting(true);
    try {
      const [stream] = await Promise.all([openRearCamera(), getBarcodeDetector()]);
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => undefined);
      }
      setTorchState(hasTorch(stream) ? false : null);
      setActive(true);
    } catch (cause) {
      stop();
      const name = cause instanceof DOMException ? cause.name : "";
      setError(
        name === "NotAllowedError"
          ? "Доступ до камери заборонено. Дозвольте камеру для partson.shop у налаштуваннях браузера."
          : name === "NotFoundError"
            ? "Камеру не знайдено. Введіть код вручну."
            : "Не вдалося запустити сканер. Введіть код вручну."
      );
    } finally {
      setStarting(false);
    }
  }, [stop]);

  // Detection loop: ~6 frames a second is plenty for a held-still label and
  // keeps the phone cool. Stops with the camera and while the tab is hidden.
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      if (stopped) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2 && !document.hidden) {
        try {
          const detector = await getBarcodeDetector();
          const codes = await detector.detect(video);
          const value = codes.find((code) => code.rawValue.trim())?.rawValue.trim();
          const now = Date.now();
          if (value && (value !== lastRef.current.value || now - lastRef.current.at > SCAN_REPEAT_MS)) {
            lastRef.current = { value, at: now };
            onScanRef.current(value);
          }
        } catch {
          /* a frame that failed to decode */
        }
      }
      timer = window.setTimeout(tick, 160);
    };
    void tick();
    const onHidden = () => {
      if (document.hidden) stop();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [active, stop]);

  useEffect(() => stop, [stop]);

  const toggleTorch = async () => {
    if (!streamRef.current || torch === null) return;
    const next = !torch;
    if (await setTorch(streamRef.current, next).catch(() => false)) setTorchState(next);
  };

  return (
    <section aria-label="Сканер штрихкодів" className="shift-scanner">
      <video
        ref={videoRef}
        className="shift-video"
        hidden={!active}
        muted
        playsInline
        aria-label="Зображення з камери"
      />
      {active ? <span className="shift-reticle" aria-hidden /> : null}
      {!active ? (
        <div className="flex flex-col items-center gap-3 px-4 py-7 text-center">
          <button type="button" className="shift-button shift-button-primary" onClick={() => void start()} disabled={starting}>
            {starting ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Camera className="h-5 w-5" aria-hidden />}
            Сканувати камерою
          </button>
          {error ? <p className="text-sm text-amber-200">{error}</p> : <p className="shift-muted">Штрихкод або QR-код з етикетки</p>}
        </div>
      ) : (
        <div className="shift-scanner-bar">
          {torch !== null ? (
            <button type="button" className="shift-icon-button" onClick={() => void toggleTorch()} aria-pressed={torch} aria-label="Ліхтарик">
              <Flashlight className="h-4 w-4" aria-hidden />
            </button>
          ) : null}
          <button type="button" className="shift-icon-button" onClick={stop} aria-label="Вимкнути камеру">
            <CameraOff className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}
    </section>
  );
}
