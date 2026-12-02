'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Check, ExternalLink, History, Loader2, Pencil, RefreshCw, Trash2 } from 'lucide-react';

import { overviewJson as adminJson, analyticsChange, analyticsMoney } from 'app/lib/admin-overview-client';

// Admin "Огляд → Ціни й маржа": 1C sales/margin analytics, dead stock,
// price quality checks, markup rules with bulk repricing, price history.
// Everything comes from /api/admin/pricing (1C pricing & analytics actions).

type View = 'sales' | 'dead' | 'quality' | 'rules' | 'history';
const VIEW_LABEL: Record<View, string> = {
  sales: 'Продажі й маржа',
  dead: 'Неліквід',
  quality: 'Перевірка цін',
  rules: 'Націнка',
  history: 'Історія цін',
};

const euro = (value: number | null | undefined) =>
  value == null ? '—' : `${Number(value).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const euroRound = (value: number) => `${Math.round(value).toLocaleString('uk-UA')} €`;
const percent = (value: number | null | undefined) =>
  `${Number(value || 0).toLocaleString('uk-UA', { maximumFractionDigits: 1 })}%`;
const count = (value: number | null | undefined) => Math.round(Number(value || 0)).toLocaleString('uk-UA');
const productHref = (code: string) => `/product/${encodeURIComponent(code)}`;

const kyivDay = (offsetDays = 0) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};
const monthStart = (day: string, shift = 0) => {
  const date = new Date(`${day.slice(0, 7)}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + shift);
  return date.toISOString().slice(0, 10);
};
const dayBefore = (day: string) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
};
const shortDate = (day: string) =>
  day ? new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'short', year: day.slice(0, 4) === kyivDay().slice(0, 4) ? undefined : 'numeric' }).format(new Date(`${day.slice(0, 10)}T12:00:00Z`)) : '—';

function useReport<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    adminJson<T>(url)
      .then((result) => { if (!cancelled) setData(result); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Помилка'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [url, nonce]);
  return { data, error, loading, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

function Notice({ error }: { error: string }) {
  const missing = /ще не підтримує/i.test(error);
  return (
    <p role="alert" className={`pricing-notice ${missing ? 'is-info' : ''}`}>
      <AlertTriangle size={15} aria-hidden="true" />
      <span>{missing ? 'Звіти цін і аналітики ще не встановлені в робочу 1С. Вкладка запрацює одразу після оновлення конфігурації.' : error}</span>
    </p>
  );
}

function Loading({ label = 'Рахуємо в 1С…' }: { label?: string }) {
  return <p className="pricing-loading"><Loader2 size={15} className="animate-spin" aria-hidden="true" />{label}</p>;
}

function Segments<T extends string | number>({ value, options, onChange, label }: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="analytics-segments" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={String(option.value)} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export default function AdminPricingSection() {
  const [view, setView] = useState<View>('sales');
  return (
    <div className="pricing-section">
      <div className="pricing-views" role="group" aria-label="Звіти цін і аналітики">
        {(Object.keys(VIEW_LABEL) as View[]).map((key) => (
          <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>
            {VIEW_LABEL[key]}
          </button>
        ))}
      </div>
      {view === 'sales' && <SalesView />}
      {view === 'dead' && <DeadStockView />}
      {view === 'quality' && <QualityView />}
      {view === 'rules' && <RulesView />}
      {view === 'history' && <HistoryView />}
    </div>
  );
}

/* ---------------- Sales & margin ---------------- */

type SalesRow = {
  key: string; code: string; name: string; article: string; qty: number; revenue: number; discount: number;
  cost: number; margin: number; marginPercent: number; costCoveragePercent: number; sharePercent: number;
  documents: number; products: number; abc: string;
};
type SalesReport = {
  from: string; to: string; slice: string; rowsTotal: number; currency?: string; estimate?: boolean;
  totals: { qty: number; revenue: number; discount: number; margin: number; marginPercent: number; costCoveragePercent: number; documents: number; products: number; averageCheck: number };
  previous: { revenue: number; margin: number; documents: number; qty: number; from: string; to: string };
  abc: Record<'A' | 'B' | 'C', { products: number; revenue: number; sharePercent: number }>;
  daily: Array<{ date: string; revenue: number; margin: number; documents: number; qty: number }>;
  items: SalesRow[];
};

const PERIODS = [
  { value: 'month', label: 'Цей місяць' },
  { value: 'prev', label: 'Минулий' },
  { value: '30', label: '30 днів' },
  { value: '90', label: '90 днів' },
  { value: '365', label: 'Рік' },
] as const;
type PeriodKey = (typeof PERIODS)[number]['value'];
const periodRange = (key: PeriodKey) => {
  const today = kyivDay();
  if (key === 'month') return { from: monthStart(today), to: today };
  if (key === 'prev') return { from: monthStart(today, -1), to: dayBefore(monthStart(today)) };
  return { from: kyivDay(-(Number(key) - 1)), to: today };
};

const SLICES = [
  { value: 'товар', label: 'Товари' },
  { value: 'група', label: 'Групи' },
  { value: 'розділ', label: 'Розділи' },
  { value: 'виробник', label: 'Виробники' },
  { value: 'місяць', label: 'Місяці' },
] as const;
type Slice = (typeof SLICES)[number]['value'];
const SORTS = [
  { value: 'виручка', label: 'Виручка' },
  { value: 'маржа', label: 'Маржа' },
  { value: 'кількість', label: 'Кількість' },
] as const;
type SalesSort = (typeof SORTS)[number]['value'];

function SalesView() {
  const [period, setPeriod] = useState<PeriodKey>('month');
  const [slice, setSlice] = useState<Slice>('товар');
  const [sort, setSort] = useState<SalesSort>('виручка');
  const range = periodRange(period);
  const url = `/api/admin/pricing?view=sales&from=${range.from}&to=${range.to}&slice=${encodeURIComponent(slice)}&sort=${encodeURIComponent(sort)}&limit=50`;
  const { data, error, loading, reload } = useReport<SalesReport>(url);
  const shown = data && data.slice === slice ? data : null;
  const money = (value: number) => (shown?.currency === 'EUR' ? euroRound(value) : analyticsMoney(value));
  const peak = Math.max(1, ...(shown?.daily || []).map((day) => day.revenue));

  return (
    <div className="pricing-stack">
      <div className="pricing-toolbar">
        <Segments label="Період" value={period} options={[...PERIODS]} onChange={setPeriod} />
        <button type="button" className="admin-overview-small-button" onClick={reload} disabled={loading}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" /> Оновити
        </button>
      </div>
      {error && <Notice error={error} />}
      {!shown && !error && <Loading />}
      {shown && (
        <>
          <div className="admin-overview-periods" aria-label="Підсумки періоду">
            <div className="admin-overview-period">
              <p>Виручка</p>
              <strong>{money(shown.totals.revenue)}</strong>
              <span>{analyticsChange(shown.totals.revenue, shown.previous.revenue)} до попереднього · знижки {money(shown.totals.discount)}</span>
            </div>
            <div className="admin-overview-period">
              <p>Валова маржа</p>
              <strong className={shown.totals.marginPercent < 15 ? 'pricing-warn' : ''}>{money(shown.totals.margin)}</strong>
              <span>{percent(shown.totals.marginPercent)} · {analyticsChange(shown.totals.margin, shown.previous.margin)} до попереднього</span>
            </div>
            <div className="admin-overview-period">
              <p>Документи продажу</p>
              <strong>{count(shown.totals.documents)}</strong>
              <span>Середній чек {money(shown.totals.averageCheck)} · {count(shown.totals.qty)} шт</span>
            </div>
          </div>
          <p className="analytics-note">
            {shown.estimate
              ? 'Оцінка: у 1С продажі (реалізації з сайту та адмінки) зберігаються лише з кількістю, тому суми пораховано за поточними цінами — продажу та закупівельною.'
              : null}
            {shown.totals.costCoveragePercent < 98 && shown.totals.revenue > 0
              ? ` Закупка відома для ${percent(shown.totals.costCoveragePercent)} виручки — маржа лише з цих продажів.`
              : null}
          </p>

          {shown.daily.length > 1 && (
            <section className="admin-overview-section" aria-label="Виручка по днях">
              <div className="admin-overview-section-heading"><h3>Виручка по днях</h3><span className="analytics-note">{shortDate(shown.from)} — {shortDate(shown.to)}</span></div>
              <div className="analytics-chart-scroll">
                <div className="pricing-bars">
                  {shown.daily.map((day) => (
                    <div key={day.date} className="pricing-bar" title={`${shortDate(day.date)}: ${money(day.revenue)}, маржа ${money(day.margin)}, ${day.documents} док.`}>
                      <span style={{ height: `${Math.max(2, (day.revenue / peak) * 100)}%` }}>
                        <i style={{ height: `${day.revenue > 0 ? Math.max(0, Math.min(100, (day.margin / day.revenue) * 100)) : 0}%` }} />
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <p className="pricing-legend"><span className="is-revenue" />виручка <span className="is-margin" />з неї маржа</p>
            </section>
          )}

          <section className="admin-overview-section" aria-label="ABC-аналіз">
            <div className="admin-overview-section-heading"><h3>ABC-аналіз товарів</h3></div>
            <div className="pricing-abc">
              {(['A', 'B', 'C'] as const).map((cls) => (
                <div key={cls} className={`pricing-abc-${cls}`} style={{ flexGrow: Math.max(1, shown.abc[cls].sharePercent) }}>
                  <b>{cls}</b>
                  <span>{count(shown.abc[cls].products)} товарів</span>
                  <small>{percent(shown.abc[cls].sharePercent)} виручки</small>
                </div>
              ))}
            </div>
            <p className="analytics-note">A — товари, що дають перші 80% виручки: їх не можна допускати до нуля на складі. C — хвіст, кандидати на перегляд закупівлі.</p>
          </section>

          <section className="admin-overview-section" aria-label="Розріз продажів">
            <div className="admin-overview-section-heading">
              <h3>Розріз</h3>
              <Segments label="Сортування" value={sort} options={[...SORTS]} onChange={setSort} />
            </div>
            <Segments label="Розріз" value={slice} options={[...SLICES]} onChange={setSlice} />
            {loading && <Loading label="Оновлюємо…" />}
            <ul className="pricing-rows">
              {shown.items.map((row, index) => (
                <li key={row.key}>
                  <span className="analytics-row-rank">{index + 1}</span>
                  <span className="analytics-row-name">
                    {slice === 'товар' && row.code ? (
                      <a href={productHref(row.code)} target="_blank" rel="noreferrer"><b>{row.name || row.code}</b></a>
                    ) : <b>{row.name || '—'}</b>}
                    <small>
                      {slice === 'товар' ? `${row.article || row.code}${row.abc ? ` · клас ${row.abc}` : ''} · ${count(row.qty)} шт` : `${count(row.products)} товарів · ${count(row.qty)} шт · ${count(row.documents)} док.`}
                    </small>
                    <span className="analytics-track"><span style={{ width: `${Math.min(100, row.sharePercent)}%` }} /></span>
                  </span>
                  <span className="analytics-row-value">
                    <b>{money(row.revenue)}</b>
                    <small className={row.cost && row.marginPercent < 15 ? 'pricing-warn' : ''}>
                      {row.cost ? `маржа ${money(row.margin)} · ${percent(row.marginPercent)}` : 'без собівартості'}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
            {shown.rowsTotal > shown.items.length && <p className="analytics-note">Показано {shown.items.length} з {count(shown.rowsTotal)}.</p>}
            {shown.items.length === 0 && <p className="analytics-note">За цей період продажів немає.</p>}
          </section>
        </>
      )}
    </div>
  );
}

/* ---------------- Dead stock ---------------- */

type DeadReport = {
  days: number; since: string; costCurrency?: string;
  summary: {
    stockItems: number; stockCost: number; stockRetailEuro: number; deadItems: number; deadQty: number;
    deadCost: number; deadRetailEuro: number; deadCostPercent: number;
    buckets: Record<string, number>; bucketCost: Record<string, number>;
  };
  items: Array<{ code: string; name: string; article: string; group: string; qty: number; cost: number; priceEuro: number; retailEuro: number; lastSale: string; lastReceipt: string; idleDays: number; bucket: string }>;
};
const BUCKET_LABEL: Record<string, string> = {
  never: 'Без продажів у 1С',
  d90_180: 'До 180 днів',
  d180_365: '180–365 днів',
  over365: 'Понад рік',
};

function DeadStockView() {
  const [days, setDays] = useState(90);
  const { data, error } = useReport<DeadReport>(`/api/admin/pricing?view=dead&days=${days}&limit=150`);
  const shown = data && data.days === days ? data : null;
  const cost = (value: number) => (shown?.costCurrency === 'EUR' ? euroRound(value) : analyticsMoney(value));
  return (
    <div className="pricing-stack">
      <div className="pricing-toolbar">
        <Segments label="Без руху" value={days} onChange={setDays}
          options={[{ value: 60, label: '60 днів' }, { value: 90, label: '90 днів' }, { value: 180, label: '180 днів' }, { value: 365, label: 'Рік' }]} />
      </div>
      {error && <Notice error={error} />}
      {!shown && !error && <Loading />}
      {shown && (
        <>
          <div className="admin-overview-periods">
            <div className="admin-overview-period">
              <p>Заморожено в залишку</p>
              <strong className="pricing-warn">{cost(shown.summary.deadCost)}</strong>
              <span>{percent(shown.summary.deadCostPercent)} складу за закупівельними цінами</span>
            </div>
            <div className="admin-overview-period">
              <p>Позицій без руху</p>
              <strong>{count(shown.summary.deadItems)}</strong>
              <span>з {count(shown.summary.stockItems)} у наявності · {count(shown.summary.deadQty)} шт</span>
            </div>
            <div className="admin-overview-period">
              <p>За цінами продажу</p>
              <strong>{euro(shown.summary.deadRetailEuro)}</strong>
              <span>увесь склад {euro(shown.summary.stockRetailEuro)}</span>
            </div>
          </div>
          <div className="pricing-buckets">
            {Object.keys(BUCKET_LABEL).filter((key) => shown.summary.buckets[key]).map((key) => (
              <div key={key}>
                <span>{BUCKET_LABEL[key]}</span>
                <b>{count(shown.summary.buckets[key])}</b>
                <small>{cost(shown.summary.bucketCost[key] || 0)}</small>
              </div>
            ))}
          </div>
          <p className="analytics-note">
            Товари із залишком, які не продавались і не надходили з {shortDate(shown.since)}. Відсортовано за замороженими грошима — почніть зверху: знижка, акція або повернення постачальнику.
          </p>
          <ul className="pricing-rows">
            {shown.items.map((item) => (
              <li key={item.code}>
                <span className="analytics-row-name">
                  <a href={productHref(item.code)} target="_blank" rel="noreferrer"><b>{item.name}</b></a>
                  <small>{item.article || item.code} · {item.group} · {count(item.qty)} шт · ціна {euro(item.priceEuro)}</small>
                  <small>Остання продаж: {item.lastSale ? shortDate(item.lastSale) : 'немає'} · надходження: {item.lastReceipt ? shortDate(item.lastReceipt) : 'немає'}</small>
                </span>
                <span className="analytics-row-value">
                  <b>{cost(item.cost)}</b>
                  <small>{item.bucket === 'never' ? 'без руху' : `${count(item.idleDays)} дн`}</small>
                </span>
              </li>
            ))}
          </ul>
          {shown.items.length === 0 && <p className="analytics-note">Неліквіду немає — увесь залишок рухався за цей час.</p>}
        </>
      )}
    </div>
  );
}

/* ---------------- Price quality ---------------- */

type QualityReport = {
  minMarginPercent: number;
  summary: { products: number; withPrice: number; inStock: number; withoutCriticalIssues: number; healthPercent: number };
  checks: Array<{
    key: string; title: string; critical: boolean; count: number; percent: number;
    items: Array<{ code: string; name: string; article: string; price: number; purchase: number; promo: number; stock: number }>;
  }>;
};

function QualityView() {
  const [minMargin, setMinMargin] = useState(10);
  const { data, error, loading, reload } = useReport<QualityReport>(`/api/admin/pricing?view=quality&minMargin=${minMargin}&limit=25`);
  const shown = data && data.minMarginPercent === minMargin ? data : null;
  return (
    <div className="pricing-stack">
      <div className="pricing-toolbar">
        <Segments label="Мінімальна маржа" value={minMargin} onChange={setMinMargin}
          options={[5, 10, 15, 20, 25].map((value) => ({ value, label: `маржа ${value}%` }))} />
        <button type="button" className="admin-overview-small-button" onClick={reload} disabled={loading}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" /> Оновити
        </button>
      </div>
      {error && <Notice error={error} />}
      {!shown && !error && <Loading />}
      {shown && (
        <>
          <div className="admin-overview-periods">
            <div className="admin-overview-period">
              <p>Без критичних проблем</p>
              <strong className={shown.summary.healthPercent < 90 ? 'pricing-warn' : ''}>{percent(shown.summary.healthPercent)}</strong>
              <span>{count(shown.summary.withoutCriticalIssues)} з {count(shown.summary.products)} товарів</span>
            </div>
            <div className="admin-overview-period">
              <p>З ціною</p>
              <strong>{count(shown.summary.withPrice)}</strong>
              <span>товарів у 1С мають ціну продажу</span>
            </div>
            <div className="admin-overview-period">
              <p>У наявності</p>
              <strong>{count(shown.summary.inStock)}</strong>
              <span>позицій на складах</span>
            </div>
          </div>
          <div className="pricing-checks">
            {shown.checks.map((check) => (
              <details key={check.key} className={check.critical && check.count ? 'is-critical' : ''}>
                <summary>
                  <span>{check.critical && check.count > 0 && <AlertTriangle size={14} aria-hidden="true" />}{check.title}</span>
                  <b>{count(check.count)}</b>
                  <small>{percent(check.percent)}</small>
                </summary>
                {check.items.length > 0 ? (
                  <ul className="pricing-rows">
                    {check.items.map((item) => (
                      <li key={item.code}>
                        <span className="analytics-row-name">
                          <a href={productHref(item.code)} target="_blank" rel="noreferrer"><b>{item.name}</b></a>
                          <small>{item.article || item.code} · залишок {count(item.stock)}</small>
                        </span>
                        <span className="analytics-row-value">
                          <b>{item.price ? euro(item.price) : 'без ціни'}</b>
                          <small>закупка {item.purchase ? euro(item.purchase) : '—'}{item.promo ? ` · акція ${euro(item.promo)}` : ''}</small>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="analytics-note">Немає таких товарів.</p>}
                {check.count > check.items.length && <p className="analytics-note">Показано перші {check.items.length} (за залишком).</p>}
              </details>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/* ---------------- Markup rules + repricing ---------------- */

type Rule = { groupCode: string; groupName: string; producerId: string; producerName: string; purchaseFrom: number; markupPercent: number; minMarkup: number; comment: string };
type Group = { code: string; name: string; parentCode: string; products: number };
type Producer = { id: string; name: string; products: number };
type RepriceReport = {
  applied: boolean;
  summary: { checked: number; withoutRule: number; unchanged: number; increase: number; decrease: number; skippedDecrease: number; written: number; errors: number };
  items: Array<{ code: string; name: string; article: string; purchase: number; current: number; next: number; changePercent: number; rule: string; written: boolean }>;
  promoConflicts: Array<{ code: string; article: string; promo: number; next: number }>;
  writeErrors: Array<{ code: string; message: string }>;
};
type RuleForm = { groupCode: string; producerId: string; purchaseFrom: string; markupPercent: string; minMarkup: string; comment: string };
const EMPTY_FORM: RuleForm = { groupCode: '', producerId: '', purchaseFrom: '0', markupPercent: '', minMarkup: '0', comment: '' };

const groupOptions = (groups: Group[]) => {
  const children = new Map<string, Group[]>();
  for (const group of groups) {
    const list = children.get(group.parentCode || '') || [];
    list.push(group);
    children.set(group.parentCode || '', list);
  }
  const known = new Set(groups.map((group) => group.code));
  const out: Array<{ code: string; label: string; name: string }> = [];
  const walk = (parent: string, depth: number) => {
    for (const group of (children.get(parent) || []).sort((a, b) => a.name.localeCompare(b.name, 'uk'))) {
      out.push({ code: group.code, name: group.name, label: `${'  '.repeat(depth)}${depth ? '└ ' : ''}${group.name}` });
      if (depth < 4) walk(group.code, depth + 1);
    }
  };
  walk('', 0);
  // Groups whose parent is not in the list (should not happen) — still selectable.
  for (const group of groups) if (group.parentCode && !known.has(group.parentCode) && !out.some((o) => o.code === group.code)) out.push({ code: group.code, name: group.name, label: group.name });
  return out;
};

function RulesView() {
  const rules = useReport<{ items: Rule[] }>('/api/admin/pricing?view=rules');
  const [groups, setGroups] = useState<Group[]>([]);
  const [producers, setProducers] = useState<Producer[]>([]);
  const [items, setItems] = useState<Rule[] | null>(null);
  const [form, setForm] = useState<RuleForm>(EMPTY_FORM);
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  useEffect(() => { if (rules.data) setItems(rules.data.items); }, [rules.data]);
  useEffect(() => {
    adminJson<{ groups: Group[] }>('/api/admin/catalog-groups').then((d) => setGroups(d.groups)).catch(() => {});
    adminJson<{ producers: Producer[] }>('/api/admin/producers').then((d) => setProducers(d.producers)).catch(() => {});
  }, []);
  const groupList = useMemo(() => groupOptions(groups), [groups]);
  const producerList = useMemo(() => [...producers].sort((a, b) => a.name.localeCompare(b.name, 'uk')), [producers]);
  const groupName = (code: string) => groups.find((g) => g.code === code)?.name || '';
  const producerName = (id: string) => producers.find((p) => p.id === id)?.name || '';
  const keyOf = (rule: Pick<Rule, 'groupCode' | 'producerId' | 'purchaseFrom'>) => `${rule.groupCode}|${rule.producerId}|${Number(rule.purchaseFrom)}`;

  const send = async (payload: Record<string, unknown>) => {
    const result = await adminJson<{ items: Rule[] }>('/api/admin/pricing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    setItems(result.items);
  };

  const save = async () => {
    const markup = Number(form.markupPercent.replace(',', '.'));
    if (!form.markupPercent.trim() || !Number.isFinite(markup) || markup < 0 || markup > 1000) {
      setFormError('Вкажіть націнку від 0 до 1000%.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const nextKey = keyOf({ groupCode: form.groupCode, producerId: form.producerId, purchaseFrom: Number(form.purchaseFrom.replace(',', '.')) || 0 });
      await send({
        op: 'saveRule',
        groupCode: form.groupCode,
        producerId: form.producerId,
        groupName: groupName(form.groupCode),
        producerName: producerName(form.producerId),
        purchaseFrom: form.purchaseFrom.replace(',', '.') || 0,
        markupPercent: form.markupPercent.replace(',', '.'),
        minMarkup: form.minMarkup.replace(',', '.') || 0,
        comment: form.comment,
      });
      if (editing && editing !== nextKey) {
        // The rule's scope changed, so it is a new record: drop the old one.
        const [groupCode, producerId, purchaseFrom] = editing.split('|');
        await send({ op: 'deleteRule', groupCode, producerId, purchaseFrom: Number(purchaseFrom), groupName: groupName(groupCode), producerName: producerName(producerId) });
      }
      setForm(EMPTY_FORM);
      setEditing(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Не вдалося зберегти правило');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (rule: Rule) => {
    setSaving(true);
    setFormError(null);
    try {
      await send({ op: 'deleteRule', groupCode: rule.groupCode, producerId: rule.producerId, purchaseFrom: rule.purchaseFrom, groupName: rule.groupName, producerName: rule.producerName });
      setConfirmDelete(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Не вдалося видалити правило');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="pricing-stack">
      <p className="analytics-note">
        Ціна продажу = закупка × (1 + націнка). Якщо підходять кілька правил, діє найконкретніше: спершу виробник, потім найближча до товару група, потім найбільший поріг закупки. Мінімальна націнка в євро страхує дешеві позиції.
      </p>
      {rules.error && <Notice error={rules.error} />}
      {!items && !rules.error && <Loading label="Завантажуємо правила…" />}
      {items && (
        <section className="admin-overview-section" aria-label="Правила націнки">
          <div className="admin-overview-section-heading"><h3>Правила ({items.length})</h3></div>
          {items.length === 0 && <p className="analytics-note">Правил ще немає. Почніть із загального: усі групи, усі виробники, наприклад +35%.</p>}
          <ul className="pricing-rules">
            {items.map((rule) => {
              const key = keyOf(rule);
              return (
                <li key={key} className={editing === key ? 'is-editing' : ''}>
                  <span className="analytics-row-name">
                    <b>{rule.groupName || 'Усі групи'} · {rule.producerName || 'усі виробники'}</b>
                    <small>
                      {rule.purchaseFrom > 0 ? `закупка від ${euro(rule.purchaseFrom)}` : 'будь-яка закупка'}
                      {rule.comment ? ` · ${rule.comment}` : ''}
                    </small>
                  </span>
                  <span className="pricing-rule-value">
                    <b>+{percent(rule.markupPercent)}</b>
                    {rule.minMarkup > 0 && <small>не менше {euro(rule.minMarkup)}</small>}
                  </span>
                  {confirmDelete === key ? (
                    <span className="pricing-rule-actions">
                      <button type="button" className="pricing-danger" disabled={saving} onClick={() => remove(rule)}>Видалити</button>
                      <button type="button" className="admin-overview-small-button" onClick={() => setConfirmDelete(null)}>Ні</button>
                    </span>
                  ) : (
                    <span className="pricing-rule-actions">
                      <button type="button" className="pricing-icon" aria-label="Змінити правило" title="Змінити"
                        onClick={() => {
                          setEditing(key);
                          setFormError(null);
                          setForm({ groupCode: rule.groupCode, producerId: rule.producerId, purchaseFrom: String(rule.purchaseFrom), markupPercent: String(rule.markupPercent), minMarkup: String(rule.minMarkup), comment: rule.comment });
                        }}><Pencil size={14} /></button>
                      <button type="button" className="pricing-icon" aria-label="Видалити правило" title="Видалити" onClick={() => setConfirmDelete(key)}><Trash2 size={14} /></button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>

          <form className="pricing-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <h4>{editing ? 'Змінити правило' : 'Нове правило'}</h4>
            <label>
              <span>Група</span>
              <select value={form.groupCode} onChange={(e) => setForm({ ...form, groupCode: e.target.value })}>
                <option value="">Усі групи</option>
                {groupList.map((group) => <option key={group.code} value={group.code}>{group.label}</option>)}
              </select>
            </label>
            <label>
              <span>Виробник</span>
              <select value={form.producerId} onChange={(e) => setForm({ ...form, producerId: e.target.value })}>
                <option value="">Усі виробники</option>
                {producerList.map((producer) => <option key={producer.id} value={producer.id}>{producer.name}</option>)}
              </select>
            </label>
            <label>
              <span>Закупка від, €</span>
              <input inputMode="decimal" value={form.purchaseFrom} onChange={(e) => setForm({ ...form, purchaseFrom: e.target.value })} />
            </label>
            <label>
              <span>Націнка, %</span>
              <input inputMode="decimal" required placeholder="35" value={form.markupPercent} onChange={(e) => setForm({ ...form, markupPercent: e.target.value })} />
            </label>
            <label>
              <span>Мін. націнка, €</span>
              <input inputMode="decimal" value={form.minMarkup} onChange={(e) => setForm({ ...form, minMarkup: e.target.value })} />
            </label>
            <label className="is-wide">
              <span>Коментар</span>
              <input maxLength={150} placeholder="Необов'язково" value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} />
            </label>
            {formError && <p role="alert" className="pricing-form-error">{formError}</p>}
            <div className="pricing-form-actions">
              {editing && <button type="button" className="admin-overview-small-button" onClick={() => { setEditing(null); setForm(EMPTY_FORM); setFormError(null); }}>Скасувати</button>}
              <button type="submit" className="pricing-primary" disabled={saving}>
                {saving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
                {editing ? 'Зберегти правило' : 'Додати правило'}
              </button>
            </div>
          </form>
        </section>
      )}
      {items && items.length > 0 && <RepricePanel groups={groupList} producers={producerList} />}
    </div>
  );
}

function RepricePanel({ groups, producers }: { groups: Array<{ code: string; label: string; name: string }>; producers: Producer[] }) {
  const [groupCode, setGroupCode] = useState('');
  const [producerId, setProducerId] = useState('');
  const [allowDecrease, setAllowDecrease] = useState(false);
  const [report, setReport] = useState<RepriceReport | null>(null);
  const [state, setState] = useState<'idle' | 'preview' | 'confirm' | 'applying'>('idle');
  const [error, setError] = useState<string | null>(null);

  const scopeLabel = [groups.find((g) => g.code === groupCode)?.name, producers.find((p) => p.id === producerId)?.name].filter(Boolean).join(' · ') || 'Увесь каталог';
  const run = async (apply: boolean) => {
    setError(null);
    setState(apply ? 'applying' : 'preview');
    try {
      const result = await adminJson<RepriceReport>('/api/admin/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'reprice', apply, groupCode, producerId, allowDecrease, limit: 300, scopeLabel }),
      });
      setReport(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Помилка розрахунку');
    } finally {
      setState('idle');
    }
  };
  const changes = report ? report.summary.increase + report.summary.decrease : 0;

  return (
    <section className="admin-overview-section" aria-label="Перерахунок цін">
      <div className="admin-overview-section-heading"><h3>Перерахувати ціни за правилами</h3></div>
      <div className="pricing-form is-inline">
        <label>
          <span>Група</span>
          <select value={groupCode} onChange={(e) => { setGroupCode(e.target.value); setReport(null); }}>
            <option value="">Усі групи</option>
            {groups.map((group) => <option key={group.code} value={group.code}>{group.label}</option>)}
          </select>
        </label>
        <label>
          <span>Виробник</span>
          <select value={producerId} onChange={(e) => { setProducerId(e.target.value); setReport(null); }}>
            <option value="">Усі виробники</option>
            {producers.map((producer) => <option key={producer.id} value={producer.id}>{producer.name}</option>)}
          </select>
        </label>
        <label className="pricing-check">
          <input type="checkbox" checked={allowDecrease} onChange={(e) => { setAllowDecrease(e.target.checked); setReport(null); }} />
          <span>Дозволити знижувати ціни</span>
        </label>
        <div className="pricing-form-actions">
          <button type="button" className="admin-overview-small-button" disabled={state === 'preview' || state === 'applying'} onClick={() => run(false)}>
            {state === 'preview' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
            Попередній перегляд
          </button>
        </div>
      </div>
      <p className="analytics-note">Перегляд нічого не змінює. Акційні ціни не чіпаються; товари без закупівельної ціни пропускаються.</p>
      {error && <Notice error={error} />}
      {report && (
        <div className="pricing-stack">
          <div className="pricing-buckets">
            <div><span>Перевірено</span><b>{count(report.summary.checked)}</b><small>без правила {count(report.summary.withoutRule)}</small></div>
            <div><span>Подорожчає</span><b className="pricing-up">{count(report.summary.increase)}</b><small>без змін {count(report.summary.unchanged)}</small></div>
            <div><span>Подешевшає</span><b className="pricing-down">{count(report.summary.decrease)}</b><small>{report.summary.skippedDecrease ? `пропущено ${count(report.summary.skippedDecrease)}` : ' '}</small></div>
          </div>
          {report.applied && (
            <p className={`pricing-notice ${report.summary.errors ? '' : 'is-success'}`} role="status">
              <Check size={15} aria-hidden="true" />
              <span>Записано {count(report.summary.written)} цін{report.summary.errors ? `, помилок ${report.summary.errors}` : ''}. Сайт покаже нові ціни за кілька хвилин; кожна зміна є в «Історії цін».</span>
            </p>
          )}
          {report.writeErrors.length > 0 && (
            <ul className="pricing-errors">{report.writeErrors.map((item) => <li key={item.code}><b>{item.code}</b> {item.message}</li>)}</ul>
          )}
          {report.promoConflicts.length > 0 && (
            <p className="pricing-notice">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>У {report.promoConflicts.length} товарів акційна ціна стане не нижчою за звичайну: {report.promoConflicts.slice(0, 6).map((item) => item.article).join(', ')}{report.promoConflicts.length > 6 ? '…' : ''}. Перегляньте акції.</span>
            </p>
          )}
          {!report.applied && changes > 0 && (
            state === 'confirm' || state === 'applying' ? (
              <div className="pricing-confirm" role="alertdialog" aria-label="Підтвердження">
                <span>Записати {count(changes)} нових цін ({scopeLabel}) в 1С?</span>
                <button type="button" className="pricing-primary" disabled={state === 'applying'} onClick={() => run(true)}>
                  {state === 'applying' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} Так, записати
                </button>
                <button type="button" className="admin-overview-small-button" disabled={state === 'applying'} onClick={() => setState('idle')}>Ні</button>
              </div>
            ) : (
              <button type="button" className="pricing-primary" onClick={() => setState('confirm')}>
                Застосувати {count(changes)} змін <ArrowRight size={14} aria-hidden="true" />
              </button>
            )
          )}
          <ul className="pricing-rows">
            {report.items.map((item) => (
              <li key={item.code}>
                <span className="analytics-row-name">
                  <a href={productHref(item.code)} target="_blank" rel="noreferrer"><b>{item.name}</b></a>
                  <small>{item.article} · закупка {euro(item.purchase)} · {item.rule}</small>
                </span>
                <span className="analytics-row-value">
                  <b>{euro(item.current)} → {euro(item.next)}</b>
                  <small className={item.next > item.current ? 'pricing-up' : 'pricing-down'}>
                    {item.changePercent > 0 ? '+' : ''}{percent(item.changePercent)}{item.written ? ' · записано' : ''}
                  </small>
                </span>
              </li>
            ))}
          </ul>
          {changes > report.items.length && <p className="analytics-note">У списку перші {report.items.length} змін; застосуються всі {count(changes)}.</p>}
        </div>
      )}
    </section>
  );
}

/* ---------------- Price history ---------------- */

type HistoryReport = {
  from: string; article: string;
  bySource: Array<{ source: string; count: number }>;
  items: Array<{ date: string; article: string; code: string; price: number; purchase: number; promo: number; previousPrice: number; previousPurchase: number; previousPromo: number; source: string; user: string }>;
};

function Change({ label, before, after }: { label: string; before: number; after: number }) {
  if (before === after) return null;
  return (
    <span className="pricing-change">
      {label} {before ? euro(before) : '—'} → <b className={after > before ? 'pricing-up' : 'pricing-down'}>{after ? euro(after) : '—'}</b>
    </span>
  );
}

function HistoryView() {
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState('');
  const param = applied ? (/^\d{2}-\d{5,}$|^\d{6,}$/.test(applied) ? `&code=${encodeURIComponent(applied)}` : `&article=${encodeURIComponent(applied)}`) : '';
  const { data, error, loading } = useReport<HistoryReport>(`/api/admin/pricing?view=history&limit=200${param}`);
  return (
    <div className="pricing-stack">
      <form className="pricing-search" onSubmit={(event) => { event.preventDefault(); setApplied(query.trim()); }}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Артикул або код товару (порожньо — усі зміни за 30 днів)" aria-label="Артикул або код товару" />
        <button type="submit" className="admin-overview-small-button"><History size={14} aria-hidden="true" /> Показати</button>
      </form>
      {error && <Notice error={error} />}
      {loading && !data && <Loading label="Завантажуємо історію…" />}
      {data && (
        <>
          {data.bySource.length > 0 && (
            <p className="pricing-sources">
              {data.bySource.map((item) => <span key={item.source}>{item.source} <b>{item.count}</b></span>)}
            </p>
          )}
          <ul className="pricing-rows">
            {data.items.map((item, index) => (
              <li key={`${item.date}-${item.article}-${index}`}>
                <span className="analytics-row-name">
                  {item.code ? <a href={productHref(item.code)} target="_blank" rel="noreferrer"><b>{item.article}</b></a> : <b>{item.article}</b>}
                  <span className="pricing-changes">
                    <Change label="ціна" before={item.previousPrice} after={item.price} />
                    <Change label="закупка" before={item.previousPurchase} after={item.purchase} />
                    <Change label="акція" before={item.previousPromo} after={item.promo} />
                  </span>
                </span>
                <span className="analytics-row-value">
                  <b>{new Date(item.date).toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</b>
                  <small>{item.source}{item.user ? ` · ${item.user}` : ''}</small>
                </span>
              </li>
            ))}
          </ul>
          {data.items.length === 0 && (
            <p className="analytics-note">
              {applied ? 'Для цього товару змін ціни ще не записано.' : 'За 30 днів змін ціни не записано.'} Історія ведеться з 2 грудня 2026.
            </p>
          )}
          <p className="analytics-note"><ExternalLink size={12} className="inline" aria-hidden="true" /> Записуються зміни ціни з сайту (редактор товару) і перерахунки за правилами. Ручні зміни в програмі 1С сюди не потрапляють.</p>
        </>
      )}
    </div>
  );
}
