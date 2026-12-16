// 검색 0건 보완: GET 의 검색용 쿼리(q 등)로 0건이 오면 관문이 검색어 없이 한 번 더 받아 직접 거른다.
// 거를 때는 낱말마다 띄어쓰기·기호를 무시하고(글자·숫자만, 한글 포함) 항목의 문자열 값(최상위 + 한 단계 안쪽)과 비교한다.
import { findList, normalizeText } from "@/lib/dev-chat/refine";
import type { ApiRequest } from "@/lib/dev-chat/types";

export const SEARCH_KEYS = ["q", "query", "search", "keyword", "keywords", "name", "title"];
export const SEARCH_RETRY_NOTE = "검색 0건 → 검색어 없이 다시";
const GUIDE_KEY = "검색 안내";
const TITLES_KEY = "앞쪽 항목 제목";
const TITLE_COUNT = 5;
const TITLE_CHARS = 60;
// 제목류 필드 이름
const TITLE_KEY_RE = /title|name|subject|제목|이름|명$/i;

type Row = Record<string, unknown>;

/** 검색어 없이 다시 부를 때 쓸 값: 검색어(여러 개면 이어 붙임)와 검색용 값을 뺀 쿼리 */
export interface SearchQuery {
  term: string;
  rest: Record<string, unknown>;
}

/** GET 이고 쿼리에 검색용 값이 있으면 검색어와 나머지 쿼리, 아니면 null. */
export function searchQuery(req: ApiRequest): SearchQuery | null {
  if (req.method !== "GET" || !req.query || typeof req.query !== "object" || Array.isArray(req.query)) return null;
  const keys = SEARCH_KEYS.filter((k) => typeof req.query![k] === "string" && (req.query![k] as string).trim() !== "");
  if (keys.length === 0) return null;
  const rest = Object.fromEntries(Object.entries(req.query).filter(([k]) => !keys.includes(k)));
  return { term: keys.map((k) => (req.query![k] as string).trim()).join(" "), rest };
}

/** 검색어 낱말(공백으로 나눈 뒤 정규화, 빈 것 제외) */
export function searchWords(term: string): string[] {
  return term.split(/\s+/).map(normalizeText).filter(Boolean);
}

/** 항목의 문자열 값(최상위 + 한 단계 안쪽 객체)을 정규화해 이어 붙인다. */
export function rowText(row: unknown): string {
  if (!row || typeof row !== "object") return normalizeText(row);
  const parts: string[] = [];
  for (const v of Object.values(row as Row)) {
    if (typeof v === "string") parts.push(v);
    else if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const inner of Object.values(v as Row)) if (typeof inner === "string") parts.push(inner);
    }
  }
  return parts.map(normalizeText).join("|");
}

/** 모든 낱말이 항목 글에 들어 있으면 맞는 항목 */
export function matchesSearch(row: unknown, words: string[]): boolean {
  const text = rowText(row);
  return words.every((w) => text.includes(w));
}

/** 항목 하나의 제목류 값(없으면 첫 문자열 값) */
function titleOf(row: unknown): string | null {
  if (!row || typeof row !== "object") return null;
  const entries = Object.entries(row as Row).filter(([, v]) => typeof v === "string" && v !== "") as [string, string][];
  const hit = entries.find(([k]) => TITLE_KEY_RE.test(k)) ?? entries[0];
  return hit ? hit[1].slice(0, TITLE_CHARS) : null;
}

/** 목록 자리에 거른 배열을 넣는다(최상위 배열이면 배열 자체). */
function replaceList(data: unknown, key: string | null, rows: Row[]): unknown {
  if (key === null) return rows;
  const parts = key.split(".");
  const copy: Row = { ...(data as Row) };
  let cur = copy;
  for (const p of parts.slice(0, -1)) {
    cur[p] = { ...(cur[p] as Row) };
    cur = cur[p] as Row;
  }
  cur[parts[parts.length - 1]] = rows;
  return copy;
}

/** 검색어 없이 받은 응답을 거르는 함수와 그 안내(다듬기 전에 쓴다). */
export function searchPrefilter(term: string, listPath?: string): (data: unknown) => { data: unknown; notes: Row } {
  return (data) => {
    const found = findList(data, listPath);
    if (!found) return { data, notes: { [GUIDE_KEY]: `앱 검색('${term}')은 0건이었고, 검색어 없이 받은 응답에서 목록을 찾지 못했습니다.` } };
    const words = searchWords(term);
    const kept = found.rows.filter((r) => matchesSearch(r, words));
    const total = found.rows.length;
    if (kept.length > 0) {
      const guide = `앱 검색('${term}')은 0건이라 검색어 없이 받아 띄어쓰기·기호를 무시하고 다시 걸렀습니다: ${kept.length}건(전체 ${total}건 중)`;
      return { data: replaceList(data, found.key, kept), notes: { [GUIDE_KEY]: guide } };
    }
    const titles = found.rows.slice(0, TITLE_COUNT).map(titleOf).filter((t): t is string => t !== null);
    const guide = `앱 검색('${term}')은 0건이었고, 검색어 없이 받아도 맞는 항목이 없습니다(전체 ${total}건)`;
    return { data: replaceList(data, found.key, kept), notes: { [GUIDE_KEY]: guide, [TITLES_KEY]: titles } };
  };
}
