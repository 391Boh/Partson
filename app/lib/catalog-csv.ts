// Admin catalog export/import as CSV. Shared by the export route, the import
// preview route, the admin panel (which parses the file in the browser) and
// the tests — no server-only imports here.
//
// The file opens in Excel with Ukrainian regional settings as is: UTF-8 with
// a BOM, ";" between columns and a decimal comma. Import accepts ";", "," or
// tab and either decimal separator, and matches columns by header name.

export type CatalogCsvProduct = {
  code: string;
  article?: string;
  name?: string;
  producer?: string;
  group?: string;
  subGroup?: string;
  category?: string;
  priceEuro?: number | null;
  costPriceEuro?: number | null;
  promoPriceEuro?: number | null;
  quantity?: number | null;
};

/** Fields an import can change. The rest of the export is for reference. */
export const IMPORT_FIELDS = ["name", "producer", "priceEuro", "costPriceEuro", "quantity"] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export type ImportRow = { line: number; code: string } & Partial<{
  name: string;
  producer: string;
  priceEuro: number;
  costPriceEuro: number;
  quantity: number;
}>;

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  name: "назва",
  producer: "виробник",
  priceEuro: "ціна продажу",
  costPriceEuro: "закупівля",
  quantity: "залишок",
};

export const MAX_IMPORT_ROWS = 2000;

type Column = { key: keyof CatalogCsvProduct; header: string; costOnly?: boolean };
const EXPORT_COLUMNS: Column[] = [
  { key: "code", header: "Код" },
  { key: "article", header: "Артикул" },
  { key: "name", header: "Назва" },
  { key: "producer", header: "Виробник" },
  { key: "group", header: "Група" },
  { key: "subGroup", header: "Підгрупа" },
  { key: "category", header: "Категорія" },
  { key: "priceEuro", header: "Ціна продажу, €" },
  { key: "costPriceEuro", header: "Закупівля, €", costOnly: true },
  { key: "promoPriceEuro", header: "Акція, €" },
  { key: "quantity", header: "Залишок" },
];

const NUMBER_KEYS = new Set<keyof CatalogCsvProduct>(["priceEuro", "costPriceEuro", "promoPriceEuro", "quantity"]);

const formatCell = (key: keyof CatalogCsvProduct, value: unknown) => {
  if (value === null || value === undefined || value === "") return "";
  if (NUMBER_KEYS.has(key)) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "";
    if (key === "quantity") return String(Math.round(number));
    return number.toFixed(2).replace(".", ",");
  }
  const text = String(value).replace(/\r?\n/g, " ");
  // Excel would run a cell starting with = + - @ as a formula.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The export file's text, BOM included. */
export function buildCatalogCsv(products: CatalogCsvProduct[], options: { includeCostPrice: boolean }) {
  const columns = EXPORT_COLUMNS.filter((column) => !column.costOnly || options.includeCostPrice);
  const lines = [columns.map((column) => column.header).join(";")];
  for (const product of products) {
    lines.push(columns.map((column) => formatCell(column.key, product[column.key])).join(";"));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** RFC 4180 rows; the delimiter is whichever of ; , tab the header uses most. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^﻿/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] ?? "";
  const counts = [";", ",", "\t"].map((delimiter) => ({ delimiter, count: firstLine.split(delimiter).length - 1 }));
  const delimiter = counts.sort((a, b) => b.count - a.count)[0].count > 0 ? counts[0].delimiter : ";";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
      continue;
    }
    if (char === '"' && cell === "") quoted = true;
    else if (char === delimiter) { row.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ""));
}

const headerKey = (header: string) => header.toLowerCase().replace(/[^a-zа-яіїєґ0-9]/gi, "");
const HEADER_ALIASES: Record<string, "code" | ImportField> = {
  код: "code", code: "code", кодтовару: "code",
  назва: "name", наименование: "name", name: "name",
  виробник: "producer", производитель: "producer", producer: "producer", бренд: "producer",
  цінапродажу: "priceEuro", ціна: "priceEuro", цінапрод: "priceEuro", price: "priceEuro", цена: "priceEuro",
  закупівля: "costPriceEuro", закупка: "costPriceEuro", ціназакуп: "costPriceEuro", ціназакупівлі: "costPriceEuro", cost: "costPriceEuro",
  залишок: "quantity", кількість: "quantity", остаток: "quantity", количество: "quantity", quantity: "quantity", qty: "quantity",
};
const resolveHeader = (header: string) => {
  const key = headerKey(header);
  // "Ціна продажу, €" → "цінапродажу" once the currency sign is dropped.
  return HEADER_ALIASES[key] ?? HEADER_ALIASES[key.replace(/(eur|євро|евро|грн|uah)$/, "")];
};

export type ParsedImport = {
  rows: ImportRow[];
  /** Columns the file can change, in the file's order. */
  fields: ImportField[];
  errors: Array<{ line: number; message: string }>;
};

/** Import rows from a parsed CSV table. An empty cell leaves that field as is. */
export function readImportRows(table: string[][]): ParsedImport {
  const errors: ParsedImport["errors"] = [];
  const [header, ...body] = table;
  if (!header) return { rows: [], fields: [], errors: [{ line: 1, message: "Файл порожній" }] };
  const columns = header.map(resolveHeader);
  const codeIndex = columns.indexOf("code");
  if (codeIndex < 0) return { rows: [], fields: [], errors: [{ line: 1, message: "Немає колонки «Код»" }] };
  const fields = IMPORT_FIELDS.filter((field) => columns.includes(field));
  if (fields.length === 0) {
    return { rows: [], fields, errors: [{ line: 1, message: "Немає жодної колонки для зміни (назва, виробник, ціна продажу, закупівля, залишок)" }] };
  }
  if (body.length > MAX_IMPORT_ROWS) {
    return { rows: [], fields, errors: [{ line: 1, message: `Забагато рядків: ${body.length}, максимум ${MAX_IMPORT_ROWS}` }] };
  }
  const seen = new Map<string, number>();
  const rows: ImportRow[] = [];
  body.forEach((cells, index) => {
    const line = index + 2;
    const code = (cells[codeIndex] ?? "").trim();
    if (!code) { errors.push({ line, message: "Порожній код" }); return; }
    const key = code.toLowerCase();
    if (seen.has(key)) { errors.push({ line, message: `Код ${code} уже був у рядку ${seen.get(key)}` }); return; }
    seen.set(key, line);
    const row: ImportRow = { line, code };
    let valid = true;
    columns.forEach((field, column) => {
      if (!field || field === "code") return;
      const raw = (cells[column] ?? "").trim();
      if (!raw) return;
      if (field === "name" || field === "producer") {
        row[field] = raw.replace(/^'(?=[=+\-@])/, "").replace(/\s+/g, " ");
        return;
      }
      const cleaned = raw.replace(/[\s\u00a0€]/g, "");
      const wellFormed = field === "quantity" ? /^\d+$/.test(cleaned) : /^\d+([.,]\d{1,2})?$/.test(cleaned);
      if (!wellFormed) {
        errors.push({ line, message: `${IMPORT_FIELD_LABELS[field]}: «${raw}» — ${field === "quantity" ? "ціле число від 0" : "число від 0, до 2 знаків після коми"}` });
        valid = false;
        return;
      }
      row[field] = Number(cleaned.replace(",", "."));
    });
    if (valid) rows.push(row);
  });
  return { rows, fields, errors };
}

export type ImportChange = { field: ImportField; from: string | number | null; to: string | number };

const sameValue = (field: ImportField, a: unknown, b: unknown) => {
  if (field === "name" || field === "producer") {
    return String(a ?? "").replace(/\s+/g, " ").trim() === String(b ?? "").replace(/\s+/g, " ").trim();
  }
  return Math.abs(Number(a ?? 0) - Number(b ?? 0)) < 0.005;
};

/** What a row would change on a product as 1C holds it now. */
export function diffImportRow(row: ImportRow, current: CatalogCsvProduct): ImportChange[] {
  const changes: ImportChange[] = [];
  for (const field of IMPORT_FIELDS) {
    const next = row[field];
    if (next === undefined) continue;
    const before = current[field] ?? null;
    if (!sameValue(field, before, next)) changes.push({ field, from: before, to: next });
  }
  return changes;
}
