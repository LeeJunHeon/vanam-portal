// 앱 응답 JSON 을 모델에게 넘기기 좋게 줄인다.
// 6000자를 넘으면 배열은 앞 20개만 남기고 전체 개수를 함께 알려 준다.

export const MAX_JSON_CHARS = 6000;
const KEEP_ITEMS = 20;
const CUT_MARK = "…(잘림)";

/** 배열을 앞 20개로 줄이고 전체 개수를 붙인다(안쪽까지 재귀). */
function shrinkValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    const kept = value.slice(0, KEEP_ITEMS).map(shrinkValue);
    if (value.length <= KEEP_ITEMS) return kept;
    return { totalCount: value.length, shownCount: KEEP_ITEMS, items: kept };
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = shrinkValue(v);
    return out;
  }
  return value;
}

/** 값을 JSON 문자열로 만들되 길면 줄인다. 그래도 길면 글자 수로 자른다. */
export function shrinkJson(value: unknown, maxChars: number = MAX_JSON_CHARS): string {
  const full = JSON.stringify(value) ?? "null";
  if (full.length <= maxChars) return full;
  const reduced = JSON.stringify(shrinkValue(value)) ?? "null";
  if (reduced.length <= maxChars) return reduced;
  return reduced.slice(0, maxChars) + CUT_MARK;
}
