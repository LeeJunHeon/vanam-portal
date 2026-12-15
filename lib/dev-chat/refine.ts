// call_api 응답 다듬기(관문에서 받은 뒤에만, 앱 요청은 그대로).
// 순서: where → sort → limit → fields. 결과는 { totalCount, matchedCount, shownCount, items } 로 감싼다.
// 잘못된 인자는 실패로 보지 않고 "다듬기 안내"로 알려 준다.

const OPS = new Set(["eq", "ne", "contains", "gte", "lte", "in"]);
const MAX_LIMIT = 50;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T/;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const GUIDE_KEY = "다듬기 안내";
// 없는 필드인지 볼 때 살펴볼 항목 수
const FIELD_SAMPLE = 50;

/** 조건 하나 */
export interface RefineWhere {
  field: string;
  op: string;
  value: unknown;
}

/** 다듬기 인자(모두 선택) */
export interface RefineOptions {
  fields?: string[];
  where?: RefineWhere[];
  sort?: { field: string; order?: string };
  limit?: number;
  listPath?: string;
}

/** 다듬은 결과와 기록용 요약 */
export interface RefineResult {
  data: unknown;
  note: string;
}

type Row = Record<string, unknown>;

/** 도구 인자에서 다듬기 인자만 꺼낸다(하나도 없으면 undefined). */
export function parseRefine(args: Record<string, unknown>): RefineOptions | undefined {
  const o: RefineOptions = {};
  if (Array.isArray(args.fields)) o.fields = args.fields.filter((f): f is string => typeof f === "string" && f !== "");
  if (Array.isArray(args.where)) o.where = args.where.filter((w): w is RefineWhere => !!w && typeof w === "object");
  if (args.sort && typeof args.sort === "object") o.sort = args.sort as RefineOptions["sort"];
  if (args.limit !== undefined) o.limit = Number(args.limit);
  if (typeof args.listPath === "string" && args.listPath) o.listPath = args.listPath;
  return Object.keys(o).length > 0 ? o : undefined;
}

/** 점 표기 경로로 값을 꺼낸다(예: "order.jobName"). */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Row)[key];
  }
  return cur;
}

/** ISO 날짜시각이면 한국 시각 날짜(YYYY-MM-DD), 아니면 그대로 문자열. */
export function kstDateOf(v: unknown): string {
  const s = String(v);
  if (!DATETIME_RE.test(s)) return s.slice(0, 10);
  const t = Date.parse(s);
  return Number.isNaN(t) ? s.slice(0, 10) : new Date(t + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 두 값 비교(-1·0·1). 조건 값이 날짜면 날짜끼리, 둘 다 숫자면 숫자로, 아니면 문자열. */
function compare(fieldValue: unknown, value: unknown): number {
  if (typeof value === "string" && DATE_RE.test(value)) {
    const d = kstDateOf(fieldValue);
    return d < value ? -1 : d > value ? 1 : 0;
  }
  const a = Number(fieldValue);
  const b = Number(value);
  if (fieldValue !== "" && value !== "" && fieldValue !== null && !Number.isNaN(a) && !Number.isNaN(b) && typeof fieldValue !== "boolean") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const x = String(fieldValue);
  const y = String(value);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** 항목 하나가 조건 하나를 만족하는지 */
function matches(row: Row, w: RefineWhere): boolean {
  const v = getPath(row, w.field);
  if (w.op === "contains") return String(v ?? "").toLowerCase().includes(String(w.value ?? "").toLowerCase());
  if (w.op === "in") return Array.isArray(w.value) && w.value.some((x) => v !== undefined && compare(v, x) === 0);
  if (v === undefined || v === null) return w.op === "ne";
  const c = compare(v, w.value);
  if (w.op === "eq") return c === 0;
  if (w.op === "ne") return c !== 0;
  return w.op === "gte" ? c >= 0 : c <= 0;
}

/** 표본 항목 어디에도 없는 필드인지 */
function missingField(rows: Row[], field: string): boolean {
  return rows.length > 0 && !rows.slice(0, FIELD_SAMPLE).some((r) => getPath(r, field) !== undefined);
}

/** where: 맞는 조건만 적용하고 잘못된 조건은 안내에 적는다. */
function applyWhere(rows: Row[], where: RefineWhere[], guide: string[]): { rows: Row[]; used: number } {
  const valid: RefineWhere[] = [];
  for (const w of where) {
    if (typeof w.field !== "string" || !OPS.has(w.op)) guide.push(`잘못된 조건: ${JSON.stringify(w).slice(0, 80)}`);
    else if (missingField(rows, w.field)) guide.push(`없는 필드(조건): ${w.field}`);
    else valid.push(w);
  }
  return { rows: rows.filter((r) => valid.every((w) => matches(r, w))), used: valid.length };
}

/** sort: 빈 값은 뒤로. */
function applySort(rows: Row[], sort: RefineOptions["sort"], guide: string[]): Row[] {
  if (!sort || typeof sort.field !== "string") return rows;
  if (missingField(rows, sort.field)) {
    guide.push(`없는 필드(정렬): ${sort.field}`);
    return rows;
  }
  const dir = sort.order === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const x = getPath(a, sort.field);
    const y = getPath(b, sort.field);
    if (x === undefined || x === null) return 1;
    if (y === undefined || y === null) return -1;
    return compare(x, y) * dir;
  });
}

/** fields: 점 표기 이름을 그대로 열쇠로 남긴다. */
function pickFields(row: unknown, fields: string[]): Row {
  const out: Row = {};
  for (const f of fields) {
    const v = getPath(row, f);
    if (v !== undefined) out[f] = v;
  }
  return out;
}

/** 다듬을 배열 위치: listPath, 응답이 배열이면 그 자체, 객체면 최상위 배열 필드 중 가장 긴 것. */
function locateList(data: unknown, listPath: string | undefined, guide: string[]): { rows: Row[]; key: string | null } | null {
  if (listPath) {
    const v = getPath(data, listPath);
    if (Array.isArray(v)) return { rows: v as Row[], key: listPath };
    guide.push(`listPath 에 배열이 없음: ${listPath}`);
  }
  if (Array.isArray(data)) return { rows: data as Row[], key: null };
  if (!data || typeof data !== "object") return null;
  const arrays = Object.entries(data as Row).filter(([, v]) => Array.isArray(v)) as [string, Row[]][];
  if (arrays.length === 0) return null;
  const [key, rows] = arrays.reduce((a, b) => (b[1].length > a[1].length ? b : a));
  return { rows, key };
}

/** 배열 자리에 감싼 결과를 넣는다(최상위 열쇠면 다른 최상위 값은 그대로, 안쪽 경로면 그 자리에). */
function placeWrapped(data: unknown, key: string | null, wrapped: Row): unknown {
  if (key === null) return wrapped;
  const parts = key.split(".");
  if (parts.length === 1) {
    const { [key]: _list, ...rest } = data as Row;
    void _list;
    return { ...rest, ...wrapped };
  }
  const copy: Row = { ...(data as Row) };
  let cur = copy;
  for (const p of parts.slice(0, -1)) {
    cur[p] = { ...(cur[p] as Row) };
    cur = cur[p] as Row;
  }
  cur[parts[parts.length - 1]] = wrapped;
  return copy;
}

/** 응답을 다듬는다. 다듬기 인자가 없으면 그대로. */
export function refineData(data: unknown, opts: RefineOptions | undefined): RefineResult | null {
  if (!opts) return null;
  const guide: string[] = [];
  const fields = opts.fields ?? [];
  const found = locateList(data, opts.listPath, guide);
  if (!found) {
    guide.push("목록 배열을 찾지 못해 필드만 골랐습니다.");
    const picked = fields.length > 0 && data && typeof data === "object" ? pickFields(data, fields) : data;
    return { data: { ...(picked as Row), [GUIDE_KEY]: guide }, note: `다듬기: 필드 ${fields.length}, 조건 0, 목록 없음` };
  }
  const total = found.rows.length;
  const where = applyWhere(found.rows, opts.where ?? [], guide);
  const sorted = applySort(where.rows, opts.sort, guide);
  const limit = Number.isInteger(opts.limit) && opts.limit! >= 1 && opts.limit! <= MAX_LIMIT ? opts.limit! : undefined;
  if (opts.limit !== undefined && limit === undefined) guide.push(`limit 은 1~${MAX_LIMIT} 정수만(무시함)`);
  const limited = limit ? sorted.slice(0, limit) : sorted;
  const missing = fields.filter((f) => missingField(found.rows, f));
  if (missing.length > 0) guide.push(`없는 필드: ${missing.join(", ")}`);
  const items = fields.length > 0 && missing.length < fields.length ? limited.map((r) => pickFields(r, fields)) : limited;
  const wrapped: Row = { totalCount: total, matchedCount: where.rows.length, shownCount: items.length, items };
  if (guide.length > 0) wrapped[GUIDE_KEY] = guide;
  return {
    data: placeWrapped(data, found.key, wrapped),
    note: `다듬기: 필드 ${fields.length}, 조건 ${where.used}, 전체 ${total} → ${items.length}`,
  };
}
