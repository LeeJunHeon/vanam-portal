// 목록에 없는 경로 미리 거절: call_api 의 (method, 앱 기준 path)가 받은 목록 어느 줄과 맞는지 본다.
// 동적 부분: [id]·{rid}·{id} 는 한 구간, [...x]·[[...x]]·{x:path} 는 나머지 구간 전체.
import { similarPaths, type CatalogEntry } from "@/lib/dev-chat/catalog-search";

const REST_SEGMENT_RE = /^\[\[?\.\.\.[^\]]+\]\]?$|^\{[^}]+:path\}$/;
const ONE_SEGMENT_RE = /^\[[^\]]+\]$|^\{[^}]+\}$/;
const NOT_LISTED = "목록에 없는 경로입니다";

/** 목록 경로 하나를 정규식으로 바꾼다. */
export function catalogPathRegex(path: string): RegExp {
  const parts = path.split("/").map((seg) => {
    if (REST_SEGMENT_RE.test(seg)) return ".+";
    if (ONE_SEGMENT_RE.test(seg)) return "[^/]+";
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return new RegExp(`^${parts.join("/")}/?$`);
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

/** 거절 문구(맞으면 null): "목록에 없는 경로입니다. 비슷한 경로: …" */
export function notListedError(entries: CatalogEntry[], method: string, path: string): string | null {
  const m = matchCatalog(entries, method, path);
  if (m.kind === "ok") return null;
  const head = m.kind === "method" ? `${NOT_LISTED}(이 경로는 ${m.methods.join("·")} 만).` : `${NOT_LISTED}.`;
  const similar = similarPaths(entries, path);
  return similar.length > 0 ? `${head} 비슷한 경로: ${similar.join(", ")}` : head;
}
