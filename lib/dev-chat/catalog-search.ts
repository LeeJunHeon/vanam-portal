// API 사용법 목록을 관문에서 다듬어 모델에게 넘긴다(앱 쪽 api-catalog 는 그대로).
// - 경로 형식 통일: 앱이 base 를 붙여 주는 경로(/translator/api/...)는 base 를 떼서 앱 기준 /api/... 로 바꾼다.
// - 목록은 전체를 경로순 한 줄씩("GET /api/x — 요약 [관리자]"), keyword 는 맞는 줄을 위로 올릴 뿐 숨기지 않는다.
// - 같은 요청에서 다시 부르면 짧게: keyword 가 맞는 줄 최대 15줄, 아니면 "method 경로" 만.

const SUMMARY_CHARS = 40;
const SHORT_SUMMARY_CHARS = 30;
// 목록이 이 글자 수를 넘으면 요약을 30자로 줄인다
const LIST_MAX_CHARS = 8000;
const API_SEGMENT = "/api/";
const ADMIN_MARK = " [관리자]";
const SIMILAR_COUNT = 3;
const REPEAT_HEAD = "이미 받은 목록입니다. 경로를 알면 바로 부르세요(틀리면 관문이 비슷한 경로를 알려 줌).";
const REPEAT_MAX_LINES = 15;

/** 목록 항목 하나(method 하나당 한 항목) */
export interface CatalogEntry {
  /** 앱 기준 경로(/api/...) */
  path: string;
  /** 앱 목록 원본에 실제로 있던 경로(base 포함일 수 있음) — 상세 조회를 앱에 보낼 때 쓴다 */
  rawPath: string;
  method: string;
  summary: string;
  admin: boolean;
}

/** 경로가 base + "/api/" 로 시작하면 base 를 뗀다(그 밖에는 그대로). */
export function stripBase(path: string, base: string): string {
  return base && path.startsWith(base + API_SEGMENT) ? path.slice(base.length) : path;
}

/** 요약 앞에 경로가 되풀이돼 있으면(예: "GET /api/x?year= — 설명") 떼고 쿼리·설명만 남긴다. */
function cleanSummary(summary: string, rawPath: string): string {
  const first = summary.split("\n")[0].trim();
  const m = first.match(/^(?:(?:GET|POST|PUT|PATCH|DELETE)(?:\s*[,/]\s*(?:GET|POST|PUT|PATCH|DELETE))*:?\s+)?(\S+)(.*)$/);
  if (!m || !rawPath || !m[1].startsWith(rawPath)) return first;
  const rest = m[1].slice(rawPath.length);
  if (rest !== "" && !rest.startsWith("?")) return first;
  return (rest + m[2]).replace(/^[\s—:-]+/, "").trim();
}

/** 항목 하나의 method 목록(methods 배열 또는 method 문자열). */
function methodsOf(i: Record<string, unknown>): string[] {
  const raw = Array.isArray(i.methods) ? i.methods : [i.method];
  const out = raw.filter((m): m is string => typeof m === "string" && m !== "").map((m) => m.toUpperCase());
  return out.length > 0 ? out : [""];
}

/** 앱 api-catalog 목록 응답에서 항목을 꺼낸다(형식이 다르면 빈 목록). 경로순 정렬. */
export function toCatalogEntries(data: unknown, base: string): CatalogEntry[] {
  const items = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const out: CatalogEntry[] = [];
  for (const i of items) {
    if (!i || typeof i !== "object" || typeof (i as { path?: unknown }).path !== "string") continue;
    const rec = i as Record<string, unknown>;
    const rawPath = rec.path as string;
    const summary = cleanSummary(String(rec.summary ?? ""), rawPath);
    for (const method of methodsOf(rec)) {
      out.push({ path: stripBase(rawPath, base), rawPath, method, summary, admin: rec.adminCheck === true });
    }
  }
  return out.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path < b.path ? -1 : 1));
}

/** 한 줄: "GET /api/x — 요약 [관리자]" */
export function catalogLine(e: CatalogEntry, summaryChars: number = SUMMARY_CHARS): string {
  const summary = e.summary.slice(0, summaryChars);
  return `${e.method} ${e.path}${summary ? ` — ${summary}` : ""}${e.admin ? ADMIN_MARK : ""}`;
}

/** 낱말 목록(공백·쉼표로 나눔, 소문자) */
function keywordWords(keyword: string | undefined): string[] {
  return (keyword ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
}

/** keyword 로 순서를 바꾼다: 맞는 낱말이 많은 줄이 위, 나머지는 경로순 그대로 아래. 맞은 개수도 준다. */
export function orderByKeyword(entries: CatalogEntry[], keyword?: string): { ordered: CatalogEntry[]; matched: number } {
  const words = keywordWords(keyword);
  if (words.length === 0) return { ordered: entries, matched: 0 };
  const scored = entries.map((e, idx) => {
    const hay = `${e.path} ${e.summary}`.toLowerCase();
    return { e, idx, score: words.filter((w) => hay.includes(w)).length };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return { ordered: scored.map((x) => x.e), matched: scored.filter((x) => x.score > 0).length };
}

/** 모델에게 줄 목록 글(머리 한 줄 + 한 줄 목록). 8,000자를 넘으면 요약을 30자로 줄인다. */
export function catalogListView(appKey: string, entries: CatalogEntry[], keyword?: string): string {
  const { ordered, matched } = orderByKeyword(entries, keyword);
  const head = keyword?.trim()
    ? `[${appKey} API 목록 ${entries.length}개] "${keyword.trim()}" 맞는 ${matched}줄을 위에, 나머지는 경로순`
    : `[${appKey} API 목록 ${entries.length}개] 경로순`;
  const build = (chars: number): string => [head, ...ordered.map((e) => catalogLine(e, chars))].join("\n");
  const full = build(SUMMARY_CHARS);
  return full.length > LIST_MAX_CHARS ? build(SHORT_SUMMARY_CHARS) : full;
}

/** 같은 요청의 두 번째 목록: keyword 가 맞으면 그 줄(최대 15줄), 아니면 "method 경로" 만(요약 없이). */
export function catalogRepeatView(appKey: string, entries: CatalogEntry[], keyword?: string): string {
  const kw = keyword?.trim() ?? "";
  const { ordered, matched } = orderByKeyword(entries, kw);
  if (kw && matched > 0) {
    const shown = ordered.slice(0, Math.min(matched, REPEAT_MAX_LINES));
    return [REPEAT_HEAD, `[${appKey}] "${kw}" 맞는 ${matched}줄 중 ${shown.length}줄`, ...shown.map((e) => catalogLine(e))].join("\n");
  }
  const head = `[${appKey} API ${entries.length}개] 경로만${kw ? ` ("${kw}" 맞는 줄 없음)` : ""}`;
  return [REPEAT_HEAD, head, ...entries.map((e) => `${e.method} ${e.path}`)].join("\n");
}

/** 두 경로가 얼마나 비슷한지: 같은 낱말(경로 조각) 수 + 앞에서부터 같은 조각 수. */
function similarity(a: string, b: string): number {
  const pa = a.toLowerCase().split("/").filter(Boolean);
  const pb = b.toLowerCase().split("/").filter(Boolean);
  let prefix = 0;
  while (prefix < pa.length && prefix < pb.length && pa[prefix] === pb[prefix]) prefix += 1;
  const shared = pa.filter((s) => s !== "api" && pb.some((t) => t.includes(s) || s.includes(t))).length;
  return shared * 2 + prefix;
}

/** 목록에서 경로가 가장 비슷한 것 1~3개(같은 경로는 한 번만). */
export function similarPaths(entries: CatalogEntry[], path: string, count: number = SIMILAR_COUNT): string[] {
  const unique = [...new Set(entries.map((e) => e.path))];
  const scored = unique
    .map((p, idx) => ({ p, idx, score: similarity(path, p) }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
  // 앞의 /api 만 같은 것(점수 1 이하)은 더 비슷한 것이 있으면 뺀다
  const related = scored.filter((x) => x.score > 1);
  return (related.length > 0 ? related : scored).slice(0, count).map((x) => x.p);
}

/** 앱 기준 경로의 원본 형식(목록 원본에 있던 그대로). 목록에 없으면 null. */
export function rawPathOf(entries: CatalogEntry[], path: string): string | null {
  return entries.find((e) => e.path === path)?.rawPath ?? null;
}
