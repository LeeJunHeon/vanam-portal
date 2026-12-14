// API 사용법 목록을 관문에서 걸러 모델에게 작게 넘긴다(앱 쪽 api-catalog 는 그대로).
// 목록 항목은 path·method·summary 첫 줄(60자)만. keyword 로 찾거나, 많으면 경로 묶음만 준다.

const MAX_RESULTS = 30;
const SUMMARY_CHARS = 60;
const MANY_NOTE = "항목이 많아 경로 묶음만 보여 줍니다. keyword 로 다시 찾으세요(한국어·영어 경로 이름 둘 다 시도).";
const NONE_NOTE = "맞는 항목이 없습니다. 다른 낱말(한국어·영어 경로 이름)로 한 번 더 찾으세요.";

/** 목록 항목 하나(모델에게 주는 모양) */
export interface CatalogEntry {
  path: string;
  method: string;
  summary: string;
}

/** 앱 api-catalog 목록 응답에서 항목을 꺼낸다(형식이 다르면 빈 목록). */
export function toCatalogEntries(data: unknown): CatalogEntry[] {
  const items = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((i): i is Record<string, unknown> => !!i && typeof i === "object" && typeof (i as { path?: unknown }).path === "string")
    .map((i) => {
      const method = Array.isArray(i.methods) ? i.methods.join(",") : String(i.method ?? "");
      const first = String(i.summary ?? "").split("\n")[0].trim();
      return { path: String(i.path), method, summary: first.slice(0, SUMMARY_CHARS) };
    });
}

/** 낱말 목록(공백·쉼표로 나눔, 소문자) */
function keywordWords(keyword: string): string[] {
  return keyword.toLowerCase().split(/[\s,]+/).filter(Boolean);
}

/** keyword 로 찾는다: 낱말 하나라도 맞으면 포함, 많이 맞는 순, 최대 30개. */
export function searchCatalog(entries: CatalogEntry[], keyword: string): CatalogEntry[] {
  const words = keywordWords(keyword);
  if (words.length === 0) return [];
  return entries
    .map((e, idx) => {
      const hay = `${e.path} ${e.summary}`.toLowerCase();
      return { e, idx, score: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, MAX_RESULTS)
    .map((x) => x.e);
}

/** 경로 첫 부분(/api/xxx)별 개수 묶음 */
export function groupCatalog(entries: CatalogEntry[]): { prefix: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const prefix = e.path.split("/").slice(0, 3).join("/");
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  return [...counts.entries()].map(([prefix, count]) => ({ prefix, count }));
}

/** 모델에게 줄 목록 응답을 만든다. */
export function catalogListView(entries: CatalogEntry[], keyword?: string): Record<string, unknown> {
  const total = entries.length;
  if (keyword && keyword.trim()) {
    const items = searchCatalog(entries, keyword);
    return items.length > 0 ? { total, keyword, items } : { total, keyword, items: [], note: NONE_NOTE };
  }
  if (total <= MAX_RESULTS) return { total, items: entries };
  return { total, groups: groupCatalog(entries), note: MANY_NOTE };
}
