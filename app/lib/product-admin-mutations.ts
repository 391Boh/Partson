"use client";

import type { AdminEditConflict, AdminEditState } from "app/lib/admin-edit-conflicts";

// The 1C update payload/endpoint logic below was independently re-implemented
// in Data.tsx's catalog-grid save handler and three separate places in
// ProductPageAdminEditPanel.tsx (name/price/category save, description save,
// quantity change) — same field mapping, same two endpoints, same error
// formatting, copy-pasted four times. Centralized here; each caller still
// owns its own post-save side effects (local state/cache updates), since
// those differ per surface.

export type ProductAdminEditFields = {
  description?: string;
  priceEuro?: number;
  costPriceEuro?: number;
  promoPriceEuro?: number;
  imageDataUrl?: string;
  imageName?: string;
  name?: string;
  catalogNumber?: string;
  producer?: string;
  group?: string;
  subGroup?: string;
  category?: string;
  receipt?: number;
  sale?: number;
  // Absolute set — unlike receipt/sale (a delta), this replaces the current
  // stock level outright. Used by the full-edit form, where the admin edits
  // "the current quantity" directly rather than recording a movement.
  quantity?: number;
  // Resend after 1C refused a sell price below the purchase price and the
  // admin confirmed it (ДозволитиНижчеЗакупки).
  allowBelowCost?: boolean;
  // The values the form showed for the fields it changes; product-update
  // refuses with reason "conflict" when 1C holds something else now.
  expected?: AdminEditState;
};

export type ProductAdminMutationResult = {
  ok: boolean;
  error?: string;
  details?: string;
  code?: string;
  Код?: string;
  priceEuro?: number;
  costPriceEuro?: number;
  promoPriceEuro?: number;
  ЦінаПрод?: number;
  ЦінаЗакуп?: number;
  Акція?: number;
  name?: string;
  catalogNumber?: string;
  quantity?: number;
  verifiedByRead?: boolean;
  // Why a write was refused: below_cost, write_unconfirmed or onec_busy.
  reason?: string;
  // below_cost: the fields 1C wrote anyway (name, catalogNumber, producer,
  // category, quantity, image); only the prices still need confirming.
  committed?: string[];
  // conflict: what changed in 1C since the form was opened.
  conflicts?: AdminEditConflict[];
};

/** The prices a below-cost confirmation covers, or null without a price edit.
 *  Saving the same prices again after 1C's refusal confirms them. */
export const belowCostKey = (fields: ProductAdminEditFields) =>
  fields.priceEuro === undefined && fields.costPriceEuro === undefined && fields.promoPriceEuro === undefined
    ? null
    : JSON.stringify([fields.priceEuro ?? null, fields.costPriceEuro ?? null, fields.promoPriceEuro ?? null]);

const normalizeAdminResult = (
  payload: ProductAdminMutationResult
): ProductAdminMutationResult => ({
  ...payload,
  error: payload.ok
    ? payload.error
    : [payload.error, payload.details].filter(Boolean).join(": ") || "Помилка збереження",
});

// One or two requests fire depending on which fields are present: description
// goes to its own endpoint (keyed by article, not the internal code), every
// other field goes to /api/product-update.
export async function saveProductAdminFields(
  code: string,
  article: string,
  data: ProductAdminEditFields,
  token: string,
  options: { bulk?: boolean; signal?: AbortSignal } = {}
): Promise<{ ok: boolean; error?: string; reason?: string; committed?: string[]; conflicts?: AdminEditConflict[]; results: ProductAdminMutationResult[] }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    // Catalog import: see product-update's bulk mode.
    ...(options.bulk ? { "x-partson-bulk": "1" } : {}),
  };

  const tasks: Array<Promise<ProductAdminMutationResult>> = [];

  if (data.description !== undefined) {
    // description endpoint uses НомерПоКаталогу (= article), not internal Код
    tasks.push(
      fetch("/api/product-update-description", {
        method: "POST",
        headers,
        // code lets the route patch the product page's cached copy right away.
        body: JSON.stringify({ article, code, description: data.description }),
      })
        .then(async (r) => {
          const payload = await r.json() as ProductAdminMutationResult;
          return { ...payload, ok: r.ok && payload.ok === true };
        })
        .then(normalizeAdminResult)
        .catch(() => ({ ok: false, error: "Помилка мережі (опис)" }))
    );
  }

  // Save the description using the original article before any rename.
  // Stop on failure so a retry cannot look up an already-renamed article.
  if (tasks.length) {
    const descriptionResult = await tasks[0];
    if (!descriptionResult.ok) return { ok: false, error: descriptionResult.error, results: [descriptionResult] };
  }

  if (
    data.priceEuro !== undefined ||
    data.costPriceEuro !== undefined ||
    data.promoPriceEuro !== undefined ||
    data.imageDataUrl ||
    data.name !== undefined ||
    data.catalogNumber !== undefined ||
    data.producer !== undefined ||
    data.group !== undefined ||
    data.subGroup !== undefined ||
    data.category !== undefined ||
    data.receipt !== undefined ||
    data.sale !== undefined ||
    data.quantity !== undefined
  ) {
    // article (НомерПоКаталогу) is required by ОбновитьТовар for product lookup.
    // Send Код (internal code) + article (current catalog number) on every request.
    const productUpdateBody: Record<string, unknown> = { Код: code, requirePriceConfirmation: true };
    if (article) productUpdateBody.article = article;
    if (data.priceEuro !== undefined) productUpdateBody["ЦінаПрод"] = data.priceEuro;
    if (data.costPriceEuro !== undefined) productUpdateBody["ЦінаЗакуп"] = data.costPriceEuro;
    if (data.promoPriceEuro !== undefined) productUpdateBody["Акція"] = data.promoPriceEuro;
    if (data.imageDataUrl) {
      productUpdateBody.imageDataUrl = data.imageDataUrl;
      if (data.imageName) productUpdateBody.file_name = data.imageName;
    }
    if (data.allowBelowCost) productUpdateBody.allowBelowCost = true;
    if (data.expected && Object.keys(data.expected).length) productUpdateBody.expected = data.expected;
    if (data.name !== undefined) productUpdateBody["Наименование"] = data.name;
    if (data.catalogNumber !== undefined) productUpdateBody["НомерПоКаталогу"] = data.catalogNumber;
    if (data.producer !== undefined) productUpdateBody.producer = data.producer;
    if (data.group !== undefined) productUpdateBody.group = data.group;
    if (data.subGroup !== undefined) productUpdateBody.subGroup = data.subGroup;
    if (data.category !== undefined) productUpdateBody.category = data.category;
    if (data.receipt !== undefined) productUpdateBody["Поступлення"] = data.receipt;
    if (data.sale !== undefined) productUpdateBody["Реалізація"] = data.sale;
    if (data.quantity !== undefined) productUpdateBody["Кількість"] = data.quantity;
    tasks.push(
      fetch("/api/product-update", {
        method: "POST",
        headers,
        body: JSON.stringify(productUpdateBody),
        signal: options.signal,
      })
        .then(async (r) => {
          const payload = await r.json() as ProductAdminMutationResult;
          return { ...payload, ok: r.ok && payload.ok === true };
        })
        .then(normalizeAdminResult)
        .catch(() => ({ ok: false, error: "Помилка мережі (товар)" }))
    );
  }

  if (tasks.length === 0) return { ok: true, results: [] };

  const results = await Promise.all(tasks);
  const failed = results.find((r) => !r.ok);
  // `reason` is the route's machine-readable cause (below_cost,
  // write_unconfirmed, onec_busy) so a surface can react to it.
  return { ok: !failed, error: failed?.error, reason: failed?.reason, committed: failed?.committed, conflicts: failed?.conflicts, results };
}
