// get_api_catalog 도구: 목록(전체 한 줄 목록)·상세 조회, 경로 형식 통일(base 제거·복원), 경로 안내.
import { appBase, findDevChatApp, type DevChatApp } from "@/lib/dev-chat/apps";
import {
  catalogListView,
  catalogRepeatView,
  rawPathOf,
  similarPaths,
  stripBase,
  toCatalogEntries,
  type CatalogEntry,
} from "@/lib/dev-chat/catalog-search";
import { callAppApi } from "@/lib/dev-chat/http";
import type { RunContext, ToolOutcome } from "@/lib/dev-chat/types";

export const CATALOG_PATH = "/api/api-catalog";
// 사용법 상세는 일반 응답보다 넉넉하게 넘긴다(빈 값만 제거)
const CATALOG_MAX_CHARS = 24_000;
// 목록 원본은 관문 안에서만 쓰고 다듬어 넘기므로 자르지 않는다
const CATALOG_RAW_MAX_CHARS = 2_000_000;
// 사용법은 코드에서 만든 정보라 직원마다 같다 → 서버 메모리에 앱별로 잠깐 보관해 다른 요청에서도 쓴다
const SHARED_CATALOG_TTL_MS = 10 * 60 * 1000;
const sharedCatalogs = new Map<string, { entries: CatalogEntry[]; expiresAt: number }>();
const UNKNOWN_APP = "알 수 없는 앱입니다. 지시문의 앱 목록에서 key 를 확인하세요.";
const PATH_HINT_HEAD = "경로는 목록에 나온 그대로(앱 기준 /api/...) 쓰세요.";

/** 모델이 준 경로를 앱 기준(/api/...)으로 맞춘다(base 를 붙였으면 뗀다). */
export function toAppPath(app: DevChatApp, path: string): string {
  return stripBase(path, appBase(app));
}

/** 이번 요청 보관함에 넣는다. */
function keepInRequest(ctx: RunContext, appKey: string, entries: CatalogEntry[]): void {
  if (!ctx.catalogCache) ctx.catalogCache = new Map();
  ctx.catalogCache.set(appKey, entries);
}

/** 서버 보관본(10분 안)이 있으면 돌려준다. */
function sharedCatalog(appKey: string, now: number = Date.now()): CatalogEntry[] | null {
  const hit = sharedCatalogs.get(appKey);
  if (!hit) return null;
  if (hit.expiresAt > now) return hit.entries;
  sharedCatalogs.delete(appKey);
  return null;
}

/** 점검용: 서버 보관본을 비운다. */
export function clearSharedCatalogs(): void {
  sharedCatalogs.clear();
}

/**
 * 앱 목록 원본을 받는다: 이번 요청 보관함 → 서버 보관본(10분) → 앱에 요청(이 요청 직원의 쿠키).
 * 앱에서 받은 것은 두 보관함에 넣는다.
 */
export async function loadCatalogEntries(
  app: DevChatApp,
  ctx: RunContext,
): Promise<{ entries?: CatalogEntry[]; error?: string; status?: number }> {
  const cached = ctx.catalogCache?.get(app.key) ?? sharedCatalog(app.key);
  if (cached) {
    keepInRequest(ctx, app.key, cached);
    return { entries: cached, status: 200 };
  }
  const r = await callAppApi(app, "GET", CATALOG_PATH, {
    cookieHeader: ctx.cookieHeader,
    remainingMs: ctx.deadline - Date.now(),
    compactMaxChars: CATALOG_RAW_MAX_CHARS,
  });
  if (r.status !== 200) return { error: r.content, status: r.status };
  const parsed = JSON.parse(r.content) as { data?: unknown };
  const entries = toCatalogEntries(parsed.data, appBase(app));
  keepInRequest(ctx, app.key, entries);
  if (entries.length > 0) sharedCatalogs.set(app.key, { entries, expiresAt: Date.now() + SHARED_CATALOG_TTL_MS });
  return { entries, status: r.status };
}

/** 경로 안내 문구: 그 앱 목록에서 가장 비슷한 경로 1~3개를 예로 든다(목록을 못 받으면 안내만). */
export async function pathHint(app: DevChatApp, path: string, ctx: RunContext): Promise<string> {
  try {
    const { entries } = await loadCatalogEntries(app, ctx);
    const examples = entries && entries.length > 0 ? similarPaths(entries, path) : [];
    return examples.length > 0 ? `${PATH_HINT_HEAD} 예: ${examples.join(", ")}` : PATH_HINT_HEAD;
  } catch {
    return PATH_HINT_HEAD;
  }
}

/** 모델용 오류 JSON 에 hint 를 더한다(JSON 이 아니면 감싸서). */
export function withHint(content: string, hint: string): string {
  try {
    const v: unknown = JSON.parse(content);
    if (v && typeof v === "object" && !Array.isArray(v)) return JSON.stringify({ ...(v as object), hint });
  } catch {
    // JSON 이 아니면 아래에서 감싼다
  }
  return JSON.stringify({ error: content, hint });
}

/** 목록 모드: 그 앱 API 전체를 한 줄씩(keyword 는 맞는 줄을 위로). 같은 요청에서 다시 부르면 짧게 준다. */
async function catalogList(app: DevChatApp, args: Record<string, unknown>, ctx: RunContext): Promise<ToolOutcome> {
  const started = Date.now();
  const loaded = await loadCatalogEntries(app, ctx);
  const meta = { appKey: app.key, method: "GET", path: CATALOG_PATH, status: loaded.status ?? 200, durationMs: Date.now() - started };
  if (!loaded.entries) return { content: loaded.error ?? "{}", ...meta };
  const keyword = typeof args.keyword === "string" ? args.keyword : undefined;
  if (!ctx.catalogListed) ctx.catalogListed = new Set();
  const repeat = ctx.catalogListed.has(app.key);
  ctx.catalogListed.add(app.key);
  const view = repeat ? catalogRepeatView : catalogListView;
  return { content: view(app.key, loaded.entries, keyword), ...meta };
}

/** 상세 응답 속 path 값을 앱 기준으로 바꾼다. */
function normalizeDetail(content: string, base: string): string {
  return base ? content.split(`"path":"${base}/api/`).join(`"path":"/api/`) : content;
}

/** 상세 모드: 앱에는 목록 원본 형식의 경로로 묻고, 모델에게는 앱 기준 경로로 준다. */
async function catalogDetail(app: DevChatApp, path: string, method: unknown, ctx: RunContext): Promise<ToolOutcome> {
  const appPath = toAppPath(app, path);
  const loaded = await loadCatalogEntries(app, ctx).catch(() => ({ entries: undefined }));
  const query: Record<string, string> = { path: (loaded.entries && rawPathOf(loaded.entries, appPath)) ?? appPath };
  if (typeof method === "string" && method) query.method = method.toUpperCase();
  const started = Date.now();
  const r = await callAppApi(app, "GET", CATALOG_PATH, {
    query,
    cookieHeader: ctx.cookieHeader,
    remainingMs: ctx.deadline - started,
    compactMaxChars: CATALOG_MAX_CHARS,
  });
  const meta = { appKey: app.key, method: "GET", path: CATALOG_PATH, status: r.status, durationMs: Date.now() - started };
  if (r.status === 404) return { content: withHint(r.content, await pathHint(app, appPath, ctx)), ...meta };
  return { content: normalizeDetail(r.content, appBase(app)), ...meta };
}

/** get_api_catalog: path 가 없으면 목록, 있으면 상세. */
export async function getApiCatalog(args: Record<string, unknown>, ctx: RunContext): Promise<ToolOutcome> {
  const app = findDevChatApp(args.app);
  if (!app) return { content: JSON.stringify({ error: UNKNOWN_APP }) };
  if (typeof args.path !== "string" || !args.path) return catalogList(app, args, ctx);
  return catalogDetail(app, args.path, args.method, ctx);
}
