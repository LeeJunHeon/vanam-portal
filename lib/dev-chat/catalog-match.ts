// 목록에 없는 경로 미리 거절: call_api 의 (method, 앱 기준 path)가 받은 목록 어느 줄과 맞는지 본다.
// 동적 부분: [id]·{rid}·{id} 는 한 구간, [...x]·[[...x]]·{x:path} 는 나머지 구간 전체.
import { catalogLine, type CatalogEntry } from "@/lib/dev-chat/catalog-search";

const REST_SEGMENT_RE = /^\[\[?\.\.\.[^\]]+\]\]?$|^\{[^}]+:path\}$/;
const ONE_SEGMENT_RE = /^\[[^\]]+\]$|^\{[^}]+\}$/;
const NOT_LISTED = "목록에 없는 경로입니다";
const SIMILAR_COUNT = 3;
// 경로 낱말에서 뺄 것(모든 경로에 있는 말)
const COMMON_WORDS = new Set(["api", ""]);
const PATH_WEIGHT = 2;
const SUMMARY_WEIGHT = 1;
const METHOD_BONUS = 1;

/** 목록 경로 하나를 정규식으로 바꾼다. */
export function catalogPathRegex(path: string): RegExp {
  const parts = path.split("/").map((seg) => {
    if (REST_SEGMENT_RE.test(seg)) return ".+";
    if (ONE_SEGMENT_RE.test(seg)) return "[^/]+";
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return new RegExp(`^${parts.join("/")}/?$`);
}

/** (method, path)에 맞는 목록 항목(없으면 null). */
export function findCatalogEntry(entries: CatalogEntry[], method: string, path: string): CatalogEntry | null {
  return entries.find((e) => (e.method === "" || e.method === method) && catalogPathRegex(e.path).test(path)) ?? null;
}

/** 맞춰 본 결과: ok(맞음), method(경로는 맞는데 method 가 다름), none(경로가 없음) */
export type CatalogMatch = { kind: "ok" } | { kind: "method"; methods: string[] } | { kind: "none" };

/** (method, path)가 목록과 맞는지 본다. method 를 모르는 줄("")은 어떤 method 와도 맞는다. */
export function matchCatalog(entries: CatalogEntry[], method: string, path: string): CatalogMatch {
  const samePath = entries.filter((e) => catalogPathRegex(e.path).test(path));
  if (samePath.length === 0) return { kind: "none" };
  if (samePath.some((e) => e.method === "" || e.method === method)) return { kind: "ok" };
  return { kind: "method", methods: [...new Set(samePath.map((e) => e.method))] };
}

/** 경로 낱말(/·- ·_ 로 나눔, 소문자, 동적 구간·api 제외) */
function pathWords(path: string): string[] {
  return path
    .toLowerCase()
    .split(/[/\-_]+/)
    .filter((w) => !COMMON_WORDS.has(w) && !/^[[{]/.test(w));
}

/** 요약 낱말(공백·문장부호로 나눔, 소문자) */
function summaryWords(summary: string): Set<string> {
  return new Set(summary.toLowerCase().split(/[\s,.·()?&=:/\-—]+/).filter((w) => w.length > 1));
}

/** 목록에서 비슷한 항목 최대 3개: 경로 낱말 겹침(2점) + 요약 낱말 겹침(1점) + 같은 method(1점). 한 줄 형식(요약 포함). */
export function similarEntries(entries: CatalogEntry[], method: string, path: string, count: number = SIMILAR_COUNT): string[] {
  const words = pathWords(path);
  const scored = entries.map((e, idx) => {
    const ew = new Set(pathWords(e.path));
    const sw = summaryWords(e.summary);
    let score = 0;
    for (const w of words) score += ew.has(w) ? PATH_WEIGHT : sw.has(w) ? SUMMARY_WEIGHT : 0;
    return { e, idx, score: score > 0 && e.method === method ? score + METHOD_BONUS : score };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, count)
    .map((x) => catalogLine(x.e));
}

/** 거절 문구(맞으면 null): "목록에 없는 경로입니다. 비슷한 경로: GET /api/x — 요약; …" */
export function notListedError(entries: CatalogEntry[], method: string, path: string): string | null {
  const m = matchCatalog(entries, method, path);
  if (m.kind === "ok") return null;
  const head = m.kind === "method" ? `${NOT_LISTED}(이 경로는 ${m.methods.join("·")} 만).` : `${NOT_LISTED}.`;
  const similar = similarEntries(entries, method, path);
  return similar.length > 0 ? `${head} 비슷한 경로: ${similar.join("; ")}` : head;
}
