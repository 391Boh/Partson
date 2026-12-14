"use client";

import { useEffect, useRef, useState } from "react";
import { subscribeUserProfile } from "app/lib/user-profile-store";
import {
  MapPin, Package, Navigation, Check, ChevronDown,
  Loader2, CheckCircle2, AlertCircle, Pencil, X,
} from "lucide-react";
import Image from "next/image";
import { useFirebaseAuthState } from "app/lib/firebase-auth-state";

interface CityOrWarehouse { Description: string; Ref: string }
type DeliveryMethodType = "Нова Пошта" | "Доставка у Львові" | "Самовивіз" | "";

interface SavedDelivery {
  deliveryMethod: DeliveryMethodType;
  deliveryCity: CityOrWarehouse | null;
  deliveryWarehouse: CityOrWarehouse | null;
  deliveryLvivStreet: string | null;
}

const isLocation = (value: unknown): value is CityOrWarehouse =>
  !!value && typeof value === "object" && "Ref" in value && typeof value.Ref === "string" &&
  "Description" in value && typeof value.Description === "string";

export default function PartnershipDeliveryClient() {
  const { ready, user } = useFirebaseAuthState();
  if (!ready) return <DeliverySkeleton />;
  return user ? <DeliverySettings key={user.uid} uid={user.uid} /> : null;
}

function DeliverySkeleton() {
  return (
    <div className="p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <div className="h-9 w-9 animate-pulse rounded-[10px] bg-sky-100/60" />
        <div className="flex-1 space-y-2">
          <div className="h-3 w-36 animate-pulse rounded-full bg-sky-100/60" />
          <div className="h-2 w-52 animate-pulse rounded-full bg-sky-100/40" />
        </div>
      </div>
    </div>
  );
}

function DeliverySettings({ uid }: { uid: string }) {
  /* saved state */
  const [saved, setSaved] = useState<SavedDelivery | null>(null);
  const [loading, setLoading] = useState(true);

  /* form state */
  const [editing, setEditing] = useState(false);
  const [method, setMethod] = useState<DeliveryMethodType>("");
  const [cities, setCities] = useState<CityOrWarehouse[]>([]);
  const [cityInput, setCityInput] = useState("");
  const [selectedCity, setSelectedCity] = useState<CityOrWarehouse | null>(null);
  const [warehouses, setWarehouses] = useState<CityOrWarehouse[]>([]);
  const [warehouseInput, setWarehouseInput] = useState("");
  const [selectedWarehouse, setSelectedWarehouse] = useState<CityOrWarehouse | null>(null);
  const [lvivStreet, setLvivStreet] = useState("");
  const [lvivStreets, setLvivStreets] = useState<string[]>([]);
  const [selectedLvivStreet, setSelectedLvivStreet] = useState<string | null>(null);

  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "ok" | "err">("idle");

  const [profileError, setProfileError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [lookupError, setLookupError] = useState("");
  const [lookupRetry, setLookupRetry] = useState(0);

  // Share the account's listener. Keying by uid also clears drafts on logout.
  useEffect(() => subscribeUserProfile(uid, data => {
    const method = data?.deliveryMethod;
    setSaved({
      deliveryMethod: method === "Нова Пошта" || method === "Доставка у Львові" || method === "Самовивіз" ? method : "",
      deliveryCity: isLocation(data?.deliveryCity) ? data.deliveryCity : null,
      deliveryWarehouse: isLocation(data?.deliveryWarehouse) ? data.deliveryWarehouse : null,
      deliveryLvivStreet: typeof data?.deliveryLvivStreet === "string" ? data.deliveryLvivStreet : null,
    });
    setLoading(false);
    setProfileError(false);
  }, () => {
    setProfileError(true);
    setLoading(false);
  }), [uid, retry]);

  useEffect(() => {
    if (saveStatus !== "ok") return;
    const timer = window.setTimeout(() => { setEditing(false); setSaveStatus("idle"); }, 1200);
    return () => window.clearTimeout(timer);
  }, [saveStatus]);

  /* open edit — prefill from saved */
  const openEdit = () => {
    if (saved) {
      setMethod(saved.deliveryMethod);
      setSelectedCity(saved.deliveryCity);
      setCityInput(saved.deliveryCity?.Description ?? "");
      setSelectedWarehouse(saved.deliveryWarehouse);
      setWarehouseInput(saved.deliveryWarehouse?.Description ?? "");
      setSelectedLvivStreet(saved.deliveryLvivStreet);
      setLvivStreet(saved.deliveryLvivStreet ?? "");
    }
    setEditing(true);
    setSaveStatus("idle");
  };

  const lookupActive = editing && saveStatus !== "ok";
  // Only the active field should issue requests. Abort on edits, tab changes
  // and close so a late response cannot replace a newer address list.
  useEffect(() => {
    setLookupError("");
    setCities([]);
    setWarehouses([]);
    setLvivStreets([]);
    if (!lookupActive) return;
    const street = lvivStreet.trim();
    const city = cityInput.trim();
    const lviv = method === "Доставка у Львові";
    if (lviv ? selectedLvivStreet || street.length < 2
      : method !== "Нова Пошта" || (!selectedCity && !city)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const lookup = async () => {
      const response = lviv
        ? await fetch(`/api/photon/streets?street=${encodeURIComponent(street)}`, { signal })
        : await fetch("/api/novaposhta", {
            method: "POST", signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              modelName: "Address",
              calledMethod: selectedCity ? "getWarehouses" : "getCities",
              methodProperties: selectedCity ? { CityRef: selectedCity.Ref } : { FindByString: city, Limit: 20 },
            }),
          });
      if (!response.ok) throw new Error("Address lookup failed");
      const result = await response.json();
      if (signal.aborted) return;
      if (lviv && Array.isArray(result)) {
        setLvivStreets(result.filter(s => typeof s === "string" && s.toLowerCase().includes(street.toLowerCase())));
      } else if (!lviv && result?.success !== false && Array.isArray(result?.data)) {
        const locations = result.data.filter(isLocation);
        if (selectedCity) setWarehouses(locations);
        else setCities(locations);
      } else throw new Error("Invalid address response");
    };
    const timer = window.setTimeout(() => {
      void lookup().catch(() => {
        if (!signal.aborted) setLookupError("Не вдалося завантажити адреси.");
      });
    }, lviv ? 380 : selectedCity ? 0 : 150);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [lookupActive, method, cityInput, selectedCity, lvivStreet, selectedLvivStreet, lookupRetry]);

  const handleMethodChange = (m: DeliveryMethodType) => {
    setMethod(m);
    setSelectedCity(null); setCityInput(""); setCities([]);
    setSelectedWarehouse(null); setWarehouseInput(""); setWarehouses([]);
    setSelectedLvivStreet(null); setLvivStreet(""); setLvivStreets([]);
  };

  const filteredCities = cityInput
    ? cities.filter(c => c.Description.replace(/\(.*?\)/g, "").toLowerCase().includes(cityInput.toLowerCase())).slice(0, 8)
    : [];
  const filteredWarehouses = warehouseInput
    ? warehouses.filter(w => w.Description.toLowerCase().includes(warehouseInput.toLowerCase())).slice(0, 8)
    : [];

  const canSave =
    (method === "Нова Пошта" && selectedCity && selectedWarehouse) ||
    (method === "Доставка у Львові" && selectedLvivStreet) ||
    method === "Самовивіз";

  const handleSave = async () => {
    if (!canSave || saveStatus === "saving" || saveStatus === "ok") return;
    setSaveStatus("saving");
    try {
      const payload: Record<string, unknown> = { deliveryMethod: method };
      if (method === "Нова Пошта") {
        payload.deliveryCity = selectedCity;
        payload.deliveryWarehouse = selectedWarehouse;
        payload.deliveryLvivStreet = null;
      } else if (method === "Доставка у Львові") {
        payload.deliveryLvivStreet = selectedLvivStreet;
        payload.deliveryCity = null;
        payload.deliveryWarehouse = null;
      } else {
        payload.deliveryCity = null;
        payload.deliveryWarehouse = null;
        payload.deliveryLvivStreet = null;
      }
      const [{ db }, { doc, setDoc }] = await Promise.all([
        import("app/lib/firebase-firestore"), import("firebase/firestore"),
      ]);
      await setDoc(doc(db, "users", uid), payload, { merge: true });
      setSaveStatus("ok");
    } catch {
      setSaveStatus("err");
    }
  };

  if (loading) return <DeliverySkeleton />;
  if (profileError && !editing) {
    return (
      <div className="p-5 sm:p-6" role="status">
        Не вдалося завантажити адресу доставки.{" "}
        <button type="button" className="underline" onClick={() => { setLoading(true); setRetry(n => n + 1); }}>
          Спробувати ще раз
        </button>
      </div>
    );
  }

  /* ── VIEW MODE (saved address) ── */
  if (!editing) {
    const hasSaved = saved?.deliveryMethod;
    return (
      <div className="p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">

          <div className="min-w-0">
            <p className="mb-2 text-[10.5px] font-bold uppercase tracking-[0.20em] text-sky-500/80">Збережена адреса доставки</p>

            {!hasSaved ? (
              <p className="text-[13px] font-medium text-slate-400">
                Налаштуйте зручну адресу — вона автоматично підставляється при оформленні замовлення
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {saved.deliveryMethod === "Нова Пошта" && (
                  <>
                    <Image src="/nova-poshta-logo.svg" alt="Nova Poshta" width={80} height={21} className="shrink-0" />
                    {saved.deliveryCity && (
                      <span className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-semibold text-slate-700">
                        <MapPin size={11} className="text-slate-400" />
                        {saved.deliveryCity.Description}
                      </span>
                    )}
                    {saved.deliveryWarehouse && (
                      <span className="flex items-center gap-1 rounded-lg border border-red-100 bg-red-50 px-2.5 py-1 text-[12px] font-semibold text-red-700">
                        <Package size={11} />
                        {saved.deliveryWarehouse.Description}
                      </span>
                    )}
                  </>
                )}
                {saved.deliveryMethod === "Доставка у Львові" && (
                  <>
                    <span className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[12px] font-bold text-emerald-700">
                      <Navigation size={11} />
                      Власна доставка по Львову
                    </span>
                    {saved.deliveryLvivStreet && (
                      <span className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-semibold text-slate-700">
                        <MapPin size={11} className="text-slate-400" />
                        {saved.deliveryLvivStreet}
                      </span>
                    )}
                  </>
                )}
                {saved.deliveryMethod === "Самовивіз" && (
                  <span className="flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[12px] font-bold text-sky-700">
                    <Package size={11} />
                    Самовивіз — вул. Перфецького, 8
                  </span>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={openEdit}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-[10px] border border-sky-200/70 bg-sky-50 px-3.5 py-2 text-[12px] font-bold text-sky-700 transition-colors hover:bg-sky-100"
          >
            <Pencil size={12} strokeWidth={2.2} />
            {hasSaved ? "Змінити" : "Налаштувати"}
          </button>

        </div>
      </div>
    );
  }

  /* ── EDIT MODE ── */
  return (
    <div className="p-5 sm:p-6">
      <div className="flex items-center justify-between mb-4">
        <p className="text-[10.5px] font-bold uppercase tracking-[0.20em] text-sky-500/80">
          Налаштування доставки
        </p>
        <button type="button" aria-label="Закрити налаштування доставки" disabled={saveStatus === "saving"} onClick={() => setEditing(false)} className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-400 transition-colors hover:text-slate-600">
          <X size={13} strokeWidth={2} />
        </button>
      </div>

      <fieldset className="min-w-0" disabled={saveStatus === "saving" || saveStatus === "ok"}>
      {/* method tabs */}
      <div className="mb-4 grid grid-cols-3 gap-2">
        {([
          { val: "Нова Пошта" as const, icon: null, np: true, label: "Нова Пошта" },
          { val: "Доставка у Львові" as const, np: false, icon: Navigation, label: "По Львову" },
          { val: "Самовивіз" as const, np: false, icon: Package, label: "Самовивіз" },
        ]).map(({ val, np, icon: Icon, label }) => {
          const active = method === val;
          return (
            <button
              key={val}
              type="button"
              onClick={() => handleMethodChange(val)}
              className={`flex flex-col items-center gap-1 rounded-[12px] border px-3 py-2.5 text-[11px] font-bold transition-all ${
                active
                  ? "border-sky-300/70 bg-sky-50 text-sky-700 shadow-[0_2px_8px_rgba(14,165,233,0.12)]"
                  : "border-slate-200/80 bg-white/60 text-slate-500 hover:border-sky-200 hover:text-sky-600"
              }`}
            >
              {np ? (
                <Image src="/nova-poshta-logo.svg" alt="Nova Poshta" width={44} height={12} className={active ? "opacity-100" : "opacity-50"} />
              ) : Icon ? (
                <Icon size={15} strokeWidth={1.8} />
              ) : null}
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* NP fields */}
      {method === "Нова Пошта" && (
        <div className="space-y-3">
          <CityField
            input={cityInput}
            onInput={v => { setCityInput(v); setSelectedCity(null); setSelectedWarehouse(null); setWarehouseInput(""); }}
            selected={selectedCity}
            options={filteredCities}
            onSelect={c => { setSelectedCity(c); setCityInput(c.Description); setSelectedWarehouse(null); setWarehouseInput(""); }}
            placeholder="Введіть місто..."
            label="Місто"
          />
          {selectedCity && (
            <CityField
              input={warehouseInput}
              onInput={v => { setWarehouseInput(v); setSelectedWarehouse(null); }}
              selected={selectedWarehouse}
              options={filteredWarehouses}
              onSelect={w => { setSelectedWarehouse(w); setWarehouseInput(w.Description); }}
              placeholder="Номер або адреса відділення..."
              label="Відділення / поштомат"
              icon={<Package size={13} className="text-slate-400" />}
            />
          )}
        </div>
      )}

      {/* Lviv courier */}
      {method === "Доставка у Львові" && (
        <div className="relative">
          <label className="mb-1 block text-[11px] font-semibold text-slate-500">Вулиця та номер будинку</label>
          <div className="relative">
            <Navigation size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={lvivStreet}
              onChange={e => { setLvivStreet(e.target.value); setSelectedLvivStreet(null); }}
              placeholder="вул. Шевченка, 10..."
              className="w-full rounded-[10px] border border-slate-200 bg-white py-2 pl-8 pr-3 text-[13px] text-slate-800 placeholder-slate-400 outline-none focus:border-sky-300 focus:ring-2 focus:ring-sky-100"
            />
          </div>
          {lvivStreets.length > 0 && !selectedLvivStreet && (
            <ul className="absolute z-20 mt-1 max-h-40 w-full overflow-y-auto rounded-[10px] border border-slate-200 bg-white shadow-lg">
              {lvivStreets.map(s => (
                <li key={s}>
                  <button type="button" onClick={() => { setSelectedLvivStreet(s); setLvivStreet(s); setLvivStreets([]); }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] text-slate-700 hover:bg-sky-50">
                    <MapPin size={11} className="shrink-0 text-slate-400" />
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* pickup info */}
      {method === "Самовивіз" && (
        <div className="flex items-center gap-2 rounded-[10px] border border-sky-100 bg-sky-50 px-3.5 py-2.5">
          <MapPin size={14} className="shrink-0 text-sky-500" />
          <div>
            <p className="text-[12.5px] font-bold text-sky-800">вул. Перфецького, 8, Львів</p>
            <p className="text-[11.5px] text-sky-600/70">Пн–Пт: 9:00–18:00 · Сб: 9:00–14:00</p>
          </div>
        </div>
      )}

      {lookupError && (
        <p role="status" className="mt-3 text-sm text-red-700">
          {lookupError}{" "}
          <button type="button" className="underline" onClick={() => setLookupRetry(n => n + 1)}>Спробувати ще раз</button>
        </p>
      )}

      </fieldset>

      {/* save */}
      <div className="mt-4 flex items-center justify-between">
        <button
          type="button"
          onClick={handleSave}
          disabled={!canSave || saveStatus === "saving" || saveStatus === "ok"}
          className={`inline-flex items-center gap-1.5 rounded-[10px] px-4 py-2 text-[12.5px] font-bold transition-all ${
            saveStatus === "ok"
              ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
              : saveStatus === "err"
              ? "border border-red-200 bg-red-50 text-red-700"
              : canSave
              ? "border border-sky-300/70 bg-sky-500 text-white hover:bg-sky-600"
              : "border border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed"
          }`}
        >
          {saveStatus === "saving" && <Loader2 size={13} className="animate-spin" />}
          {saveStatus === "ok" && <CheckCircle2 size={13} />}
          {saveStatus === "err" && <AlertCircle size={13} />}
          {saveStatus === "idle" && <Check size={13} strokeWidth={2.4} />}
          {saveStatus === "saving" ? "Збереження…" : saveStatus === "ok" ? "Збережено!" : saveStatus === "err" ? "Помилка" : "Зберегти"}
        </button>
        <p className="text-[11px] font-medium text-slate-400">
          Підставляється при оформленні замовлення
        </p>
      </div>
    </div>
  );
}

/* ── reusable dropdown field ── */
function CityField({
  input, onInput, selected, options, onSelect, placeholder, label, icon,
}: {
  input: string; onInput: (v: string) => void;
  selected: CityOrWarehouse | null;
  options: CityOrWarehouse[]; onSelect: (c: CityOrWarehouse) => void;
  placeholder: string; label: string; icon?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const handler = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div className="relative" ref={ref}>
      <label className="mb-1 block text-[11px] font-semibold text-slate-500">{label}</label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">
          {icon ?? <MapPin size={13} className="text-slate-400" />}
        </span>
        <input
          type="text"
          value={input}
          onChange={e => { onInput(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          placeholder={placeholder}
          className="w-full rounded-[10px] border border-slate-200 bg-white py-2 pl-8 pr-8 text-[13px] text-slate-800 placeholder-slate-400 outline-none focus:border-sky-300 focus:ring-2 focus:ring-sky-100"
        />
        <ChevronDown size={13} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
        {selected && (
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2">
            <Check size={13} className="text-emerald-500" />
          </span>
        )}
      </div>
      {open && options.length > 0 && (
        <ul className="absolute z-20 mt-1 max-h-44 w-full overflow-y-auto rounded-[10px] border border-slate-200 bg-white shadow-lg">
          {options.map(o => (
            <li key={o.Ref}>
              <button type="button"
                onClick={() => { onSelect(o); setOpen(false); }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] text-slate-700 hover:bg-sky-50">
                <MapPin size={11} className="shrink-0 text-slate-400" />
                <span className="truncate">{o.Description}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
