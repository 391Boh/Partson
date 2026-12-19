// Concurrent-edit protection for admin product writes. The form sends the
// values it showed for the fields it changes (`expected`); before writing,
// product-update reads the product from 1C and refuses with 409 "conflict"
// when one of them has changed meanwhile (another admin, an order, 1C itself).
// Saving again without `expected` overwrites. Shared by the route, the forms
// and the tests, so it has no server-only imports.

export const ADMIN_CONFLICT_FIELDS = ["name", "article", "producer", "priceEuro", "costPriceEuro", "quantity"] as const;
export type AdminConflictField = (typeof ADMIN_CONFLICT_FIELDS)[number];
export type AdminEditState = Partial<{
  name: string;
  article: string;
  producer: string;
  priceEuro: number | null;
  costPriceEuro: number | null;
  quantity: number | null;
}>;
export type AdminEditConflict = {
  field: AdminConflictField;
  expected: string | number | null;
  current: string | number | null;
};

const TEXT_FIELDS = new Set<AdminConflictField>(["name", "article", "producer"]);

const readNumber = (value: unknown) =>
  value === null ? null : typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

/** The `expected` object of a request body, keeping only known, well-typed fields. */
export function readAdminEditState(value: unknown): AdminEditState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const state: AdminEditState = {};
  for (const field of ADMIN_CONFLICT_FIELDS) {
    if (!(field in source)) continue;
    const raw = source[field];
    if (TEXT_FIELDS.has(field)) {
      if (typeof raw === "string" && raw.length <= 500) (state as Record<string, unknown>)[field] = raw;
    } else {
      const number = readNumber(raw);
      if (number !== undefined) (state as Record<string, unknown>)[field] = number;
    }
  }
  return Object.keys(state).length ? state : null;
}

const sameText = (a: string, b: string | undefined) =>
  a.replace(/\s+/g, " ").trim().toLowerCase() === (b ?? "").replace(/\s+/g, " ").trim().toLowerCase();
// 1C stores prices to the cent; the catalog reads a zero price as "none".
const sameNumber = (a: number | null, b: number | null | undefined) =>
  Math.abs((a ?? 0) - (b ?? 0)) < 0.005;

/** Fields whose current 1C value differs from what the admin saw. */
export function findEditConflicts(expected: AdminEditState, current: AdminEditState): AdminEditConflict[] {
  const conflicts: AdminEditConflict[] = [];
  for (const field of ADMIN_CONFLICT_FIELDS) {
    if (!(field in expected)) continue;
    const want = expected[field];
    const have = current[field];
    const same = TEXT_FIELDS.has(field)
      ? sameText(String(want ?? ""), have === null || have === undefined ? undefined : String(have))
      : sameNumber((want as number | null | undefined) ?? null, have as number | null | undefined);
    if (!same) {
      conflicts.push({
        field,
        expected: want ?? null,
        current: have === undefined ? null : have,
      });
    }
  }
  return conflicts;
}

const FIELD_LABELS: Record<AdminConflictField, string> = {
  name: "назва",
  article: "артикул",
  producer: "виробник",
  priceEuro: "ціна продажу",
  costPriceEuro: "закупівельна ціна",
  quantity: "залишок",
};

const formatValue = (field: AdminConflictField, value: string | number | null) => {
  if (value === null || value === "") return "порожньо";
  if (field === "priceEuro" || field === "costPriceEuro") return `${Number(value).toFixed(2)} €`;
  return TEXT_FIELDS.has(field) ? `«${value}»` : String(value);
};

/** One line for the admin: what changed in 1C since the form was opened. */
export function describeEditConflicts(conflicts: AdminEditConflict[]) {
  const parts = conflicts.map(
    (conflict) => `${FIELD_LABELS[conflict.field]}: було ${formatValue(conflict.field, conflict.expected)}, зараз ${formatValue(conflict.field, conflict.current)}`
  );
  return `Товар уже змінили в 1С після відкриття форми (${parts.join("; ")}). Збережіть ще раз, щоб перезаписати, або закрийте форму й відкрийте знову.`;
}
