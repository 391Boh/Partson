"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode, type SyntheticEvent } from "react";
import {
  Ban,
  Barcode,
  CheckCircle2,
  CreditCard,
  Link2,
  Loader2,
  Minus,
  PackageMinus,
  PackagePlus,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShoppingCart,
  Trash2,
  TriangleAlert,
  Undo2,
  UserRound,
} from "lucide-react";

import { PaymentCard, TerminalPanel, TerminalPill, terminalReady, useTerminalStatus } from "./ShiftPayment";
import { FiscalChip, PrroPanel, PrroPill, usePrroStatus } from "./ShiftPrro";
import { ReturnCard } from "./ShiftReturn";
import { ShiftScanner, useHardwareScanner } from "./ShiftScanner";
import {
  api,
  emptyDraft,
  errorText,
  formatCount,
  formatTime,
  formatUah,
  readDraft,
  saveDraft,
  vibrate,
  type Draft,
  type DraftKind,
  type DraftLine,
  type FiscalRecord,
  type Mode,
  type Operation,
  type OperationKind,
  type Product,
  type Settings,
} from "./shift-client";

const MODES: { id: Mode; label: string; icon: ReactNode }[] = [
  { id: "sale", label: "Продаж", icon: <ShoppingCart className="h-4 w-4" aria-hidden /> },
  { id: "in", label: "Прихід", icon: <PackagePlus className="h-4 w-4" aria-hidden /> },
  { id: "out", label: "Списання", icon: <PackageMinus className="h-4 w-4" aria-hidden /> },
  { id: "barcode", label: "Штрихкод", icon: <Barcode className="h-4 w-4" aria-hidden /> },
];

const WRITE_OFF_REASONS = ["Брак", "Пошкодження", "Втрата", "Повернення постачальнику", "Інвентаризація"];
const KIND_LABEL: Record<OperationKind, string> = { sale: "Продаж", in: "Прихід", out: "Списання", return: "Повернення" };
const KIND_ICON: Record<OperationKind, ReactNode> = {
  sale: <ShoppingCart className="h-4 w-4" aria-hidden />,
  in: <PackagePlus className="h-4 w-4" aria-hidden />,
  out: <PackageMinus className="h-4 w-4" aria-hidden />,
  return: <Undo2 className="h-4 w-4" aria-hidden />,
};

type Notice = { tone: "ok" | "warn" | "error"; text: string; action?: { label: string; run: () => void } } | null;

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

const isDraftMode = (mode: Mode): mode is DraftKind => mode !== "barcode";

function ShiftWorkspace() {
  const [mode, setMode] = useState<Mode>("sale");
  const [drafts, setDrafts] = useState<Record<DraftKind, Draft>>({ sale: emptyDraft(), in: emptyDraft(), out: emptyDraft() });
  const [draftsReady, setDraftsReady] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Product[] | null>(null);
  const [resultsNote, setResultsNote] = useState("");
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [adminName, setAdminName] = useState("");
  const [operations, setOperations] = useState<Operation[] | null>(null);
  const [operationsError, setOperationsError] = useState("");
  const [journalFilter, setJournalFilter] = useState<OperationKind | "all">("all");
  const [sent, setSent] = useState<Operation | null>(null);
  const [showTerminal, setShowTerminal] = useState(false);
  const [showPrro, setShowPrro] = useState(false);
  const [returning, setReturning] = useState<Operation | null>(null);
  const [fiscal, setFiscal] = useState<FiscalRecord[]>([]);
  const [busyId, setBusyId] = useState("");
  const [barcode, setBarcode] = useState("");
  const [barcodeOwners, setBarcodeOwners] = useState<Product[] | null>(null);
  const terminal = useTerminalStatus();
  const prro = usePrroStatus();

  useEffect(() => {
    setDrafts({ sale: readDraft("sale"), in: readDraft("in"), out: readDraft("out") });
    setDraftsReady(true);
  }, []);
  useEffect(() => {
    if (!draftsReady) return;
    (Object.keys(drafts) as DraftKind[]).forEach((kind) => saveDraft(kind, drafts[kind]));
  }, [drafts, draftsReady]);

  const loadOperations = useCallback(async () => {
    setOperationsError("");
    try {
      const data = await api<{ items: Operation[]; fiscal?: FiscalRecord[] }>("/api/admin/shift?view=operations&days=1");
      setOperations(data.items);
      setFiscal(data.fiscal ?? []);
    } catch (error) {
      setOperationsError(errorText(error, "Не вдалося завантажити операції"));
    }
  }, []);
  useEffect(() => {
    void loadOperations();
    api<{ settings: Settings; admin?: string }>("/api/admin/shift?view=settings")
      .then((data) => {
        setSettings(data.settings);
        setAdminName(data.admin ?? "");
      })
      .catch(() => setSettings(null));
  }, [loadOperations]);

  const kind: DraftKind = isDraftMode(mode) ? mode : "sale";
  const draft = drafts[kind];
  const setDraft = useCallback(
    (target: DraftKind, update: (current: Draft) => Draft) =>
      setDrafts((current) => ({ ...current, [target]: update(current[target]) })),
    []
  );

  const switchMode = (next: Mode) => {
    setMode(next);
    setResults(null);
    setResultsNote("");
    setNotice(null);
  };

  const addProduct = useCallback(
    (product: Product, target: DraftKind) => {
      if (target === "sale") setSent(null);
      setDraft(target, (current) => {
        const existing = current.lines.find((line) => line.code === product.code);
        const lines: DraftLine[] = existing
          ? current.lines.map((line) => (line.code === product.code ? { ...line, quantity: line.quantity + 1 } : line))
          : [
              ...current.lines,
              { code: product.code, name: product.name, article: product.article, quantity: 1, price: product.price, promoPrice: product.promoPrice, stock: product.stock },
            ];
        return { ...current, lines };
      });
      const warn = target === "sale" ? product.price <= 0 : target === "out" ? product.stock <= 0 : false;
      setNotice({
        tone: warn ? "warn" : "ok",
        text: warn
          ? target === "sale" ? `Додано без ціни на сайті: ${product.name}` : `Додано, але на складі 0: ${product.name}`
          : `Додано: ${product.name}`,
      });
      vibrate();
    },
    [setDraft]
  );

  const startBarcodeLink = useCallback((value: string) => {
    setMode("barcode");
    setBarcode(value);
    setBarcodeOwners([]);
    setQuery("");
    setResults(null);
    setResultsNote("");
    setNotice({ tone: "ok", text: "Тепер знайдіть товар за артикулом або кодом і натисніть «Прив'язати»" });
  }, []);

  const find = useCallback(
    async (value: string, fromScan: boolean) => {
      const trimmed = value.trim();
      if (trimmed.length < 2) return;
      setSearching(true);
      setNotice(null);
      try {
        const data = await api<{ items: Product[]; source: "1c" | "search" }>(`/api/admin/shift?view=find&q=${encodeURIComponent(trimmed)}`);
        if (fromScan && isDraftMode(mode) && data.source === "1c" && data.items.length === 1) {
          addProduct(data.items[0], mode);
          setResults(null);
          setResultsNote("");
          setQuery("");
          return;
        }
        setResults(data.items);
        setResultsNote(
          data.items.length === 0
            ? `За «${trimmed}» нічого не знайдено`
            : data.source === "search"
              ? `Точного збігу в 1С немає. Схожі товари за «${trimmed}»:`
              : `Знайдено за «${trimmed}»:`
        );
        if (fromScan && data.source !== "1c" && isDraftMode(mode)) {
          setNotice({
            tone: "warn",
            text: `Штрихкод ${trimmed} не прив'язаний до товару`,
            action: { label: "Прив'язати", run: () => startBarcodeLink(trimmed) },
          });
        }
      } catch (error) {
        setNotice({ tone: "error", text: errorText(error, "Пошук не вдався") });
      } finally {
        setSearching(false);
      }
    },
    [addProduct, mode, startBarcodeLink]
  );

  const lookupBarcode = useCallback(async (value: string) => {
    setBarcode(value);
    setBarcodeOwners(null);
    try {
      const data = await api<{ items: Product[]; source: "1c" | "search" }>(`/api/admin/shift?view=find&q=${encodeURIComponent(value)}`);
      setBarcodeOwners(data.source === "1c" ? data.items : []);
    } catch {
      setBarcodeOwners([]);
    }
  }, []);

  const onScan = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      if (!trimmed) return;
      vibrate(30);
      if (mode === "barcode" && !barcode) {
        void lookupBarcode(trimmed);
        return;
      }
      setQuery(trimmed);
      void find(trimmed, true);
    },
    [barcode, find, lookupBarcode, mode]
  );
  useHardwareScanner(onScan);

  const onSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    void find(query, false);
  };

  // Sale preview: the server prices the invoice (partson.shop prices) and 1C
  // totals it, so the total shown is the one written to 1C and sent to the PAX.
  const saleDraft = drafts.sale;
  const [preview, setPreview] = useState<{ sum: number; problems: string[]; prices: Map<string, number> } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const saleSignature = `${saleDraft.promo ? "p" : "r"}|` + saleDraft.lines.map((line) => `${line.code}:${line.quantity}`).join("|");
  useEffect(() => {
    if (!draftsReady || saleDraft.lines.length === 0) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setPreviewing(true);
      try {
        const data = await api<{ invoice?: Operation; problems?: string[] }>("/api/admin/shift", {
          method: "POST",
          body: { op: "preview", promo: saleDraft.promo, lines: saleDraft.lines.map(({ code, quantity }) => ({ code, quantity })) },
        });
        if (cancelled) return;
        const prices = new Map((data.invoice?.lines ?? []).map((line) => [line.code, line.price]));
        setPreview({ sum: data.invoice?.sum ?? 0, problems: data.problems ?? [], prices });
      } catch (error) {
        if (!cancelled) setPreview({ sum: 0, problems: [errorText(error, "1С не порахувала накладну")], prices: new Map() });
      } finally {
        if (!cancelled) setPreviewing(false);
      }
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saleSignature, draftsReady]);

  const setQuantity = (code: string, quantity: number) =>
    setDraft(kind, (current) => ({
      ...current,
      lines: current.lines.map((line) => (line.code === code ? { ...line, quantity: Math.max(1, Math.min(kind === "sale" ? 1000 : 10000, quantity)) } : line)),
    }));
  const removeLine = (code: string) => setDraft(kind, (current) => ({ ...current, lines: current.lines.filter((line) => line.code !== code) }));

  const [submitting, setSubmitting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setConfirming(false), [mode, draft.lines.length]);

  const submitSale = async () => {
    if (saleDraft.lines.length === 0 || submitting) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const data = await api<{ ok: boolean; invoice?: Operation; problems?: string[]; written?: boolean; error?: string }>("/api/admin/shift", {
        method: "POST",
        body: {
          op: "write",
          key: saleDraft.key,
          comment: saleDraft.comment,
          promo: saleDraft.promo,
          lines: saleDraft.lines.map(({ code, quantity }) => ({ code, quantity })),
        },
      });
      if (!data.written || !data.invoice) {
        setNotice({ tone: "error", text: (data.problems ?? []).join("; ") || data.error || "Накладну не записано" });
        return;
      }
      setSent(data.invoice);
      setReturning(null);
      setDraft("sale", () => emptyDraft());
      setResults(null);
      setQuery("");
      void loadOperations();
    } catch (error) {
      // The same key is resent on retry, so 1C never makes the invoice twice.
      setNotice({ tone: "error", text: errorText(error, "Накладну не записано, спробуйте ще раз") });
    } finally {
      setSubmitting(false);
    }
  };

  const submitMove = async (target: "in" | "out") => {
    const current = drafts[target];
    if (current.lines.length === 0 || submitting) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const data = await api<{ invoice: Operation; repeated: boolean }>("/api/admin/shift", {
        method: "POST",
        body: {
          op: "move",
          kind: target,
          key: current.key,
          reason: current.reason,
          comment: current.comment,
          lines: current.lines.map(({ code, quantity }) => ({ code, quantity })),
        },
      });
      const count = current.lines.reduce((sum, line) => sum + line.quantity, 0);
      setNotice({
        tone: "ok",
        text: `${target === "in" ? "Оприходовано" : "Списано"} ${formatCount(count)} · документ № ${data.invoice.number} проведено в 1С`,
      });
      vibrate([60, 40, 60]);
      setDraft(target, () => emptyDraft());
      setResults(null);
      setQuery("");
      setConfirming(false);
      void loadOperations();
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error, "Документ не проведено, спробуйте ще раз") });
    } finally {
      setSubmitting(false);
    }
  };

  const attachBarcode = async (product: Product) => {
    if (!barcode) return;
    setBusyId(product.code);
    setNotice(null);
    try {
      const data = await api<{ existed: boolean }>("/api/admin/shift", { method: "POST", body: { op: "barcode", code: product.code, barcode } });
      setNotice({
        tone: "ok",
        text: data.existed ? `Штрихкод ${barcode} уже належить цьому товару` : `Штрихкод ${barcode} прив'язано: ${product.name}`,
      });
      vibrate([60, 40, 60]);
      setBarcode("");
      setBarcodeOwners(null);
      setResults(null);
      setQuery("");
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error, "Не вдалося прив'язати штрихкод") });
    } finally {
      setBusyId("");
    }
  };

  const cancelInvoice = async (invoice: Operation) => {
    setBusyId(invoice.id);
    setNotice(null);
    try {
      await api("/api/admin/shift", { method: "POST", body: { op: "cancel", id: invoice.id } });
      if (sent?.id === invoice.id) setSent(null);
      await loadOperations();
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error, "Не вдалося скасувати накладну") });
    } finally {
      setBusyId("");
    }
  };

  const unitPrice = (line: DraftLine) => (saleDraft.promo && line.promoPrice ? line.promoPrice : line.price);
  const localSum = saleDraft.lines.reduce((sum, line) => sum + unitPrice(line) * line.quantity, 0);
  const saleTotal = preview && preview.problems.length === 0 ? preview.sum : localSum;
  const canSell = saleDraft.lines.length > 0 && !submitting && !previewing && Boolean(preview) && preview!.problems.length === 0;
  const pieces = draft.lines.reduce((sum, line) => sum + line.quantity, 0);
  const overStock = kind === "out" ? draft.lines.filter((line) => line.quantity > line.stock) : [];
  const journal = useMemo(
    () => (operations ?? []).filter((operation) => journalFilter === "all" || operation.kind === journalFilter),
    [operations, journalFilter]
  );

  const dayTotals = useMemo(() => {
    const live = (operations ?? []).filter((operation) => operation.posted && !operation.cancelled);
    const sales = live.filter((operation) => operation.kind === "sale");
    const returns = live.filter((operation) => operation.kind === "return");
    return {
      sales: sales.length,
      salesSum: sales.reduce((sum, operation) => sum + operation.sum, 0),
      returns: returns.length,
      returnsSum: returns.reduce((sum, operation) => sum + operation.sum, 0),
    };
  }, [operations]);
  const fiscalFor = (operation: Operation) =>
    operation.kind === "sale"
      ? fiscal.find((record) => record.key === operation.id)
      : operation.kind === "return"
        ? fiscal.find((record) => record.kind === "return" && record.invoiceNumber === operation.number)
        : undefined;
  const [major = 0, minor = 0] = String(terminal.status?.terminal?.version ?? "").split(".").map((part) => Number(part) || 0);
  const canPrint = terminalReady(terminal.status) && (major > 1 || (major === 1 && minor >= 2)) && prro.status?.settings.printOnPax !== false;

  // A receipt is signed and printed a few seconds after the payment: follow it.
  const fiscalBusy = fiscal.some((record) => record.status === "pending" || record.printed === "queued");
  useEffect(() => {
    if (!fiscalBusy) return;
    const timer = window.setTimeout(() => void loadOperations(), 4000);
    return () => window.clearTimeout(timer);
  }, [fiscalBusy, fiscal, loadOperations]);

  const hint =
    mode === "barcode"
      ? barcode ? "Тепер знайдіть товар, до якого прив'язати код" : "Відскануйте новий штрихкод з упаковки"
      : "Камера телефону, ручний сканер або код вручну";

  return (
    <main className="shift-page">
      <header className="shift-header">
        <div className="min-w-0">
          <h1 className="shift-title">Зміна</h1>
          <p className="shift-who">
            <UserRound className="h-3.5 w-3.5 flex-none" aria-hidden />
            <span className="truncate">{adminName || "Адміністратор"}{settings?.warehouse ? ` · склад ${settings.warehouse}` : ""}</span>
          </p>
        </div>
        <div className="shift-status" role="group" aria-label="Обладнання">
          <TerminalPill status={terminal.status} expanded={showTerminal} onClick={() => { setShowTerminal((open) => !open); setShowPrro(false); }} />
          <PrroPill status={prro.status} expanded={showPrro} onClick={() => { setShowPrro((open) => !open); setShowTerminal(false); }} />
        </div>
      </header>

      <nav className="shift-tabs" aria-label="Режим">
        {MODES.map((item) => {
          const count = isDraftMode(item.id) ? drafts[item.id].lines.length : 0;
          return (
            <button
              key={item.id}
              type="button"
              className="shift-tab"
              aria-pressed={mode === item.id}
              data-kind={item.id}
              onClick={() => switchMode(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
              {count > 0 ? <span className="shift-tab-count">{count}</span> : null}
            </button>
          );
        })}
      </nav>

      <div className="shift-layout">
        <div className="shift-column">
          <ShiftScanner onScan={onScan} hint={hint} />

          {mode === "barcode" ? (
            <section className="shift-card" aria-labelledby="shift-barcode-title" data-kind="barcode">
              <h2 id="shift-barcode-title" className="shift-section-title">Прив&apos;язка штрихкоду</h2>
              {barcode ? (
                <>
                  <p className="shift-barcode-value">{barcode}</p>
                  {barcodeOwners === null ? (
                    <p className="shift-muted"><Loader2 className="inline h-3.5 w-3.5 animate-spin" aria-hidden /> Перевіряємо в 1С…</p>
                  ) : barcodeOwners.length > 0 ? (
                    <p className="shift-notice shift-notice-warn mt-1">
                      <TriangleAlert className="h-4 w-4 flex-none" aria-hidden />
                      <span>У 1С за цим кодом уже є: {barcodeOwners.map((owner) => owner.name).join("; ")}</span>
                    </p>
                  ) : (
                    <p className="shift-muted">Код вільний. Знайдіть товар нижче й натисніть «Прив&apos;язати».</p>
                  )}
                  <button type="button" className="shift-link" onClick={() => { setBarcode(""); setBarcodeOwners(null); }}>
                    Сканувати інший код
                  </button>
                </>
              ) : (
                <p className="shift-muted mt-1">Відскануйте штрихкод з упаковки. Потім знайдіть товар за артикулом — і код запам&apos;ятається в 1С.</p>
              )}
            </section>
          ) : null}

          <form onSubmit={onSubmit} className="flex gap-2" role="search">
            <label htmlFor="shift-query" className="sr-only">Штрихкод, код або артикул</label>
            <input
              id="shift-query"
              className="shift-input min-w-0 flex-1"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={mode === "barcode" && barcode ? "Артикул або код товару" : "Штрихкод, код або артикул"}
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
            <div role="status" className={`shift-notice shift-notice-${notice.tone}`}>
              {notice.tone === "ok" ? <CheckCircle2 className="h-4 w-4 flex-none" aria-hidden /> : <TriangleAlert className="h-4 w-4 flex-none" aria-hidden />}
              <span className="flex-1">{notice.text}</span>
              {notice.action ? (
                <button type="button" className="shift-notice-action" onClick={notice.action.run}>{notice.action.label}</button>
              ) : null}
            </div>
          ) : null}

          {results ? (
            <section aria-label="Результати пошуку" className="shift-card">
              <p className="shift-muted">{resultsNote}</p>
              {results.length > 0 ? (
                <ul className="shift-list mt-1">
                  {results.map((product) => (
                    <li key={product.code} className="flex items-center gap-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="shift-line-name">{product.name}</p>
                        <p className="shift-muted mt-0.5">{[product.article, product.producer, `код ${product.code}`].filter(Boolean).join(" · ")}</p>
                        <p className="mt-1 text-sm tabular-nums">
                          <span className={product.price > 0 ? "font-semibold text-white" : "text-amber-200"}>
                            {product.price > 0 ? formatUah(product.price) : "Немає ціни на сайті"}
                          </span>
                          {product.promoPrice ? <span className="ml-2 whitespace-nowrap text-sky-200">акція {formatUah(product.promoPrice)}</span> : null}
                          <span className={product.stock > 0 ? "ml-2 whitespace-nowrap text-emerald-200" : "ml-2 whitespace-nowrap text-slate-400"}>
                            {product.stock > 0 ? `${formatCount(product.stock)} на складі` : "Немає на складі"}
                          </span>
                        </p>
                      </div>
                      {mode === "barcode" ? (
                        <button
                          type="button"
                          className="shift-button shift-button-primary"
                          onClick={() => void attachBarcode(product)}
                          disabled={!barcode || busyId === product.code}
                          aria-label={`Прив'язати штрихкод до ${product.name}`}
                        >
                          {busyId === product.code ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Link2 className="h-4 w-4" aria-hidden />}
                          <span className="hidden sm:inline">Прив&apos;язати</span>
                        </button>
                      ) : (
                        <button type="button" className="shift-button" onClick={() => addProduct(product, kind)} aria-label={`Додати ${product.name}`}>
                          <Plus className="h-5 w-5" aria-hidden />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          {isDraftMode(mode) ? (
            <section aria-labelledby="shift-draft-title" className="shift-card shift-draft" data-kind={kind}>
              <div className="flex items-baseline justify-between gap-2">
                <h2 id="shift-draft-title" className="shift-section-title">
                  {kind === "sale" ? "Накладна продажу" : kind === "in" ? "Прихід на склад" : "Списання зі складу"}
                </h2>
                {draft.lines.length > 0 ? (
                  <button type="button" className="shift-link" onClick={() => setDraft(kind, () => emptyDraft())}>Очистити</button>
                ) : null}
              </div>
              {draft.lines.length === 0 ? (
                <p className="shift-empty">
                  {kind === "sale"
                    ? "Відскануйте товар, який купують"
                    : kind === "in"
                      ? "Скануйте товари, що надійшли: кожен скан додає 1 шт."
                      : "Скануйте товари, які треба списати"}
                </p>
              ) : (
                <ul className="shift-list mt-1">
                  {draft.lines.map((line) => {
                    const price = kind === "sale" ? (preview?.prices.get(line.code) ?? unitPrice(line)) : 0;
                    return (
                      <li key={line.code} className="py-2.5">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="shift-line-name">{line.name}</p>
                            <p className="shift-muted mt-0.5">{[line.article, `код ${line.code}`].filter(Boolean).join(" · ")}</p>
                          </div>
                          <button type="button" className="shift-icon-button" onClick={() => removeLine(line.code)} aria-label={`Прибрати ${line.name}`}>
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-3">
                          <div className="shift-stepper" role="group" aria-label={`Кількість ${line.name}`}>
                            <button type="button" className="shift-icon-button" onClick={() => setQuantity(line.code, line.quantity - 1)} disabled={line.quantity <= 1} aria-label="Менше">
                              <Minus className="h-4 w-4" aria-hidden />
                            </button>
                            <input
                              className="shift-qty"
                              type="number"
                              inputMode="numeric"
                              min={1}
                              value={line.quantity}
                              data-no-scan
                              aria-label="Кількість"
                              onChange={(event) => {
                                const value = Math.round(Number(event.target.value));
                                if (Number.isFinite(value) && value > 0) setQuantity(line.code, value);
                              }}
                            />
                            <button type="button" className="shift-icon-button" onClick={() => setQuantity(line.code, line.quantity + 1)} aria-label="Більше">
                              <Plus className="h-4 w-4" aria-hidden />
                            </button>
                          </div>
                          <p className="text-right text-sm tabular-nums">
                            {kind === "sale" ? (
                              <>
                                <span className="block font-semibold text-white">{price > 0 ? formatUah(price * line.quantity) : "—"}</span>
                                {line.quantity > 1 && price > 0 ? <span className="shift-muted">{formatUah(price)} / шт.</span> : null}
                              </>
                            ) : (
                              <span className="shift-muted block">на складі {formatCount(line.stock)}</span>
                            )}
                            {kind !== "in" && line.stock < line.quantity ? (
                              <span className="block text-xs text-amber-200">Більше, ніж на складі</span>
                            ) : null}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {draft.lines.length > 0 ? (
                <div className="shift-draft-foot">
                  {kind === "sale" && saleDraft.lines.some((line) => line.promoPrice) ? (
                    <label className="shift-toggle">
                      <input type="checkbox" checked={saleDraft.promo} onChange={(event) => setDraft("sale", (current) => ({ ...current, promo: event.target.checked }))} />
                      <span>Акційні ціни (ціна партнера, де є акція)</span>
                    </label>
                  ) : null}

                  {kind === "out" ? (
                    <fieldset className="shift-reasons">
                      <legend className="shift-muted">Причина списання</legend>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {WRITE_OFF_REASONS.map((reason) => (
                          <button
                            key={reason}
                            type="button"
                            className="shift-reason"
                            aria-pressed={draft.reason === reason}
                            onClick={() => setDraft("out", (current) => ({ ...current, reason }))}
                          >
                            {reason}
                          </button>
                        ))}
                      </div>
                      <input
                        className="shift-input mt-2 w-full"
                        value={WRITE_OFF_REASONS.includes(draft.reason) ? "" : draft.reason}
                        maxLength={120}
                        data-no-scan
                        onChange={(event) => setDraft("out", (current) => ({ ...current, reason: event.target.value }))}
                        placeholder="Або напишіть свою причину"
                        aria-label="Своя причина списання"
                      />
                    </fieldset>
                  ) : null}

                  <label htmlFor="shift-comment" className="shift-muted block">
                    {kind === "sale" ? "Коментар до накладної (необов'язково)" : "Коментар (необов'язково)"}
                  </label>
                  <input
                    id="shift-comment"
                    className="shift-input w-full"
                    value={draft.comment}
                    maxLength={160}
                    data-no-scan
                    onChange={(event) => setDraft(kind, (current) => ({ ...current, comment: event.target.value }))}
                    placeholder={kind === "sale" ? "Наприклад, ім'я покупця" : kind === "in" ? "Наприклад, від кого надійшло" : "Подробиці"}
                  />

                  {kind === "sale" && settings && !settings.ready ? (
                    <p className="shift-notice shift-notice-warn">1С не визначила склад для накладної — перевірте останні реалізації в 1С</p>
                  ) : null}
                  {kind === "sale" && preview && preview.problems.length > 0 ? (
                    <ul className="shift-notice shift-notice-warn block space-y-1">
                      {preview.problems.map((problem) => <li key={problem}>{problem}</li>)}
                    </ul>
                  ) : null}
                  {overStock.length > 0 ? (
                    <p className="shift-notice shift-notice-warn">1С не спише більше, ніж є на складі: {overStock.map((line) => line.name).join("; ")}</p>
                  ) : null}

                  {kind === "sale" ? (
                    <div className="shift-total">
                      <div>
                        <p className="shift-muted">Разом · {formatCount(pieces)}</p>
                        <p className="shift-total-sum">
                          {previewing ? <Loader2 className="inline h-5 w-5 animate-spin" aria-label="Рахуємо" /> : formatUah(saleTotal)}
                        </p>
                      </div>
                      <button type="button" className="shift-button shift-button-primary" onClick={() => void submitSale()} disabled={!canSell}>
                        {submitting ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Send className="h-5 w-5" aria-hidden />}
                        Створити накладну
                      </button>
                    </div>
                  ) : confirming ? (
                    <div className="shift-confirm">
                      <p className="text-sm text-amber-50">
                        {kind === "in" ? "Оприходувати" : "Списати"} {formatCount(pieces)} ({draft.lines.length} поз.)
                        {kind === "out" ? ` · причина: ${draft.reason}` : ""}? Документ одразу проведеться в 1С.
                      </p>
                      <div className="mt-2 flex gap-2">
                        <button type="button" className="shift-button shift-button-primary flex-1" onClick={() => void submitMove(kind)} disabled={submitting}>
                          {submitting ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <CheckCircle2 className="h-5 w-5" aria-hidden />}
                          Так, {kind === "in" ? "оприходувати" : "списати"}
                        </button>
                        <button type="button" className="shift-button" onClick={() => setConfirming(false)} disabled={submitting}>Ні</button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={`shift-button shift-button-lg w-full ${kind === "in" ? "shift-button-in" : "shift-button-out"}`}
                      onClick={() => setConfirming(true)}
                      disabled={submitting || (kind === "out" && !draft.reason.trim()) || overStock.length > 0}
                    >
                      {kind === "in" ? <PackagePlus className="h-5 w-5" aria-hidden /> : <PackageMinus className="h-5 w-5" aria-hidden />}
                      {kind === "in" ? "Оприходувати" : "Списати"} · {formatCount(pieces)}
                    </button>
                  )}
                  {kind === "out" && !draft.reason.trim() ? <p className="shift-muted text-center">Оберіть причину списання</p> : null}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>

        <div className="shift-column">
          {sent ? (
            <PaymentCard
              key={sent.id}
              invoice={sent}
              terminal={terminal.status}
              onChanged={() => {
                void loadOperations();
                // The fiscal receipt is registered right after posting.
                window.setTimeout(() => void loadOperations(), 5000);
              }}
              onClose={() => setSent(null)}
              onTerminalChanged={() => void terminal.refresh()}
            />
          ) : null}

          {returning ? (
            <ReturnCard
              key={returning.id}
              sale={returning}
              terminal={terminal.status}
              onChanged={() => { void loadOperations(); void terminal.refresh(); }}
              onClose={() => setReturning(null)}
            />
          ) : null}

          {showTerminal ? <TerminalPanel status={terminal.status} onChanged={() => void terminal.refresh()} /> : null}
          {showPrro ? <PrroPanel status={prro.status} onChanged={() => void prro.refresh()} /> : null}

          <section aria-labelledby="shift-journal-title" className="shift-card">
            <div className="shift-panel-head">
              <div className="min-w-0">
                <h2 id="shift-journal-title" className="shift-section-title">Операції за сьогодні</h2>
                {dayTotals.sales > 0 || dayTotals.returns > 0 ? (
                  <p className="shift-day">
                    <span>Продано <b>{formatUah(dayTotals.salesSum)}</b> · {dayTotals.sales}</span>
                    {dayTotals.returns > 0 ? <span>Повернено <b>{formatUah(dayTotals.returnsSum)}</b> · {dayTotals.returns}</span> : null}
                  </p>
                ) : null}
              </div>
              <button type="button" className="shift-icon-button" onClick={() => void loadOperations()} aria-label="Оновити операції">
                <RefreshCw className="h-4 w-4" aria-hidden />
              </button>
            </div>
            <div className="shift-filter mt-2" role="group" aria-label="Показати">
              {(["all", "sale", "return", "in", "out"] as const).map((filter) => (
                <button key={filter} type="button" aria-pressed={journalFilter === filter} onClick={() => setJournalFilter(filter)}>
                  {filter === "all" ? "Усі" : KIND_LABEL[filter]}
                </button>
              ))}
            </div>
            {operationsError ? <p className="shift-notice shift-notice-error mt-2">{operationsError}</p> : null}
            {operations === null && !operationsError ? (
              <p className="shift-muted py-3 text-center"><Loader2 className="inline h-4 w-4 animate-spin" aria-hidden /> Завантажуємо…</p>
            ) : null}
            {operations && journal.length === 0 ? <p className="shift-empty">Сьогодні таких операцій ще немає</p> : null}
            {journal.length > 0 ? (
              <ul className="shift-list mt-1">
                {journal.map((operation) => {
                  const record = fiscalFor(operation);
                  const unpaid = operation.kind === "sale" && !operation.posted && !operation.cancelled;
                  const returnable = operation.kind === "sale" && operation.posted && !operation.cancelled;
                  return (
                    <li key={operation.id} className="shift-op" data-kind={operation.kind} data-active={returning?.id === operation.id || sent?.id === operation.id}>
                      <span className="shift-op-icon" aria-hidden>{KIND_ICON[operation.kind]}</span>
                      <div className="min-w-0 flex-1">
                        <p className="shift-op-title">
                          <span className="whitespace-nowrap">
                            <span className="shift-op-kind">{KIND_LABEL[operation.kind]}</span> № {operation.number}
                          </span>
                          <StatusChip operation={operation} />
                          <span className="shift-op-sum">
                            {operation.kind === "sale" || operation.kind === "return"
                              ? `${operation.kind === "return" ? "−" : ""}${formatUah(operation.sum)}`
                              : formatCount(operation.lines.reduce((sum, line) => sum + line.quantity, 0))}
                          </span>
                        </p>
                        <p className="shift-muted truncate">
                          {formatTime(operation.date)} · {operation.admin || "—"}
                          {operation.note ? ` · ${operation.note}` : ""}
                        </p>
                        {record ? <FiscalChip record={record} canPrint={canPrint} onChanged={() => void loadOperations()} /> : null}
                      </div>
                      {unpaid ? (
                        <div className="shift-op-actions">
                          <button
                            type="button"
                            className="shift-icon-button shift-icon-button-ok"
                            onClick={() => { setSent(operation); setReturning(null); setShowTerminal(false); setShowPrro(false); }}
                            aria-label={`Оплатити накладну № ${operation.number}`}
                            title="Оплатити: на PAX або вручну"
                          >
                            <CreditCard className="h-4 w-4" aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="shift-icon-button"
                            onClick={() => void cancelInvoice(operation)}
                            disabled={busyId === operation.id}
                            aria-label={`Скасувати накладну № ${operation.number}`}
                            title="Скасувати непроведену накладну"
                          >
                            {busyId === operation.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Ban className="h-4 w-4" aria-hidden />}
                          </button>
                        </div>
                      ) : returnable ? (
                        <div className="shift-op-actions">
                          <button
                            type="button"
                            className="shift-icon-button shift-icon-button-return"
                            onClick={() => { setReturning(operation); setSent(null); setShowTerminal(false); setShowPrro(false); }}
                            aria-label={`Повернення за накладною № ${operation.number}`}
                            title="Повернення товару"
                          >
                            <Undo2 className="h-4 w-4" aria-hidden />
                          </button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        </div>
      </div>
    </main>
  );
}

function StatusChip({ operation }: { operation: Operation }) {
  if (operation.cancelled) return <span className="shift-chip shift-chip-muted">Скасовано</span>;
  if (operation.posted) return <span className="shift-chip shift-chip-ok">{operation.kind === "sale" ? "Оплачено" : operation.kind === "return" ? "Повернено" : "Проведено"}</span>;
  return <span className="shift-chip shift-chip-wait">Чекає оплати</span>;
}
