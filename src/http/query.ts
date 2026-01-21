import { ParsedQs } from "qs";

type Op = "eq" | "lt" | "lte" | "gt" | "gte" | "ne";

const OPS: Record<Op, (a: any, b: any) => boolean> = {
  eq: (a, b) => a === b,
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
  ne: (a, b) => a !== b,
};

function coerceValue(v: any): any {
  if (v == null) return v;

  // number?
  const n = Number(v);
  if (!Number.isNaN(n) && String(n) === String(v)) return n;

  // date? (ISO ou parseável)
  const ts = Date.parse(String(v));
  if (!Number.isNaN(ts)) return new Date(ts).toISOString(); // normaliza ISO

  // boolean?
  if (v === "true") return true;
  if (v === "false") return false;

  return v;
}

/**
 * Converte o objeto req.query em:
 * - filtros: Record<field, Array<{op, val}>>
 * - paginação: page/limit
 * - ordenação: sort: string[], order: ('asc'|'desc')[]
 */
export function parseListQuery(query: ParsedQs) {
  const q: Record<string, any> = query as any;

  // paginação
  const page = Math.max(1, Number(q._page ?? 1));
  const limit = Math.max(1, Number(q._limit ?? 10));

  // ordenação (pode ser múltiplo, separado por vírgula)
  const sortFields = (q._sort ? String(q._sort).split(",") : []) as string[];
  const sortOrders = (q._order ? String(q._order).split(",") : []) as Array<"asc" | "desc">;
  const orders: Array<"asc" | "desc"> = sortFields.map((_, i) =>
    (sortOrders[i]?.toLowerCase() === "desc" ? "desc" : "asc")
  );

  // filtros
  // forma 1: field=value (eq)
  // forma 2: field[op]=value
  const filters: Record<string, Array<{ op: Op; val: any }>> = {};

  for (const [key, raw] of Object.entries(q)) {
    if (key.startsWith("_")) continue; // ignora meta

    // field[op] ?
    const m = key.match(/^(?<field>[^\[\]]+)\[(?<op>eq|lt|lte|gt|gte|ne)\]$/);
    if (m?.groups) {
      const field = m.groups.field;
      const op = m.groups.op as Op;
      const val = coerceValue((raw as any)?.toString?.() ?? raw);
      (filters[field] ??= []).push({ op, val });
      continue;
    }

    // default: eq
    const val = coerceValue((raw as any)?.toString?.() ?? raw);
    (filters[key] ??= []).push({ op: "eq", val });
  }

  return { page, limit, sortFields, orders, filters };
}

function compareValues(a: any, b: any): number {
  // normaliza datas ISO e números já coerced
  if (typeof a === "number" && typeof b === "number") return a - b;
  // tenta Date ISO
  const ta = Date.parse(a); const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  // string fallback
  return String(a).localeCompare(String(b));
}

export function applyFilters<T extends Record<string, any>>(rows: T[], filters: Record<string, Array<{ op: Op; val: any }>>): T[] {
  if (!filters || Object.keys(filters).length === 0) return rows;
  return rows.filter((row) =>
    Object.entries(filters).every(([field, conds]) => {
      const value = coerceValue(row[field]);
      return conds.every(({ op, val }) => OPS[op](value, val));
    })
  );
}

export function applySort<T extends Record<string, any>>(rows: T[], sortFields: string[], orders: Array<"asc" | "desc">): T[] {
  if (!sortFields.length) return rows;
  return [...rows].sort((a, b) => {
    for (let i = 0; i < sortFields.length; i++) {
      const f = sortFields[i];
      const dir = orders[i] ?? "asc";
      const cmp = compareValues(a[f], b[f]);
      if (cmp !== 0) return dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
}

export function applyPagination<T>(rows: T[], page: number, limit: number) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const current = Math.min(page, pages);
  const start = (current - 1) * limit;
  const end = start + limit;
  return {
    data: rows.slice(start, end),
    meta: { page: current, limit, total, pages }
  };
}
