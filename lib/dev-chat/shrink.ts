// 앱 응답 JSON 을 모델에게 넘기기 좋게 줄인다.
// 순서: (1) 빈 값 제거 (2) 긴 문자열 자르기 (3) 배열 앞 20개 (4) 그래도 길면 배열 10개·5개 (5) 글자 수 자르기.
// 줄였으면 { truncated: true, reduced: "무엇을 줄였는지", data } 로 감싸 모델이 잘린 것을 알게 한다.

export const MAX_JSON_CHARS = 6000;
const MAX_STRING_CHARS = 200;
const ARRAY_STEPS = [20, 10, 5];
const STRING_MARK = "…";
const CUT_MARK = "…(잘림)";

/** 줄이는 동안 바뀐 것이 있는지 기록한다. */
interface Change {
  changed: boolean;
}

/** 값이 비었는지(null·""·빈 배열·빈 객체). */
function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  return typeof v === "object" && Object.keys(v as object).length === 0;
}

/** (1) 객체 안의 빈 값 필드를 안쪽부터 지운다(배열 원소는 지우지 않는다). */
function dropEmptyIn(v: unknown, ch: Change): unknown {
  if (Array.isArray(v)) return v.map((x) => dropEmptyIn(x, ch));
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    const x = dropEmptyIn(raw, ch);
    if (isEmpty(x)) ch.changed = true;
    else out[k] = x;
  }
  return out;
}

/** (2) 200자 넘는 문자열을 자른다. */
function clipStrings(v: unknown, ch: Change): unknown {
  if (typeof v === "string") {
    if (v.length <= MAX_STRING_CHARS) return v;
    ch.changed = true;
    return v.slice(0, MAX_STRING_CHARS) + STRING_MARK;
  }
  if (Array.isArray(v)) return v.map((x) => clipStrings(x, ch));
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = clipStrings(x, ch);
  return out;
}

/** (3)(4) 배열을 앞 n 개로 줄이고 전체 개수를 붙인다(안쪽까지). */
function limitArrays(v: unknown, n: number, ch: Change): unknown {
  if (Array.isArray(v)) {
    const kept = v.slice(0, n).map((x) => limitArrays(x, n, ch));
    if (v.length <= n) return kept;
    ch.changed = true;
    return { totalCount: v.length, shownCount: n, items: kept };
  }
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = limitArrays(x, n, ch);
  return out;
}

/** 빈 값만 지운다(사용법 안내 응답용). */
export function dropEmpty(value: unknown): unknown {
  const v = dropEmptyIn(value, { changed: false });
  return v === undefined ? null : v;
}

/** 줄인 결과를 문자열로 만든다(줄였으면 표시를 붙인다). */
function wrap(data: unknown, reduced: string[]): string {
  if (reduced.length === 0) return JSON.stringify(data) ?? "null";
  return JSON.stringify({ truncated: true, reduced: reduced.join(", "), data });
}

/** 단계별로 줄여 maxChars 안에 들어오게 한다. */
export function shrinkJson(value: unknown, maxChars: number = MAX_JSON_CHARS): string {
  const reduced: string[] = [];
  const c1: Change = { changed: false };
  const c2: Change = { changed: false };
  const base = clipStrings(dropEmptyIn(value, c1) ?? null, c2);
  if (c1.changed) reduced.push("빈 값 제거");
  if (c2.changed) reduced.push(`긴 글 ${MAX_STRING_CHARS}자`);
  let out = "";
  for (const n of ARRAY_STEPS) {
    const ch: Change = { changed: false };
    const data = limitArrays(base, n, ch);
    out = wrap(data, ch.changed ? [...reduced, `배열 ${n}개`] : reduced);
    if (out.length <= maxChars) return out;
  }
  return out.slice(0, maxChars) + CUT_MARK;
}

/** 빈 값만 지운 결과를 문자열로(사용법 안내 응답용, 표시 없음). 마지막 안전장치로만 글자 수를 자른다. */
export function compactJson(value: unknown, maxChars: number): string {
  const out = JSON.stringify(dropEmpty(value)) ?? "null";
  return out.length <= maxChars ? out : out.slice(0, maxChars) + CUT_MARK;
}
