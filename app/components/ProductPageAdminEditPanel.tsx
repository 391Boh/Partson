"use client";

import ProductFitmentEditor from "./ProductFitmentEditor";

import { Check, ChevronDown, Package, PenSquare, Pencil, Settings2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { useProductQuantity } from "app/lib/use-product-quantity";
import { AdminStockStepper, type StockMovement } from "app/components/QuantityStepper";
import { getAdminIdToken } from "app/lib/get-admin-token";
import { loadPrivateProductPrice } from "app/lib/private-product-price-client";
import { belowCostKey, saveProductAdminFields, type ProductAdminEditFields } from "app/lib/product-admin-mutations";
import { invalidateCatalogClientCache } from "app/lib/catalog-client-cache";
import { notifyProductImageUpdated } from "app/lib/product-image-updates";
import { useProductPhotoEdit } from "app/lib/use-product-photo-edit";
import { prepareProductImage } from "app/lib/product-image-upload-client";
import type { ProductFullEditTarget } from "app/components/ProductFullEditModal";
import ProductImageUploadFields from "app/components/ProductImageUploadFields";

type FieldKey =
  | "name"
  | "article"
  | "producer"
  | "priceEuro"
  | "costPriceEuro"
  | "promoPriceEuro"
  | "group"
  | "subGroup"
  | "category";

export type ProductPageAdminEditPanelProps = {
  code: string;
  article: string;
  name: string;
  producer: string;
  priceEuro: number | null;
  costPriceEuro: number | null;
  group?: string;
  subGroup?: string;
  category?: string;
  quantity?: number;
  description?: string;
};

const fmt = (v: number | null) =>
  v != null && Number.isFinite(v) && v > 0
    ? v.toLocaleString("uk-UA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "—";

const DESCRIPTION_CACHE_PREFIX = "partson:v2:product-description:";
const PRODUCT_PRICE_CACHE_PREFIX = "partson:v4:product-page-price:";


const SECTIONS: {
  title: string;
  titleColor: string;
  fields: { key: FieldKey; label: string; isNum?: boolean }[];
}[] = [
  {
    title: "Реквізити",
    titleColor: "text-slate-400",
    fields: [
      { key: "name", label: "Назва" },
      { key: "article", label: "Артикул" },
      { key: "producer", label: "Виробник" },
    ],
  },
  {
    title: "Ціни",
    titleColor: "text-amber-500",
    fields: [
      { key: "priceEuro", label: "Продаж €", isNum: true },
      { key: "costPriceEuro", label: "Закуп €", isNum: true },
      { key: "promoPriceEuro", label: "Акція €", isNum: true },
    ],
  },
  {
    title: "Класифікація",
    titleColor: "text-teal-500",
    fields: [
      { key: "category", label: "Категорія" },
      { key: "group", label: "Група" },
      { key: "subGroup", label: "Підгрупа" },
    ],
  },
];

const clearDescriptionBrowserCache = () => {
  if (typeof window === "undefined") return;

  const clearStorage = (storage: Storage) => {
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (key?.startsWith(DESCRIPTION_CACHE_PREFIX)) {
        storage.removeItem(key);
      }
    }
  };

  try {
    clearStorage(window.sessionStorage);
  } catch {}

  try {
    clearStorage(window.localStorage);
  } catch {}
};

const clearProductPriceBrowserCache = () => {
  if (typeof window === "undefined") return;

  const clearStorage = (storage: Storage) => {
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (key?.startsWith(PRODUCT_PRICE_CACHE_PREFIX)) {
        storage.removeItem(key);
      }
    }
  };

  try {
    clearStorage(window.sessionStorage);
  } catch {}

  try {
    clearStorage(window.localStorage);
  } catch {}
};



export default function ProductPageAdminEditPanel({
  code,
  article: initialArticle,
  name: initialName,
  producer: initialProducer,
  priceEuro: initialPrice,
  costPriceEuro: initialCost,
  group: initialGroup = "",
  subGroup: initialSubGroup = "",
  category: initialCategory = "",
  quantity: initialQuantity = 0,
  description: initialDescription = "",
}: ProductPageAdminEditPanelProps) {
  const router = useRouter();
  // router.refresh() + a delayed second refresh used to live here, trying to
  // out-wait a race between revalidateTag/revalidatePath actually landing
  // server-side and the very next router.refresh() picking it up (see the
  // longer note on this in app/product/[code]/page.tsx above
  // getResolvedProductRouteDataCached) — admins saw the edit panel update
  // but the rest of the page (title, price, structured data) keep showing
  // the pre-edit value, and a guessed 400ms delay didn't always win that
  // race either. product-edit-overrides.ts now makes this moot: the product
  // page merges 1C's just-confirmed value on top of whatever the cache
  // still says on every real invocation of that route, so the only thing
  // actually required here is a genuine new request — no amount of
  // router.refresh() timing matters once that happens. A hard reload always
  // gets one, unlike router.refresh() which can still be served from the
  // browser's own Router Cache for this route in some Next.js/Turbopack
  // timing windows.
  const refreshPage = () => {
    window.location.reload();
  };
  const [isAdmin, setIsAdmin] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // The sheet floats over the page; Escape folds it back into the bar.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);
  const [editing, setEditing] = useState<FieldKey | null>(null);
  const [values, setValues] = useState({
    name: initialName,
    article: initialArticle,
    producer: initialProducer,
    priceEuro: initialPrice,
    costPriceEuro: initialCost,
    // Unlike the other price fields, not seeded from a server-passed prop:
    // promo price is deliberately excluded from CatalogProduct/the shared
    // product payload (see PROMO_PRICE_FIELDS in catalog-server.ts) since
    // this page is ISR-cached and shared across every viewer, admin or not.
    // Populated after mount, only once isAdmin is confirmed — see the
    // dedicated effect below.
    promoPriceEuro: null as number | null,
    group: initialGroup,
    subGroup: initialSubGroup,
    category: initialCategory,
  });
  const [editVal, setEditVal] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedField, setSavedField] = useState<FieldKey | null>(null);

  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [activeSug, setActiveSug] = useState(-1);
  const suggestAbort = useRef<AbortController | null>(null);

  const [metaSugg, setMetaSugg] = useState<string[]>([]);
  const [metaActive, setMetaActive] = useState(-1);
  const metaAbort = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [metaGroupEdit, setMetaGroupEdit] = useState("");
  const [metaGroupSugg, setMetaGroupSugg] = useState<string[]>([]);
  const [metaGroupActive, setMetaGroupActive] = useState(-1);
  const metaGroupAbort = useRef<AbortController | null>(null);
  const metaGroupInputRef = useRef<HTMLInputElement>(null);

  const [metaSubGroupEdit, setMetaSubGroupEdit] = useState("");
  const [metaSubGroupSugg, setMetaSubGroupSugg] = useState<string[]>([]);
  const [metaSubGroupActive, setMetaSubGroupActive] = useState(-1);
  const metaSubGroupAbort = useRef<AbortController | null>(null);
  const metaSubGroupInputRef = useRef<HTMLInputElement>(null);

  const [quantity, setQuantity] = useProductQuantity(code, initialQuantity);
  const [qtySavedType, setQtySavedType] = useState<"receipt" | "sale" | null>(null);

  const qtySubmitLock = useRef(false);
  // Sell price 1C refused as below the purchase price and the admin was asked about.
  const belowCostAsked = useRef<string | null>(null);
  // A change 1C reported as conflicting with someone else's edit; saving the
  // same value again overwrites (no `expected` is sent).
  const conflictAsked = useRef<string | null>(null);
  // The stock counter appears only after "Змінити залишок", so the page
  // doesn't show it next to the purchase panel's own counter all the time.
  const [stockEditing, setStockEditing] = useState(false);

  const [descVal, setDescVal] = useState(initialDescription);
  const [fitmentValid, setFitmentValid] = useState(true);
  const [descEditing, setDescEditing] = useState(false);
  const [descSaving, setDescSaving] = useState(false);
  const [descError, setDescError] = useState<string | null>(null);
  const [descSaved, setDescSaved] = useState(false);

  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageUploadName, setImageUploadName] = useState("");
  const [imageUploadSize, setImageUploadSize] = useState(0);
  const [imageProcessing, setImageProcessing] = useState(false);
  const [imageUploading, setImageUploading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageUploaded, setImageUploaded] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [galleryFile, setGalleryFile] = useState<File | null>(null);
  const [galleryPreview, setGalleryPreview] = useState<string | null>(null);
  const [galleryUploadSize, setGalleryUploadSize] = useState(0);
  const [galleryProcessing, setGalleryProcessing] = useState(false);
  const [galleryUploading, setGalleryUploading] = useState(false);
  const [galleryError, setGalleryError] = useState<string | null>(null);
  const [galleryUploaded, setGalleryUploaded] = useState(false);
  const galleryFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const checkStoredAdminFlag = () => {
      try {
        const uid = localStorage.getItem("user_id");
        if (uid && localStorage.getItem(`partson:isAdmin:${uid}`) === "1") {
          setIsAdmin(true);
          return true;
        }
      } catch {}
      return false;
    };

    const alreadyAdmin = checkStoredAdminFlag();

    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ isAdmin: boolean }>).detail;
      setIsAdmin(Boolean(detail?.isAdmin));
    };
    window.addEventListener("partson:adminStateChange", handler);

    // This panel is dynamically imported (ssr:false via ProductPageAdminEditGate),
    // which usually delays its mount past LayoutHost's async admin-role check
    // (Firestore role lookup + /api/is-admin) — but on a slow connection it can
    // still mount first and miss both the stored flag and the one-shot event.
    // Poll briefly as a fallback (same fix as ProductGallery.tsx / ProducerInlineEdit.tsx).
    const retryTimers = alreadyAdmin
      ? []
      : [400, 1000, 2000, 4000].map((delay) => window.setTimeout(checkStoredAdminFlag, delay));

    return () => {
      window.removeEventListener("partson:adminStateChange", handler);
      retryTimers.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  // /api/product-price's "partner" detail tier also accepts an admin token
  // (see its own route.ts) — reuse it here instead of adding a dedicated
  // endpoint just to read one field.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;

    (async () => {
      try {
        const data = await loadPrivateProductPrice([code, values.article]);
        if (!data || cancelled) return;
        setValues((prev) => ({
          ...prev,
          promoPriceEuro:
            typeof data.promoPriceEuro === "number" && Number.isFinite(data.promoPriceEuro)
              ? data.promoPriceEuro
              : null,
        }));
      } catch {
        // Leave promoPriceEuro at null — admin can still type a new value.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAdmin, code, values.article]);

  // ProductDescriptionClientCard (the read-only description shown to every
  // visitor) fetches its own live copy from this same endpoint because the
  // SSR `description` prop can be up to an hour stale under this page's ISR
  // cache — see that component's own comment. This panel's descVal was only
  // ever seeded from that same stale prop, so the full-edit modal (and the
  // inline description editor) could show/save over a description that was
  // already out of date, undoing whatever a more recent edit — including
  // one made through 1C directly — had set. Public endpoint, no admin
  // token needed, same as ProductDescriptionClientCard's own call.
  useEffect(() => {
    if (!isAdmin || descEditing) return;
    let cancelled = false;

    (async () => {
      const params = new URLSearchParams();
      // Code first, like every other description lookup (unique per product).
      if (code) params.append("lookup", code);
      if (values.article) params.append("lookup", values.article);
      if (!params.has("lookup")) return;

      try {
        const res = await fetch(`/api/product-description?${params.toString()}`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { description?: string | null };
        if (cancelled) return;
        if (typeof data.description === "string" && data.description.trim()) {
          setDescVal(data.description.trim());
        }
      } catch {
        // Leave descVal at its SSR-seeded value — admin can still edit it.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAdmin, code, values.article, descEditing]);

  useEffect(() => {
    if (editing) setTimeout(() => inputRef.current?.focus(), 0);
  }, [editing]);

  const fetchSuggestions = (q: string) => {
    suggestAbort.current?.abort();
    const ctrl = new AbortController();
    suggestAbort.current = ctrl;
    fetch(`/api/producers-suggest?q=${encodeURIComponent(q)}`, { signal: ctrl.signal })
      .then((r) => r.json() as Promise<{ suggestions?: string[] }>)
      .then((d) => { setSuggestions(d.suggestions ?? []); setActiveSug(-1); })
      .catch(() => {});
  };

  const fetchMetaSugg = (type: "category" | "group" | "subGroup", q: string, parent?: string) => {
    metaAbort.current?.abort();
    const ctrl = new AbortController();
    metaAbort.current = ctrl;
    const params = new URLSearchParams({ type });
    if (q.trim()) params.set("q", q);
    if (parent?.trim()) params.set("parent", parent);
    fetch(`/api/catalog-meta-suggest?${params.toString()}`, { signal: ctrl.signal })
      .then((r) => r.json() as Promise<{ suggestions?: string[] }>)
      .then((d) => { setMetaSugg(d.suggestions ?? []); setMetaActive(-1); })
      .catch(() => {});
  };

  const fetchMetaGroupSugg = (q: string, parent?: string) => {
    metaGroupAbort.current?.abort();
    const ctrl = new AbortController();
    metaGroupAbort.current = ctrl;
    const params = new URLSearchParams({ type: "group" });
    if (q.trim()) params.set("q", q);
    if (parent?.trim()) params.set("parent", parent);
    fetch(`/api/catalog-meta-suggest?${params.toString()}`, { signal: ctrl.signal })
      .then((r) => r.json() as Promise<{ suggestions?: string[] }>)
      .then((d) => { setMetaGroupSugg(d.suggestions ?? []); setMetaGroupActive(-1); })
      .catch(() => {});
  };

  const fetchMetaSubGroupSugg = (q: string, parent?: string) => {
    metaSubGroupAbort.current?.abort();
    const ctrl = new AbortController();
    metaSubGroupAbort.current = ctrl;
    const params = new URLSearchParams({ type: "subGroup" });
    if (q.trim()) params.set("q", q);
    if (parent?.trim()) params.set("parent", parent);
    fetch(`/api/catalog-meta-suggest?${params.toString()}`, { signal: ctrl.signal })
      .then((r) => r.json() as Promise<{ suggestions?: string[] }>)
      .then((d) => { setMetaSubGroupSugg(d.suggestions ?? []); setMetaSubGroupActive(-1); })
      .catch(() => {});
  };

  // Debounced wrappers for typing — the *Now versions above stay undebounced
  // for onFocus/select actions, which are single deliberate triggers.
  const suggestDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchSuggestionsDebounced = (q: string) => {
    if (suggestDebounceRef.current) clearTimeout(suggestDebounceRef.current);
    suggestDebounceRef.current = setTimeout(() => fetchSuggestions(q), 200);
  };

  const metaDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchMetaSuggDebounced = (type: "category" | "group" | "subGroup", q: string, parent?: string) => {
    if (metaDebounceRef.current) clearTimeout(metaDebounceRef.current);
    metaDebounceRef.current = setTimeout(() => fetchMetaSugg(type, q, parent), 200);
  };

  const metaGroupDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchMetaGroupSuggDebounced = (q: string, parent?: string) => {
    if (metaGroupDebounceRef.current) clearTimeout(metaGroupDebounceRef.current);
    metaGroupDebounceRef.current = setTimeout(() => fetchMetaGroupSugg(q, parent), 200);
  };

  const metaSubGroupDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchMetaSubGroupSuggDebounced = (q: string, parent?: string) => {
    if (metaSubGroupDebounceRef.current) clearTimeout(metaSubGroupDebounceRef.current);
    metaSubGroupDebounceRef.current = setTimeout(() => fetchMetaSubGroupSugg(q, parent), 200);
  };

  const openEdit = (field: FieldKey) => {
    if (field === "category" || field === "group" || field === "subGroup") {
      setEditVal(values.category);
      setMetaGroupEdit(values.group);
      setMetaSubGroupEdit(values.subGroup);
      setEditing("category");
      setError(null);
      setMetaSugg([]); setMetaActive(-1);
      setMetaGroupSugg([]); setMetaGroupActive(-1);
      setMetaSubGroupSugg([]); setMetaSubGroupActive(-1);
      fetchMetaSugg("category", values.category);
      fetchMetaGroupSugg(values.group, values.category);
      fetchMetaSubGroupSugg(values.subGroup, values.group);
      return;
    }
    const cur = values[field];
    const curStr = cur != null && cur !== "" ? String(cur) : "";
    setEditVal(curStr);
    setEditing(field);
    setError(null);
    setSuggestions([]); setActiveSug(-1);
    setMetaSugg([]); setMetaActive(-1);
    if (field === "producer") fetchSuggestions(curStr);
  };

  const closeEdit = () => {
    setEditing(null);
    setSuggestions([]); setActiveSug(-1);
    setMetaSugg([]); setMetaActive(-1);
    setMetaGroupSugg([]); setMetaGroupActive(-1);
    setMetaSubGroupSugg([]); setMetaSubGroupActive(-1);
    setError(null);
  };

  const getToken = getAdminIdToken;

  const save = async (overrideVal?: string) => {
    if (!editing) return;
    const raw = (overrideVal ?? editVal).trim();
    const isMeta = editing === "category";
    if (!raw && !isMeta) return;

    const token = await getToken();
    if (!token) { setError("Не авторизовано"); return; }

    const fields: ProductAdminEditFields = {};
    if (editing === "name") fields.name = raw;
    else if (editing === "article") fields.catalogNumber = raw;
    else if (editing === "producer") fields.producer = raw;
    else if (editing === "category") {
      fields.category = raw;
      fields.group = metaGroupEdit.trim();
      fields.subGroup = metaSubGroupEdit.trim();
    } else if (editing === "priceEuro") {
      const n = Number(raw.replace(",", "."));
      if (!Number.isFinite(n) || n < 0) { setError("Невірне число"); return; }
      fields.priceEuro = n;
    } else if (editing === "costPriceEuro") {
      const n = Number(raw.replace(",", "."));
      if (!Number.isFinite(n) || n < 0) { setError("Невірне число"); return; }
      fields.costPriceEuro = n;
    } else if (editing === "promoPriceEuro") {
      const n = Number(raw.replace(",", "."));
      if (!Number.isFinite(n) || n < 0) { setError("Невірне число"); return; }
      // A promo shows only below the sale price (ProductCard/purchase panel).
      if (n > 0 && !(typeof values.priceEuro === "number" && values.priceEuro > 0)) { setError("Спочатку задайте ціну продажу"); return; }
      if (n > 0 && n >= (values.priceEuro as number)) { setError("Акційна ціна має бути нижчою за ціну продажу"); return; }
      // 0 removes the promo. 1C's edit writes Акція on its own and echoes
      // the stored value back, which product-update confirms.
      fields.promoPriceEuro = n;
    }

    setSaving(true);
    setError(null);
    try {
      const priceKey = belowCostKey(fields);
      const changeKey = JSON.stringify(fields);
      if (priceKey && belowCostAsked.current === priceKey) fields.allowBelowCost = true;
      if (conflictAsked.current !== changeKey) {
        // The value this panel showed, so a change made meanwhile (another
        // admin, 1C itself) is not silently overwritten.
        if (fields.name !== undefined) fields.expected = { name: values.name };
        else if (fields.catalogNumber !== undefined) fields.expected = { article: values.article };
        else if (fields.producer !== undefined) fields.expected = { producer: values.producer };
        else if (fields.priceEuro !== undefined) fields.expected = { priceEuro: values.priceEuro ?? null };
        else if (fields.costPriceEuro !== undefined) fields.expected = { costPriceEuro: values.costPriceEuro ?? null };
      }
      const result = await saveProductAdminFields(code, values.article || "", fields, token);
      if (!result.ok) {
        if (result.reason === "conflict") {
          conflictAsked.current = changeKey;
          // Show what 1C holds now next to the admin's draft.
          const current = Object.fromEntries((result.conflicts ?? [])
            .filter((conflict) => conflict.field !== "quantity" &&
              (conflict.current !== null || conflict.field === "priceEuro" || conflict.field === "costPriceEuro"))
            .map((conflict) => [conflict.field, conflict.current]));
          setValues((prev) => ({ ...prev, ...current }));
          setError(result.error || "Товар уже змінили в 1С. Збережіть ще раз, щоб перезаписати.");
          return;
        }
        if (result.reason === "below_cost" && priceKey) {
          // Sale, purchase or promo price: saving the same value again
          // confirms it (ДозволитиНижчеЗакупки).
          belowCostAsked.current = priceKey;
          setError(`${result.error || "Ціна нижча за закупівельну"}. Збережіть ще раз, щоб підтвердити цю ціну.`);
          return;
        }
        setError(result.error || "Помилка збереження");
        return;
      }
      belowCostAsked.current = null;
      conflictAsked.current = null;
      const field = editing;
      if (field === "category") {
        setValues((prev) => ({
          ...prev,
          category: raw,
          group: metaGroupEdit.trim(),
          subGroup: metaSubGroupEdit.trim(),
        }));
      } else {
        setValues((prev) => ({
          ...prev,
          [field]: field === "priceEuro" || field === "costPriceEuro" || field === "promoPriceEuro"
            ? Number(raw.replace(",", "."))
            : raw,
        }));
      }
      setSavedField(field);
      closeEdit();
      // Pass along what just changed so an already-open catalog grid (e.g.
      // still mounted behind Next's router cache after navigating back from
      // this product page) can patch that one row's state directly instead
      // of only clearing caches for some future fetch to pick up.
      if (field === "category") {
        invalidateCatalogClientCache({
          code,
          category: raw,
          group: metaGroupEdit.trim(),
          subGroup: metaSubGroupEdit.trim(),
        });
      } else if (field === "priceEuro" || field === "costPriceEuro") {
        invalidateCatalogClientCache({
          code,
          [field]: Number(raw.replace(",", ".")),
        });
      } else if (field === "promoPriceEuro") {
        // Promo price isn't a field of the catalog grid rows; drop cached
        // pages so promo badges/filters pick up the change.
        invalidateCatalogClientCache();
      } else if (field === "name" || field === "producer" || field === "article") {
        invalidateCatalogClientCache({ code, [field]: raw });
      } else {
        invalidateCatalogClientCache({ code });
      }
      if (field === "priceEuro" || field === "costPriceEuro" || field === "promoPriceEuro") {
        clearProductPriceBrowserCache();
        // ProductPurchasePanelClient's regular price is seeded once from an
        // SSR prop and only ever re-synced by router.refresh() picking up a
        // fresh render — which races revalidateTag/revalidatePath actually
        // landing (see refreshPage's own note above) and its promo teaser
        // effects don't even re-run on refresh at all (their deps never
        // change post-mount). This event tells it to go re-fetch the price
        // directly instead of waiting on any of that, so an admin sees their
        // own price edit reflected immediately, first try.
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("partson:price-updated"));
        }
      }
      if (field === "article") {
        const newNavParam = raw + (code ? `~${code}` : "");
        router.push(`/product/${encodeURIComponent(newNavParam)}`);
      } else {
        refreshPage();
      }
    } catch { setError("Помилка мережі"); } finally { setSaving(false); }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (editing === "producer") {
      if (e.key === "ArrowDown") { e.preventDefault(); setActiveSug((p) => Math.min(p + 1, suggestions.length - 1)); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setActiveSug((p) => Math.max(p - 1, -1)); return; }
      if (e.key === "Enter") { e.preventDefault(); if (activeSug >= 0 && suggestions[activeSug]) { void save(suggestions[activeSug]); } else { void save(); } return; }
    } else if (e.key === "Enter") { e.preventDefault(); void save(); return; }
    if (e.key === "Escape") closeEdit();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImageError(null);
    setImageUploaded(false);
    setImageProcessing(true);
    try {
      const prepared = await prepareProductImage(file);
      setImageFile(file);
      setImagePreview(prepared.dataUrl);
      setImageUploadName(prepared.fileName);
      setImageUploadSize(prepared.outputBytes);
    } catch (error) {
      setImageFile(null);
      setImagePreview(null);
      setImageUploadName("");
      setImageUploadSize(0);
      setImageError(error instanceof Error ? error.message : "Не вдалося обробити зображення");
    } finally {
      setImageProcessing(false);
    }
  };

  const uploadImage = async () => {
    if (!imageFile || !imagePreview || imageProcessing || imageUploading) return;
    const token = await getToken();
    if (!token) { setImageError("Не авторизовано"); return; }
    setImageUploading(true);
    setImageError(null);
    try {
      const res = await fetch("/api/product-upload-image", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ code, article: values.article, imageDataUrl: imagePreview, file_name: `${code}_${Date.now()}_${imageUploadName || "product.jpg"}` }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; details?: string };
      if (!data.ok) { setImageError([data.error, data.details].filter(Boolean).join(": ") || "Помилка завантаження"); return; }
      setImageUploaded(true);
      setImageFile(null);
      setImagePreview(null);
      setImageUploadName("");
      setImageUploadSize(0);
      notifyProductImageUpdated(code, values.article || undefined, imagePreview);
      invalidateCatalogClientCache({ code });
    } catch { setImageError("Помилка мережі"); } finally { setImageUploading(false); }
  };

  const photoEdit = useProductPhotoEdit({
    code,
    article: values.article || undefined,
    getToken,
    imagePreview,
    onPreviewChange: (dataUrl, outputBytes) => { setImagePreview(dataUrl); setImageUploadSize(outputBytes); },
    onError: setImageError,
  });

  const handleGalleryFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setGalleryError(null);
    setGalleryUploaded(false);
    setGalleryProcessing(true);
    try {
      const prepared = await prepareProductImage(file);
      setGalleryFile(file);
      setGalleryPreview(prepared.dataUrl);
      setGalleryUploadSize(prepared.outputBytes);
    } catch (error) {
      setGalleryFile(null);
      setGalleryPreview(null);
      setGalleryUploadSize(0);
      setGalleryError(error instanceof Error ? error.message : "Не вдалося обробити зображення");
    } finally {
      setGalleryProcessing(false);
    }
  };

  const uploadGalleryImage = async () => {
    if (!galleryPreview || galleryProcessing || galleryUploading) return;
    const token = await getToken();
    if (!token) { setGalleryError("Не авторизовано"); return; }
    setGalleryUploading(true);
    setGalleryError(null);
    try {
      const res = await fetch("/api/product-gallery", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ code, imageDataUrl: galleryPreview }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; details?: string };
      if (!data.ok) { setGalleryError([data.error, data.details].filter(Boolean).join(": ") || "Помилка завантаження"); return; }
      setGalleryUploaded(true);
      setGalleryFile(null);
      setGalleryPreview(null);
      setGalleryUploadSize(0);
      // Gallery thumbnails on the page update live via Firestore onSnapshot —
      // no page refresh needed here.
    } catch { setGalleryError("Помилка мережі"); } finally { setGalleryUploading(false); }
  };

  const saveDescription = async () => {
    if (!fitmentValid) { setDescError("Перевірте поля сумісності автомобіля."); return; }
    const token = await getToken();
    if (!token) { setDescError("Не авторизовано"); return; }
    setDescSaving(true);
    setDescError(null);
    setDescSaved(false);
    try {
      const result = await saveProductAdminFields(code, values.article || "", { description: descVal }, token);
      if (!result.ok) { setDescError(result.error || "Помилка збереження"); return; }
      setDescSaved(true);
      setDescEditing(false);
      setTimeout(() => setDescSaved(false), 3000);
      clearDescriptionBrowserCache();
      invalidateCatalogClientCache();
      refreshPage();
    } catch { setDescError("Помилка мережі"); } finally { setDescSaving(false); }
  };

  // One stock movement (Поступлення / Реалізація) for the difference the
  // admin set in the stock stepper.
  const commitStock = async (movement: StockMovement): Promise<{ ok: boolean; error?: string }> => {
    if (qtySubmitLock.current) return { ok: false, error: "Зачекайте завершення попередньої операції" };
    qtySubmitLock.current = true;
    setQtySavedType(null);
    try {
      const token = await getToken();
      if (!token) return { ok: false, error: "Не авторизовано" };
      const result = await saveProductAdminFields(
        code,
        values.article || "",
        movement.type === "receipt" ? { receipt: movement.amount } : { sale: movement.amount },
        token
      );
      if (!result.ok) return { ok: false, error: result.error || "Помилка" };
      const confirmedQuantity = result.results[0]?.quantity;
      if (typeof confirmedQuantity !== "number" || !Number.isFinite(confirmedQuantity)) {
        return { ok: false, error: "Не вдалося підтвердити залишок. Оновіть сторінку." };
      }
      setQuantity(confirmedQuantity);
      setQtySavedType(movement.type);
      setTimeout(() => setQtySavedType(null), 3000);
      invalidateCatalogClientCache({ code, quantity: confirmedQuantity });
      return { ok: true };
    } catch {
      return {
        ok: false,
        error: "Не вдалося підтвердити зміну. Перевірте поточний залишок перед повторним поступленням або продажем.",
      };
    } finally {
      qtySubmitLock.current = false;
    }
  };

  if (!isAdmin) return null;

  const renderField = (key: FieldKey, label: string, isNum?: boolean) => {
    const cur = values[key];
    const isEditing = editing === key;
    const wasSaved = savedField === key;
    const isMeta = key === "category" || key === "group" || key === "subGroup";

    // Group and subGroup are shown inside the combined category form
    if ((key === "group" || key === "subGroup") && editing === "category") return null;

    if (isEditing && key === "category") {
      // Combined classification form: category + group + subGroup together
      return (
        <div key={key} className="relative col-span-full py-1">
          <div className="space-y-2">
            {/* Category */}
            <div className="flex items-center gap-2">
              <span className="w-16 shrink-0 text-[10px] font-bold uppercase tracking-wide text-teal-500">Категорія</span>
              <div className="relative min-w-0 flex-1">
                <input ref={inputRef} type="text" value={editVal}
                  onChange={(e) => { setEditVal(e.target.value); fetchMetaSuggDebounced("category", e.target.value); setMetaGroupEdit(""); setMetaSubGroupEdit(""); setMetaGroupSugg([]); setMetaSubGroupSugg([]); }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") { e.preventDefault(); setMetaActive((p) => Math.min(p + 1, metaSugg.length - 1)); }
                    else if (e.key === "ArrowUp") { e.preventDefault(); setMetaActive((p) => Math.max(p - 1, -1)); }
                    else if (e.key === "Enter") { e.preventDefault(); if (metaActive >= 0 && metaSugg[metaActive]) { const v = metaSugg[metaActive]; setEditVal(v); setMetaSugg([]); setMetaActive(-1); setMetaGroupEdit(""); setMetaSubGroupEdit(""); fetchMetaGroupSugg("", v); } else { void save(); } }
                    else if (e.key === "Escape") closeEdit();
                  }}
                  onBlur={() => setTimeout(() => setMetaSugg([]), 150)}
                  disabled={saving} placeholder="Категорія"
                  className="w-full rounded-[10px] border border-teal-300 px-3 py-2 text-[13px] text-slate-900 shadow-[inset_0_1px_2px_rgba(0,0,0,0.04)] outline-none focus:border-teal-400 focus:ring-2 focus:ring-teal-200/60 disabled:opacity-60"
                />
                {metaSugg.length > 0 && (
                  <div className="absolute left-0 top-full z-50 mt-1 max-h-40 w-full overflow-y-auto rounded-[10px] border border-teal-200 bg-white shadow-[0_6px_20px_rgba(20,184,166,0.14)]">
                    {metaSugg.map((s, i) => (
                      <button key={s} type="button" onMouseDown={(e) => { e.preventDefault(); setEditVal(s); setMetaSugg([]); setMetaActive(-1); setMetaGroupEdit(""); setMetaSubGroupEdit(""); fetchMetaGroupSugg("", s); }}
                        className={`block w-full px-3 py-2 text-left text-[12px] font-medium transition ${i === metaActive ? "bg-teal-50 text-teal-800" : "text-slate-700 hover:bg-slate-50"}`}>{s}</button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {/* Group */}
            <div className="flex items-center gap-2">
              <span className="w-16 shrink-0 text-[10px] font-bold uppercase tracking-wide text-violet-500">Група</span>
              <div className="relative min-w-0 flex-1">
                <input ref={metaGroupInputRef} type="text" value={metaGroupEdit}
                  onChange={(e) => { setMetaGroupEdit(e.target.value); fetchMetaGroupSuggDebounced(e.target.value, editVal); setMetaSubGroupEdit(""); setMetaSubGroupSugg([]); }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") { e.preventDefault(); setMetaGroupActive((p) => Math.min(p + 1, metaGroupSugg.length - 1)); }
                    else if (e.key === "ArrowUp") { e.preventDefault(); setMetaGroupActive((p) => Math.max(p - 1, -1)); }
                    else if (e.key === "Enter") { e.preventDefault(); if (metaGroupActive >= 0 && metaGroupSugg[metaGroupActive]) { const v = metaGroupSugg[metaGroupActive]; setMetaGroupEdit(v); setMetaGroupSugg([]); setMetaGroupActive(-1); setMetaSubGroupEdit(""); fetchMetaSubGroupSugg("", v); } else { void save(); } }
                    else if (e.key === "Escape") closeEdit();
                  }}
                  onBlur={() => setTimeout(() => setMetaGroupSugg([]), 150)}
                  disabled={saving} placeholder="Група"
                  className="w-full rounded-[10px] border border-violet-300 px-3 py-2 text-[13px] text-slate-900 shadow-[inset_0_1px_2px_rgba(0,0,0,0.04)] outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-200/60 disabled:opacity-60"
                />
                {metaGroupSugg.length > 0 && (
                  <div className="absolute left-0 top-full z-50 mt-1 max-h-40 w-full overflow-y-auto rounded-[10px] border border-violet-200 bg-white shadow-[0_6px_20px_rgba(109,40,217,0.14)]">
                    {metaGroupSugg.map((s, i) => (
                      <button key={s} type="button" onMouseDown={(e) => { e.preventDefault(); setMetaGroupEdit(s); setMetaGroupSugg([]); setMetaGroupActive(-1); setMetaSubGroupEdit(""); fetchMetaSubGroupSugg("", s); }}
                        className={`block w-full px-3 py-2 text-left text-[12px] font-medium transition ${i === metaGroupActive ? "bg-violet-50 text-violet-800" : "text-slate-700 hover:bg-slate-50"}`}>{s}</button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {/* SubGroup */}
            <div className="flex items-center gap-2">
              <span className="w-16 shrink-0 text-[10px] font-bold uppercase tracking-wide text-sky-500">Підгрупа</span>
              <div className="relative min-w-0 flex-1">
                <input ref={metaSubGroupInputRef} type="text" value={metaSubGroupEdit}
                  onChange={(e) => { setMetaSubGroupEdit(e.target.value); fetchMetaSubGroupSuggDebounced(e.target.value, metaGroupEdit); }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") { e.preventDefault(); setMetaSubGroupActive((p) => Math.min(p + 1, metaSubGroupSugg.length - 1)); }
                    else if (e.key === "ArrowUp") { e.preventDefault(); setMetaSubGroupActive((p) => Math.max(p - 1, -1)); }
                    else if (e.key === "Enter") { e.preventDefault(); if (metaSubGroupActive >= 0 && metaSubGroupSugg[metaSubGroupActive]) { setMetaSubGroupEdit(metaSubGroupSugg[metaSubGroupActive]); setMetaSubGroupSugg([]); setMetaSubGroupActive(-1); } else { void save(); } }
                    else if (e.key === "Escape") closeEdit();
                  }}
                  onBlur={() => setTimeout(() => setMetaSubGroupSugg([]), 150)}
                  disabled={saving} placeholder="Підгрупа"
                  className="w-full rounded-[10px] border border-sky-300 px-3 py-2 text-[13px] text-slate-900 shadow-[inset_0_1px_2px_rgba(0,0,0,0.04)] outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-200/60 disabled:opacity-60"
                />
                {metaSubGroupSugg.length > 0 && (
                  <div className="absolute left-0 top-full z-50 mt-1 max-h-40 w-full overflow-y-auto rounded-[10px] border border-sky-200 bg-white shadow-[0_6px_20px_rgba(14,165,233,0.14)]">
                    {metaSubGroupSugg.map((s, i) => (
                      <button key={s} type="button" onMouseDown={(e) => { e.preventDefault(); setMetaSubGroupEdit(s); setMetaSubGroupSugg([]); setMetaSubGroupActive(-1); }}
                        className={`block w-full px-3 py-2 text-left text-[12px] font-medium transition ${i === metaSubGroupActive ? "bg-sky-50 text-sky-800" : "text-slate-700 hover:bg-slate-50"}`}>{s}</button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="mt-2 flex gap-1.5">
            <button type="button" onClick={() => void save()} disabled={saving}
              className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-emerald-200 bg-emerald-50 px-3 text-[12px] font-bold text-emerald-700 transition hover:bg-emerald-100 active:scale-95 disabled:opacity-40">
              {saving
                ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-emerald-300 border-t-emerald-600" />
                : <Check size={13} />}
              Зберегти
            </button>
            <button type="button" onClick={closeEdit} disabled={saving}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 active:scale-95 disabled:opacity-40">
              <X size={13} />
            </button>
          </div>
          {error && <p className="mt-1 text-[11px] font-semibold text-red-500">{error}</p>}
        </div>
      );
    }

    if (isEditing) {
      return (
        <div key={key} className="relative col-span-full py-1">
          <div className="flex items-center gap-2">
            <span className={`shrink-0 text-[10px] font-bold uppercase tracking-wide ${
              key === "costPriceEuro" ? "text-amber-500" : "text-slate-400"
            }`}>{label}</span>
            <div className="relative min-w-0 flex-1">
              <input
                ref={inputRef}
                type="text"
                inputMode={isNum ? "decimal" : undefined}
                value={editVal}
                onChange={(e) => {
                  setEditVal(e.target.value);
                  if (key === "producer") fetchSuggestionsDebounced(e.target.value);
                }}
                onKeyDown={onKeyDown}
                onBlur={() => setTimeout(() => { setSuggestions([]); setActiveSug(-1); }, 150)}
                disabled={saving}
                placeholder={label}
                className="w-full rounded-[10px] border border-violet-300 px-3 py-2 text-[13px] text-slate-900 shadow-[inset_0_1px_2px_rgba(0,0,0,0.04)] outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-200/60 disabled:opacity-60"
              />
              {key === "producer" && suggestions.length > 0 && (
                <div className="absolute left-0 top-full z-50 mt-1 max-h-40 w-full overflow-y-auto rounded-[10px] border border-violet-200 bg-white shadow-[0_6px_20px_rgba(109,40,217,0.14)]">
                  {suggestions.map((s, i) => (
                    <button key={s} type="button" onMouseDown={(e) => { e.preventDefault(); void save(s); }}
                      className={`block w-full px-3 py-2 text-left text-[12px] font-medium transition ${i === activeSug ? "bg-violet-50 text-violet-800" : "text-slate-700 hover:bg-slate-50"}`}>{s}</button>
                  ))}
                </div>
              )}
            </div>
            <button type="button" onClick={() => void save()}
              disabled={saving || !editVal.trim()}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-emerald-200 bg-emerald-50 text-emerald-600 transition hover:bg-emerald-100 active:scale-95 disabled:opacity-40">
              {saving
                ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-emerald-300 border-t-emerald-600" />
                : <Check size={13} />}
            </button>
            <button type="button" onClick={closeEdit} disabled={saving}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 active:scale-95 disabled:opacity-40">
              <X size={13} />
            </button>
          </div>
          {error && <p className="mt-1 text-[11px] font-semibold text-red-500">{error}</p>}
        </div>
      );
    }

    return (
      <button key={key} type="button" onClick={() => openEdit(key)}
        className="group/row flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left transition hover:bg-slate-50/80 active:bg-slate-100/80">
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className={`mb-0.5 text-[10px] font-bold uppercase tracking-wide leading-none ${
            isMeta
              ? key === "category" ? "text-teal-500" : key === "group" ? "text-violet-500" : "text-sky-500"
              : key === "costPriceEuro" ? "text-amber-500"
              : "text-slate-400"
          }`}>{label}</p>
          <p className={`truncate text-[13px] font-semibold leading-tight ${
            key === "costPriceEuro" ? "text-amber-700"
            : isMeta ? (cur ? "text-slate-700" : "text-slate-300")
            : "text-slate-800"
          }`}>
            {isNum ? `${fmt(cur as number | null)} €` : ((cur as string) || "—")}
          </p>
        </div>
        {wasSaved
          ? <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-600"><Check size={9} />OK</span>
          : <Pencil size={11} className="shrink-0 text-slate-300 opacity-0 transition group-hover/row:opacity-100 group-hover/row:text-violet-400" />
        }
      </button>
    );
  };

  // Collapsed, the bar still answers the usual admin questions (price, cost,
  // stock) without opening anything; expanded, the sections sit side by side.
  const summary = [
    { label: "Продаж", value: `${fmt(values.priceEuro)} €` },
    { label: "Закуп", value: `${fmt(values.costPriceEuro)} €`, tone: "text-amber-700" },
    { label: "Залишок", value: `${quantity} шт.`, tone: quantity > 0 ? "text-emerald-700" : "text-orange-700" },
  ];

  return (
    // Pinned with the section navigation, directly above it (globals.css,
    // .product-admin-bar). The editor opens as a sheet under the bar, so the
    // page below never moves.
    <div className="product-admin-bar" data-expanded={expanded ? "" : undefined}>
      {/* Collapse toggle + full-edit shortcut */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setExpanded((p) => !p)}
          aria-expanded={expanded}
          aria-controls="product-admin-sheet"
          className="product-admin-bar-toggle flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[12px] px-1.5 pr-2.5 text-left"
        >
          <span className="flex h-7 shrink-0 items-center gap-1.5 rounded-[9px] bg-violet-600 px-2 text-white shadow-[0_4px_10px_-4px_rgba(109,40,217,0.7)]">
            <Settings2 size={13} aria-hidden="true" />
            <span className="text-[10px] font-black uppercase tracking-[0.12em]">Адмін</span>
          </span>
          <span className="flex min-w-0 items-center gap-3 overflow-hidden pl-1 text-[12px] text-slate-500">
            {summary.map(({ label, value, tone }) => (
              <span key={label} className="shrink-0 whitespace-nowrap max-sm:[&:nth-child(n+2)]:hidden">
                {label} <strong className={`font-bold tabular-nums ${tone || "text-slate-900"}`}>{value}</strong>
              </span>
            ))}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] font-bold text-violet-700">
            <span className="max-sm:hidden">{expanded ? "Згорнути" : "Редагувати"}</span>
            <ChevronDown
              size={15}
              aria-hidden="true"
              className={`text-violet-500 transition-transform duration-200 ${expanded ? "rotate-180" : ""}`}
            />
          </span>
        </button>
        {/* One form with every field pre-filled, same idea as the "new
            product" panel — an alternative to clicking each field below one
            at a time when several things need to change at once. */}
        <button
          type="button"
          onClick={() => {
            // Handled by LayoutHost, mounted at the root the same way
            // ProductCreateModal is — so the edit form stays open across
            // client-side navigation instead of unmounting with this page.
            const detail: ProductFullEditTarget = {
              code,
              article: values.article,
              name: values.name,
              producer: values.producer,
              category: values.category,
              group: values.group,
              subGroup: values.subGroup,
              priceEuro: values.priceEuro,
              costPriceEuro: values.costPriceEuro,
              promoPriceEuro: values.promoPriceEuro,
              quantity,
              description: descVal,
            };
            window.dispatchEvent(new CustomEvent("partson:open-product-edit", { detail }));
          }}
          title="Редагувати всі поля одразу"
          aria-label="Редагувати всі поля одразу"
          className="product-admin-bar-toggle flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] text-violet-700"
        >
          <PenSquare size={15} />
        </button>
      </div>

      {expanded && (
        <div id="product-admin-sheet" className="product-admin-sheet">
          <div className="grid divide-slate-100 max-xl:divide-y md:grid-cols-2 xl:grid-cols-[1.5fr_1fr_1fr_0.9fr] xl:divide-x">
          {SECTIONS.map((section) => (
            <div key={section.title} className="min-w-0 px-2.5 pt-2.5 pb-1.5">
              <p className={`mb-0.5 px-2 text-[9px] font-black uppercase tracking-[0.12em] ${section.titleColor}`}>
                {section.title}
              </p>
              <div className="grid grid-cols-1">
                {section.fields.map(({ key, label, isNum }) => renderField(key, label, isNum))}
              </div>
            </div>
          ))}

          {/* Quantity management */}
          <div className="min-w-0 px-4 pt-2.5 pb-3">
            <div className="mb-2 flex items-center gap-2">
              <p className="text-[9px] font-black uppercase tracking-[0.12em] text-orange-500">Залишки</p>
              {qtySavedType && (
                <span className="inline-flex items-center gap-1 rounded-[6px] border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-600">
                  <Check size={9} />
                  {qtySavedType === "receipt" ? "+Поступлення" : "−Продаж"}
                </span>
              )}
            </div>
            <p className="mb-2 flex items-center gap-1.5 text-[18px] font-black tabular-nums text-slate-900">
              <Package size={14} className="text-orange-500" aria-hidden="true" />
              {quantity} <span className="text-[12px] font-bold text-slate-500">шт.</span>
            </p>
            {stockEditing ? (
              <AdminStockStepper
                stock={quantity}
                onCommit={commitStock}
                onClose={() => setStockEditing(false)}
                autoFocus
              />
            ) : (
              <button
                type="button"
                onClick={() => setStockEditing(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-orange-200 bg-orange-50 px-2.5 text-[11px] font-bold text-orange-700 transition hover:bg-orange-100"
              >
                <Pencil size={11} />
                Змінити залишок
              </button>
            )}
          </div>
          </div>

          <div className="grid border-t border-slate-100 lg:grid-cols-2 lg:divide-x lg:divide-slate-100">
          {/* Image upload */}
          <div className="min-w-0 px-4 py-2.5">
            <p className="mb-2 text-[9px] font-black uppercase tracking-[0.12em] text-slate-400">Фото</p>
            <ProductImageUploadFields
              fileInputRef={fileInputRef}
              galleryFileInputRef={galleryFileInputRef}
              onFileChange={handleFileChange}
              onGalleryFileChange={handleGalleryFileChange}
              imagePreview={imagePreview}
              imageProcessing={imageProcessing}
              imageUploading={imageUploading}
              imageUploaded={imageUploaded}
              imageError={imageError}
              imageFileName={imageFile?.name}
              imageUploadSize={imageUploadSize}
              onUploadImage={() => void uploadImage()}
              onCancelImage={() => { setImageFile(null); setImagePreview(null); setImageUploadName(""); setImageUploadSize(0); setImageError(null); }}
              onRotateImage={(direction) => void photoEdit.rotate(direction)}
              imageRotating={photoEdit.rotating}
              onRemoveImage={() => void photoEdit.remove()}
              imageRemoving={photoEdit.removing}
              imageRemoved={photoEdit.removed && !imageUploaded}
              galleryPreview={galleryPreview}
              galleryProcessing={galleryProcessing}
              galleryUploading={galleryUploading}
              galleryUploaded={galleryUploaded}
              galleryError={galleryError}
              galleryFileName={galleryFile?.name}
              galleryUploadSize={galleryUploadSize}
              onUploadGallery={() => void uploadGalleryImage()}
              onCancelGallery={() => { setGalleryFile(null); setGalleryPreview(null); setGalleryUploadSize(0); setGalleryError(null); }}
            />
          </div>

          {/* Description edit */}
          <div className="min-w-0 border-t border-slate-100 px-4 py-2.5 lg:border-t-0">
            <div className="mb-2 flex items-center gap-2">
              <p className="text-[9px] font-black uppercase tracking-[0.12em] text-slate-400">Опис</p>
              {descSaved && (
                <span className="inline-flex items-center gap-1 rounded-[6px] border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-600">
                  <Check size={9} /> Збережено
                </span>
              )}
            </div>
            {descEditing ? (
              <div className="space-y-2">
                <ProductFitmentEditor value={descVal} onChange={setDescVal} onValidityChange={setFitmentValid} disabled={descSaving} />
                <textarea
                  value={descVal}
                  onChange={(e) => setDescVal(e.target.value)}
                  rows={5}
                  disabled={descSaving}
                  className="w-full rounded-[10px] border border-violet-200 px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-200/60 disabled:opacity-60 resize-none"
                />
                {descError && <p className="text-[11px] font-semibold text-red-500">{descError}</p>}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void saveDescription()}
                    disabled={descSaving || !fitmentValid}
                    className="inline-flex items-center gap-1.5 rounded-[10px] border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-60"
                  >
                    {descSaving
                      ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-emerald-300 border-t-emerald-600" />
                      : <Check size={12} />}
                    {descSaving ? "Збереження..." : "Зберегти"}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setDescEditing(false); setDescVal(initialDescription); setDescError(null); setFitmentValid(true); }}
                    disabled={descSaving}
                    className="inline-flex items-center gap-1.5 rounded-[10px] border border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-slate-500 transition hover:bg-slate-50 disabled:opacity-60"
                  >
                    <X size={12} /> Скасувати
                  </button>
                </div>
              </div>
            ) : (
              <div
                role="button"
                tabIndex={0}
                onClick={() => setDescEditing(true)}
                onKeyDown={(e) => e.key === "Enter" && setDescEditing(true)}
                className="group/desc min-h-[40px] cursor-pointer rounded-[8px] border border-dashed border-slate-200 bg-slate-50/40 px-3 py-2 transition hover:border-violet-200 hover:bg-violet-50/30"
              >
                {descVal ? (
                  <p className="text-[12px] leading-relaxed text-slate-600 line-clamp-2 whitespace-pre-line">{descVal}</p>
                ) : (
                  <p className="text-[12px] italic text-slate-400">Опис відсутній — натисніть для редагування</p>
                )}
                <p className="mt-1 text-[10px] text-violet-400 opacity-0 group-hover/desc:opacity-100 transition">Редагувати</p>
              </div>
            )}
          </div>
          </div>
        </div>
      )}

    </div>
  );
}
