// 모델이 준 경로로 주소를 만들 때의 안전 검사.
// 경로는 "/api/" 로 시작해야 하고, 경로 이동·다른 주소로 새는 문자는 모두 거절한다.
import type { DevChatApp } from "@/lib/dev-chat/apps";

const API_PREFIX = "/api/";
// .., //, ://, 백슬래시, 제어문자, 쿼리·조각 문자, 인코딩된 . / \ 를 거절한다
const FORBIDDEN_PATH_RE = /\.\.|\/\/|:\/\/|\\|[\u0000-\u001f\u007f]|[?#]|%2e|%2f|%5c/i;

/** 경로 검사 결과 */
export type PathCheck = { ok: true } | { ok: false; error: string };

/** 모델이 준 경로가 안전한지 확인한다. */
export function checkApiPath(path: unknown): PathCheck {
  if (typeof path !== "string" || path === "") {
    return { ok: false, error: "경로가 비어 있습니다." };
  }
  if (!path.startsWith(API_PREFIX)) {
    return { ok: false, error: "경로는 /api/ 로 시작해야 합니다." };
  }
  if (FORBIDDEN_PATH_RE.test(path)) {
    return { ok: false, error: "허용되지 않는 문자가 들어 있는 경로입니다." };
  }
  return { ok: true };
}

/** 쿼리 객체를 URLSearchParams 에 넣는다(문자열·숫자·불리언과 그 배열만). */
function appendQuery(url: URL, query: unknown): void {
  if (!query || typeof query !== "object" || Array.isArray(query)) return;
  for (const [key, raw] of Object.entries(query as Record<string, unknown>)) {
    const values = Array.isArray(raw) ? raw : [raw];
    for (const v of values) {
      if (["string", "number", "boolean"].includes(typeof v)) url.searchParams.append(key, String(v));
    }
  }
}

/**
 * 앱 내부 주소 + 경로(+쿼리)로 최종 URL 을 만든다.
 * 만든 뒤 origin 과 앱 base 경로가 주소표와 같은지 다시 확인한다.
 */
export function buildAppUrl(app: DevChatApp, path: string, query?: unknown): URL | null {
  if (!checkApiPath(path).ok) return null;
  let base: URL;
  let url: URL;
  try {
    base = new URL(app.internalUrl);
    url = new URL(app.internalUrl + path);
  } catch {
    return null;
  }
  const basePath = base.pathname.replace(/\/+$/, "");
  if (url.origin !== base.origin) return null;
  if (!url.pathname.startsWith(basePath + API_PREFIX)) return null;
  appendQuery(url, query);
  return url;
}
