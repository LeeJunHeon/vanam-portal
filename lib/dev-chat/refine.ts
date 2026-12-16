// call_api 응답 다듬기(관문에서 받은 뒤에만, 앱 요청은 그대로).
// 순서: where → sort → limit → fields. 결과는 { totalCount, matchedCount, shownCount, items } 로 감싼다.
// 잘못된 인자는 실패로 보지 않고 "다듬기 안내"로 알려 준다. fields 의 없는 필드는 건너뛰고(하나도 없으면 데이터 유지) "있는 필드"를 알려 준다.
// where·sort 에 없는 필드가 있으면 거르지 못한 목록을 넘기지 않고 { totalCount, refineError, availableFields, example } 만 준다.

const OPS = new Set(["eq", "ne", "contains", "gte", "lte", "in"]);
const MAX_LIMIT = 50;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T/;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const GUIDE_KEY = "다듬기 안내";
// 없는 필드인지 볼 때 살펴볼 항목 수
const FIELD_SAMPLE = 50;
// "있는 필드" 안내: 앞쪽 항목 몇 개의 키(한 단계 안쪽까지), 최대 개수
const KNOWN_SAMPLE = 5;
const MAX_KNOWN_FIELDS = 40;
const MISSING_NOTE = "필드 없음";
const REFINE_ERROR = "조건 필드가 없어 거르지 못했습니다. 있는 필드로 다시 부르세요.";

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

/** 비교용 정규화: 소문자로 바꾸고 글자·숫자(한글 포함)만 남긴다(공백·기호 제거). */
export function normalizeText(v: unknown): string {
  return String(v ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** contains: 띄어쓰기·기호를 무시하고 비교한다. 조건 값이 기호뿐이면 소문자로만 비교한다. */
function containsText(fieldValue: unknown, value: unknown): boolean {
  const needle = normalizeText(value);
  if (needle === "") return String(fieldValue ?? "").toLowerCase().includes(String(value ?? "").toLowerCase());
  return normalizeText(fieldValue).includes(needle);
}

/** 항목 하나가 조건 하나를 만족하는지 */
function matches(row: Row, w: RefineWhere): boolean {
  const v = getPath(row, w.field);
  if (w.op === "contains") return containsText(v, w.value);
  if (w.op === "in") return Array.isArray(w.value) && w.value.some((x) => v !== undefined && compare(v, x) === 0);
  if (v === undefined || v === null) return w.op === "ne";
  const c = compare(v, w.value);
  if (w.op === "eq") return c === 0;
  if (w.op === "ne") return c !== 0;
  return w.op === "gte" ? c >= 0 : c <= 0;
}

/** 표본 항목 어디에도 없는 필드인지 */
function missingField(rows: unknown[], field: string): boolean {
  return rows.length > 0 && !rows.slice(0, FIELD_SAMPLE).some((r) => getPath(r, field) !== undefined);
}

/** 있는 필드: 앞쪽 항목의 최상위 키 + 한 단계 안쪽 객체 키(점 표기), 최대 40개. */
export function knownFields(rows: unknown[]): string[] {
  const out = new Set<string>();
  for (const r of rows.slice(0, KNOWN_SAMPLE)) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    for (const [k, v] of Object.entries(r as Row)) {
      out.add(k);
      if (v && typeof v === "object" && !Array.isArray(v)) for (const sub of Object.keys(v as Row)) out.add(`${k}.${sub}`);
    }
  }
  return [...out].slice(0, MAX_KNOWN_FIELDS);
}

/** 다듬는 동안의 안내와 없는 필드 기록 */
interface Guide {
  lines: string[];
  missing: boolean;
  /** where·sort 에서 없던 필드(하나라도 있으면 목록을 넘기지 않는다) */
  condMissing: string[];
}

/** where: 맞는 조건만 적용하고, 잘못된 조건·없는 필드는 건너뛰며 안내에 적는다. */
function applyWhere(rows: Row[], where: RefineWhere[], g: Guide): { rows: Row[]; used: number } {
  const valid: RefineWhere[] = [];
  const missing: string[] = [];
  for (const w of where) {
    if (typeof w.field !== "string" || !OPS.has(w.op)) g.lines.push(`잘못된 조건: ${JSON.stringify(w).slice(0, 80)}`);
    else if (missingField(rows, w.field)) missing.push(w.field);
    else valid.push(w);
  }
  if (missing.length > 0) {
    g.missing = true;
    g.condMissing.push(...missing);
  }
  return { rows: rows.filter((r) => valid.every((w) => matches(r, w))), used: valid.length };
}

/** sort: 빈 값은 뒤로. 필드가 없으면 건너뛴다. */
function applySort(rows: Row[], sort: RefineOptions["sort"], g: Guide): Row[] {
  if (!sort || typeof sort.field !== "string") return rows;
  if (missingField(rows, sort.field)) {
    g.missing = true;
    g.condMissing.push(sort.field);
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

/** 적용할 fields: 있는 것만. 하나도 없으면 빈 배열(= 적용하지 않고 데이터 유지). */
function usableFields(rows: unknown[], fields: string[], g: Guide): string[] {
  if (fields.length === 0) return [];
  const missing = fields.filter((f) => missingField(rows, f));
  if (missing.length === 0) return fields;
  g.missing = true;
  const kept = fields.filter((f) => !missing.includes(f));
  g.lines.push(kept.length > 0 ? `없는 필드: ${missing.join(", ")}` : `없는 필드: ${missing.join(", ")} → fields 를 적용하지 않음(모든 필드 유지)`);
  return kept;
}

/** 객체 안의 배열 필드 중 가장 긴 것(열쇠 앞에 prefix 를 붙인다). */
function longestArray(obj: Row, prefix: string): { rows: Row[]; key: string } | null {
  const arrays = Object.entries(obj).filter(([, v]) => Array.isArray(v)) as [string, Row[]][];
  if (arrays.length === 0) return null;
  const [key, rows] = arrays.reduce((a, b) => (b[1].length > a[1].length ? b : a));
  return { rows, key: prefix + key };
}

/** 다듬을 배열 위치: listPath → 응답 배열 → 최상위 배열 중 가장 긴 것 → 한 단계 안쪽 객체의 배열(예: data.items). */
function locateList(data: unknown, listPath: string | undefined, g: Guide): { rows: Row[]; key: string | null } | null {
  if (listPath) {
    const v = getPath(data, listPath);
    if (Array.isArray(v)) return { rows: v as Row[], key: listPath };
    g.lines.push(`listPath 에 배열이 없음: ${listPath}`);
  }
  if (Array.isArray(data)) return { rows: data as Row[], key: null };
  if (!data || typeof data !== "object") return null;
  const top = longestArray(data as Row, "");
  if (top) return top;
  const inner = Object.entries(data as Row)
    .filter(([, v]) => v && typeof v === "object" && !Array.isArray(v))
    .map(([k, v]) => longestArray(v as Row, `${k}.`))
    .filter((x): x is { rows: Row[]; key: string } => x !== null);
  return inner.length > 0 ? inner.reduce((a, b) => (b.rows.length > a.rows.length ? b : a)) : null;
}

/** 다듬기 전 목록 배열과 그 위치(다듬기와 같은 규칙). 없으면 null. */
export function findList(data: unknown, listPath?: string): { rows: Row[]; key: string | null } | null {
  return locateList(data, listPath, { lines: [], missing: false, condMissing: [] });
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

/** 안내 마무리: 없는 필드가 있었으면 "있는 필드" 한 줄을 더한다. */
function finishGuide(g: Guide, rows: unknown[]): string[] {
  return g.missing ? [...g.lines, `있는 필드: ${knownFields(rows).join(", ")}`] : g.lines;
}

/** 목록이 없는 응답: fields 를 객체 자체의 키에 같은 규칙으로 적용한다. */
function refineObject(data: unknown, fields: string[], g: Guide): RefineResult {
  g.lines.push("목록 없음(배열을 찾지 못함)");
  const obj = data && typeof data === "object" ? (data as Row) : { value: data };
  const use = usableFields([obj], fields, g);
  const picked = use.length > 0 ? pickFields(obj, use) : obj;
  const note = `다듬기: 필드 ${fields.length}, 조건 0, 목록 없음${g.missing ? `, ${MISSING_NOTE}` : ""}`;
  return { data: { ...picked, [GUIDE_KEY]: finishGuide(g, [obj]) }, note };
}

/** where·sort 필드가 없을 때: 항목은 빼고 개수·안내·있는 필드·예시 1건만(예시는 뒤의 shrinkJson 이 줄인다). */
function refineErrorResult(rows: Row[], g: Guide, fieldCount: number): RefineResult {
  const data: Row = { totalCount: rows.length, refineError: REFINE_ERROR, availableFields: knownFields(rows) };
  if (rows.length > 0) data.example = rows[0];
  const note = `다듬기: 필드 ${fieldCount}, 조건 필드 없음(${g.condMissing.join(", ")}), 전체 ${rows.length} → 0, ${MISSING_NOTE}`;
  return { data, note };
}

/** 응답을 다듬는다. 다듬기 인자가 없으면 null. */
export function refineData(data: unknown, opts: RefineOptions | undefined): RefineResult | null {
  if (!opts) return null;
  const g: Guide = { lines: [], missing: false, condMissing: [] };
  const fields = opts.fields ?? [];
  const found = locateList(data, opts.listPath, g);
  if (!found) return refineObject(data, fields, g);
  const total = found.rows.length;
  const where = applyWhere(found.rows, opts.where ?? [], g);
  const sorted = applySort(where.rows, opts.sort, g);
  if (g.condMissing.length > 0) return refineErrorResult(found.rows, g, fields.length);
  const limit = Number.isInteger(opts.limit) && opts.limit! >= 1 && opts.limit! <= MAX_LIMIT ? opts.limit! : undefined;
  if (opts.limit !== undefined && limit === undefined) g.lines.push(`limit 은 1~${MAX_LIMIT} 정수만(무시함)`);
  const limited = limit ? sorted.slice(0, limit) : sorted;
  const use = usableFields(found.rows, fields, g);
  const items = use.length > 0 ? limited.map((r) => pickFields(r, use)) : limited;
  const wrapped: Row = { totalCount: total, matchedCount: where.rows.length, shownCount: items.length, items };
  const guide = finishGuide(g, found.rows);
  if (guide.length > 0) wrapped[GUIDE_KEY] = guide;
  const note = `다듬기: 필드 ${fields.length}, 조건 ${where.used}, 전체 ${total} → ${items.length}${g.missing ? `, ${MISSING_NOTE}` : ""}`;
  return { data: placeWrapped(data, found.key, wrapped), note };
}
