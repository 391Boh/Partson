"use client";

import { AlertTriangle, Check, Download, FileUp, RefreshCw, Square, Upload, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import {
  IMPORT_FIELD_LABELS,
  parseCsv,
  readImportRows,
  type ImportChange,
  type ImportField,
  type ParsedImport,
} from "app/lib/catalog-csv";
import type { AdminEditState } from "app/lib/admin-edit-conflicts";
import { invalidateCatalogClientCache } from "app/lib/catalog-client-cache";
import { getAdminIdToken } from "app/lib/get-admin-token";
import { saveProductAdminFields, type ProductAdminEditFields } from "app/lib/product-admin-mutations";

// Admin "Каталог → Імпорт / експорт": the catalog as a CSV for Excel, and a
// CSV of changes applied back to 1C after a preview. Rows are saved one by
// one through /api/product-update (bulk mode) with the previewed values as
// `expected`, so a product changed in 1C meanwhile is reported, not
// overwritten; the catalog caches are dropped once at the end.

type PreviewItem = {
  line: number;
  code: string;
  found: boolean;
  name?: string;
  article?: string;
  current?: AdminEditState;
  changes: ImportChange[];
  warnings: string[];
};
type RowOutcome = { status: "ok" | "conflict" | "below_cost" | "error" | "skipped"; message?: string };

// ~170 saves a minute at most: under product-update's bulk limit and gentle
// on the file-based 1C.
const ROW_PAUSE_MS = 350;

const inputClass =
  "h-10 w-full min-w-0 rounded-[12px] border border-[#23324b] bg-[#0a1220] px-3 text-[13px] text-white placeholder:text-slate-500 focus:border-sky-300/60 focus:outline-none focus:ring-2 focus:ring-sky-300/30";
const primaryButton =
  "inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-[14px] bg-[image:linear-gradient(135deg,#38bdf8,#2563eb)] px-4 text-[13px] font-bold text-white shadow-[0_10px_22px_rgba(37,99,235,0.28)] transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-200 disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none";
const secondaryButton =
  "inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-[14px] border border-white/12 bg-white/8 px-4 text-[13px] font-bold text-white transition hover:bg-white/14 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-200 disabled:cursor-not-allowed disabled:opacity-45";

const formatValue = (field: ImportField, value: string | number | null | undefined) => {
  if (value === null || value === undefined || value === "") return "—";
  if (field === "priceEuro" || field === "costPriceEuro") return `${Number(value).toFixed(2)} €`;
  return String(value);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function Card({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-[16px] border border-[#23324b] bg-[#0d1626] p-3 sm:p-4">
      <div>
        <h3 className="text-[14px] font-black text-white">{title}</h3>
        <p className="mt-0.5 text-[12px] leading-snug text-slate-300">{hint}</p>
      </div>
      {children}
    </section>
  );
}

function Message({ tone, children }: { tone: "error" | "info" | "success" | "warning"; children: React.ReactNode }) {
  const className = {
    error: "border-rose-400/30 bg-rose-500/12 text-rose-100",
    info: "border-sky-300/30 bg-sky-500/12 text-sky-100",
    success: "border-emerald-300/30 bg-emerald-500/12 text-emerald-100",
    warning: "border-amber-300/30 bg-amber-400/12 text-amber-100",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex items-start gap-2 rounded-[12px] border px-3 py-2 text-[12px] font-semibold ${className}`}>
      {tone === "success" ? <Check className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

function ExportCard() {
  const [withCost, setWithCost] = useState(false);
  const [inStock, setInStock] = useState(false);
  const [group, setGroup] = useState("");
  const [producer, setProducer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const token = await getAdminIdToken();
      if (!token) { setError("Не авторизовано"); return; }
      const params = new URLSearchParams();
      if (withCost) params.set("cost", "1");
      if (inStock) params.set("inStock", "1");
      if (group.trim()) params.set("group", group.trim());
      if (producer.trim()) params.set("producer", producer.trim());
      const response = await fetch(`/api/admin/catalog-export?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        setError(payload?.error || "Не вдалося сформувати файл");
        return;
      }
      const blob = await response.blob();
      const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "partson-catalog.csv";
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setError("Помилка мережі");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Експорт у CSV"
      hint="Файл відкривається в Excel. Колонки «Код», «Назва», «Виробник», «Ціна продажу», «Закупівля» і «Залишок» можна змінити й завантажити назад через імпорт."
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-400">Група або підгрупа</span>
          <input value={group} onChange={(event) => setGroup(event.target.value)} placeholder="Усі групи" className={inputClass} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-400">Виробник</span>
          <input value={producer} onChange={(event) => setProducer(event.target.value)} placeholder="Усі виробники" className={inputClass} />
        </label>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-[12.5px] font-semibold text-slate-200">
        <label className="inline-flex min-h-9 cursor-pointer items-center gap-2">
          <input type="checkbox" checked={inStock} onChange={(event) => setInStock(event.target.checked)} className="h-4 w-4 accent-sky-400" />
          Лише в наявності
        </label>
        <label className="inline-flex min-h-9 cursor-pointer items-center gap-2">
          <input type="checkbox" checked={withCost} onChange={(event) => setWithCost(event.target.checked)} className="h-4 w-4 accent-sky-400" />
          Із закупівельними цінами
        </label>
      </div>
      {withCost && (
        <p className="text-[11.5px] leading-snug text-amber-200">
          Закупівлю читаємо прямо з 1С (~30 запитів, до хвилини), не частіше 3 разів на 10 хвилин. Файл містить закупівельні ціни — не пересилайте його стороннім.
        </p>
      )}
      {error && <Message tone="error">{error}</Message>}
      <button type="button" onClick={() => void download()} disabled={busy} className={primaryButton}>
        {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
        {busy ? "Формуємо файл…" : "Завантажити CSV"}
      </button>
    </Card>
  );
}

function ImportCard() {
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [preview, setPreview] = useState<PreviewItem[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [allowBelowCost, setAllowBelowCost] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [outcomes, setOutcomes] = useState<Record<string, RowOutcome>>({});
  const [finished, setFinished] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setParsed(null); setPreview(null); setError(null); setOutcomes({}); setFinished(null); setProgress({ done: 0, total: 0 });
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    reset();
    setFileName(file.name);
    if (file.size > 5 * 1024 * 1024) { setError("Файл більший за 5 МБ"); return; }
    const text = await file.text();
    const result = readImportRows(parseCsv(text));
    setParsed(result);
    if (result.rows.length === 0 && result.errors.length === 0) setError("У файлі немає рядків із товарами");
  };

  const runPreview = async () => {
    if (!parsed?.rows.length || previewing) return;
    setPreviewing(true);
    setError(null);
    setPreview(null);
    setOutcomes({});
    setFinished(null);
    try {
      const token = await getAdminIdToken();
      if (!token) { setError("Не авторизовано"); return; }
      const response = await fetch("/api/admin/catalog-import", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview", rows: parsed.rows }),
      });
      const payload = await response.json().catch(() => null) as { ok?: boolean; error?: string; items?: PreviewItem[] } | null;
      if (!response.ok || !payload?.ok || !payload.items) { setError(payload?.error || "Не вдалося перевірити файл"); return; }
      setPreview(payload.items);
    } catch {
      setError("Помилка мережі");
    } finally {
      setPreviewing(false);
    }
  };

  const summary = useMemo(() => {
    const items = preview ?? [];
    const changed = items.filter((item) => item.found && item.changes.length > 0);
    return {
      changed,
      unchanged: items.filter((item) => item.found && item.changes.length === 0).length,
      missing: items.filter((item) => !item.found),
      belowCost: changed.filter((item) => item.warnings.some((warning) => warning.includes("нижча"))).length,
      quantityChanges: changed.filter((item) => item.changes.some((change) => change.field === "quantity")).length,
    };
  }, [preview]);

  const apply = async () => {
    if (running || summary.changed.length === 0) return;
    const token = await getAdminIdToken();
    if (!token) { setError("Не авторизовано"); return; }
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setFinished(null);
    setError(null);
    const rows = summary.changed;
    setProgress({ done: 0, total: rows.length });
    const results: Record<string, RowOutcome> = {};
    let applied = 0, failed = 0, conflicts = 0;
    for (let index = 0; index < rows.length; index += 1) {
      if (controller.signal.aborted) break;
      const item = rows[index];
      const belowCost = item.warnings.some((warning) => warning.includes("нижча"));
      if (belowCost && !allowBelowCost) {
        results[item.code] = { status: "skipped", message: "ціна нижча за закупівлю — увімкніть дозвіл, щоб записати" };
      } else {
        const fields: ProductAdminEditFields = {};
        const expected: AdminEditState = {};
        for (const change of item.changes) {
          if (change.field === "name") { fields.name = String(change.to); expected.name = item.current?.name ?? ""; }
          if (change.field === "producer") { fields.producer = String(change.to); expected.producer = item.current?.producer ?? ""; }
          if (change.field === "priceEuro") { fields.priceEuro = Number(change.to); expected.priceEuro = item.current?.priceEuro ?? null; }
          if (change.field === "costPriceEuro") { fields.costPriceEuro = Number(change.to); expected.costPriceEuro = item.current?.costPriceEuro ?? null; }
          if (change.field === "quantity") { fields.quantity = Number(change.to); expected.quantity = item.current?.quantity ?? null; }
        }
        fields.expected = expected;
        if (belowCost && allowBelowCost) fields.allowBelowCost = true;
        const result = await saveProductAdminFields(item.code, item.article || "", fields, token, { bulk: true, signal: controller.signal })
          .catch(() => ({ ok: false, error: "Помилка мережі", reason: undefined, results: [] }));
        if (controller.signal.aborted) break;
        if (result.ok) { applied += 1; results[item.code] = { status: "ok" }; }
        else if (result.reason === "conflict") { conflicts += 1; results[item.code] = { status: "conflict", message: result.error }; }
        else if (result.reason === "below_cost") { failed += 1; results[item.code] = { status: "below_cost", message: result.error }; }
        else { failed += 1; results[item.code] = { status: "error", message: result.error }; }
      }
      setOutcomes({ ...results });
      setProgress({ done: index + 1, total: rows.length });
      if (index < rows.length - 1) await sleep(ROW_PAUSE_MS);
    }
    const stopped = controller.signal.aborted;
    abortRef.current = null;
    await fetch("/api/admin/catalog-import", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "finish", applied, failed, conflicts }),
    }).catch(() => undefined);
    window.dispatchEvent(new Event("partson:price-updated"));
    invalidateCatalogClientCache();
    setRunning(false);
    const skipped = Object.values(results).filter((outcome) => outcome.status === "skipped").length;
    setFinished(
      `${stopped ? "Зупинено. " : ""}Збережено ${applied} з ${rows.length}` +
        (conflicts ? `, змінені в 1С іншими: ${conflicts}` : "") +
        (failed ? `, помилки: ${failed}` : "") +
        (skipped ? `, пропущено (нижче закупки): ${skipped}` : "") + "."
    );
  };

  const outcomeBadge = (code: string) => {
    const outcome = outcomes[code];
    if (!outcome) return null;
    const tone = {
      ok: "bg-emerald-400/15 text-emerald-200",
      conflict: "bg-amber-400/15 text-amber-200",
      below_cost: "bg-amber-400/15 text-amber-200",
      skipped: "bg-white/8 text-slate-300",
      error: "bg-rose-500/15 text-rose-200",
    }[outcome.status];
    const label = { ok: "збережено", conflict: "змінено в 1С", below_cost: "нижче закупки", skipped: "пропущено", error: "помилка" }[outcome.status];
    return (
      <span title={outcome.message} className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${tone}`}>{label}</span>
    );
  };

  const changedCount = summary.changed.length;

  return (
    <Card
      title="Імпорт змін із CSV"
      hint="Потрібна колонка «Код» і хоча б одна з: «Назва», «Виробник», «Ціна продажу, €», «Закупівля, €», «Залишок». Порожня клітинка — без змін. Спершу перевіряємо файл, потім записуємо лише змінені товари."
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        onChange={(event) => { void onFile(event.target.files?.[0]); event.target.value = ""; }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => fileInputRef.current?.click()} disabled={running} className={secondaryButton}>
          <FileUp className="h-4 w-4" /> Обрати файл
        </button>
        {fileName && <span className="min-w-0 truncate text-[12px] font-semibold text-slate-300">{fileName}</span>}
        {fileName && !running && (
          <button type="button" onClick={() => { reset(); setFileName(""); }} aria-label="Прибрати файл" className="rounded-full p-1 text-slate-400 transition hover:bg-white/10 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {parsed && (
        <p className="text-[12px] text-slate-300">
          Рядків: <b className="text-white">{parsed.rows.length}</b>
          {parsed.fields.length > 0 && <> · колонки для зміни: {parsed.fields.map((field) => IMPORT_FIELD_LABELS[field]).join(", ")}</>}
        </p>
      )}
      {parsed && parsed.errors.length > 0 && (
        <Message tone="error">
          <p>Рядки з помилками не будуть імпортовані ({parsed.errors.length}):</p>
          <ul className="mt-1 max-h-32 list-disc space-y-0.5 overflow-auto pl-4 font-medium">
            {parsed.errors.slice(0, 50).map((item) => <li key={`${item.line}-${item.message}`}>рядок {item.line}: {item.message}</li>)}
          </ul>
        </Message>
      )}
      {error && <Message tone="error">{error}</Message>}

      {parsed && parsed.rows.length > 0 && !preview && (
        <button type="button" onClick={() => void runPreview()} disabled={previewing} className={primaryButton}>
          {previewing ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          {previewing ? "Порівнюємо з 1С…" : "Перевірити зміни"}
        </button>
      )}

      {preview && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5 text-[11.5px] font-bold">
            <span className="rounded-full bg-sky-400/15 px-2.5 py-1 text-sky-100">Зміниться: {changedCount}</span>
            <span className="rounded-full bg-white/8 px-2.5 py-1 text-slate-300">Без змін: {summary.unchanged}</span>
            {summary.missing.length > 0 && <span className="rounded-full bg-rose-500/15 px-2.5 py-1 text-rose-200">Не знайдено в 1С: {summary.missing.length}</span>}
            {summary.belowCost > 0 && <span className="rounded-full bg-amber-400/15 px-2.5 py-1 text-amber-200">Нижче закупки: {summary.belowCost}</span>}
          </div>
          {summary.missing.length > 0 && (
            <p className="text-[11.5px] text-rose-200">Не знайдено: {summary.missing.slice(0, 20).map((item) => item.code).join(", ")}{summary.missing.length > 20 ? "…" : ""}</p>
          )}
          {changedCount > 0 && (
            <div className="max-h-[360px] overflow-auto rounded-[12px] border border-[#23324b]">
              <ul className="divide-y divide-[#1b2a40]">
                {summary.changed.map((item) => (
                  <li key={item.code} className="px-3 py-2 text-[12px]">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-bold text-white" title={item.name}>{item.name || item.code}</p>
                        <p className="text-[11px] text-slate-400">{item.code}{item.article ? ` · ${item.article}` : ""}</p>
                      </div>
                      {outcomeBadge(item.code)}
                    </div>
                    <ul className="mt-1 space-y-0.5">
                      {item.changes.map((change) => (
                        <li key={change.field} className="text-slate-200">
                          <span className="text-slate-400">{IMPORT_FIELD_LABELS[change.field]}:</span>{" "}
                          <span className="line-through decoration-slate-500/70">{formatValue(change.field, change.from)}</span>{" → "}
                          <b className="text-white">{formatValue(change.field, change.to)}</b>
                        </li>
                      ))}
                    </ul>
                    {item.warnings.length > 0 && <p className="mt-1 text-[11px] font-semibold text-amber-200">{item.warnings.join("; ")}</p>}
                    {outcomes[item.code]?.message && outcomes[item.code].status !== "ok" && (
                      <p className="mt-1 text-[11px] text-slate-300">{outcomes[item.code].message}</p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {changedCount > 0 && (
            <>
              {summary.belowCost > 0 && (
                <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-amber-100">
                  <input type="checkbox" checked={allowBelowCost} disabled={running} onChange={(event) => setAllowBelowCost(event.target.checked)} className="h-4 w-4 accent-amber-400" />
                  Дозволити ціни нижче закупки ({summary.belowCost}) — інакше ці рядки буде пропущено
                </label>
              )}
              {summary.quantityChanges > 0 && (
                <p className="text-[11.5px] leading-snug text-slate-300">
                  Залишок задається числом: 1С сама проведе поступлення або списання на різницю ({summary.quantityChanges} товарів).
                </p>
              )}
              {running ? (
                <div className="space-y-2">
                  <div className="h-2 overflow-hidden rounded-full bg-white/8" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Імпорт">
                    <div className="h-full rounded-full bg-sky-400 transition-[width]" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-semibold text-slate-200">Записуємо в 1С: {progress.done} з {progress.total}</span>
                    <button type="button" onClick={() => abortRef.current?.abort()} className={secondaryButton}>
                      <Square className="h-4 w-4" /> Зупинити
                    </button>
                  </div>
                </div>
              ) : (
                !finished && (
                  <button type="button" onClick={() => void apply()} className={primaryButton}>
                    <Upload className="h-4 w-4" /> Записати {changedCount} {changedCount === 1 ? "зміну" : changedCount < 5 ? "зміни" : "змін"} в 1С
                  </button>
                )
              )}
            </>
          )}
          {finished && (
            <>
              <Message tone="success">{finished}</Message>
              <button type="button" onClick={() => void runPreview()} disabled={previewing} className={secondaryButton}>
                {previewing ? <RefreshCw className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                Перевірити файл ще раз
              </button>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

export default function AdminCatalogImportExport() {
  return (
    <div className="space-y-2">
      <ExportCard />
      <ImportCard />
    </div>
  );
}
