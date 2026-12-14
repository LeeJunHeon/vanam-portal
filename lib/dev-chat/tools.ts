// 개발자용 챗봇 도구 2개: get_api_catalog, call_api (앱 목록은 지시문에 있다)
import { findDevChatApp } from "@/lib/dev-chat/apps";
import { blockedReason } from "@/lib/dev-chat/blocklist";
import { catalogListView, toCatalogEntries, type CatalogEntry } from "@/lib/dev-chat/catalog-search";
import { callAppApi } from "@/lib/dev-chat/http";
import { savePending } from "@/lib/dev-chat/pending";
import { checkApiPath } from "@/lib/dev-chat/url-guard";
import type { ApiRequest, RunContext, ToolCall, ToolOutcome } from "@/lib/dev-chat/types";

const CATALOG_PATH = "/api/api-catalog";
// 사용법 상세는 일반 응답보다 넉넉하게 넘긴다(빈 값만 제거)
const CATALOG_MAX_CHARS = 24_000;
// 목록 원본은 관문 안에서만 쓰고 걸러서 넘기므로 자르지 않는다
const CATALOG_RAW_MAX_CHARS = 2_000_000;
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const CONFIRM_METHODS = new Set(["PUT", "PATCH", "DELETE"]);

/** 모델에게 알려 줄 도구 정의(OpenAI 호환 형식) */
export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "get_api_catalog",
      description: "앱의 화면용 API 사용법. keyword 로 목록을 찾고(path·method·요약), path+method 를 주면 상세(query·body·source).",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "앱 key" },
          keyword: { type: "string", description: "찾을 낱말(여러 개는 띄어 씀, 예: \"연차 annual-leave\")" },
          path: { type: "string", description: "예: /api/logs" },
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
        },
        required: ["app"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "call_api",
      description: "로그인한 직원 권한으로 앱의 화면용 API 를 부른다. PUT/PATCH/DELETE 는 사용자 확인 후 실행된다.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "앱 key" },
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
          path: { type: "string", description: "/api/ 로 시작하는 경로(동적 부분은 실제 값으로 채움)" },
          query: { type: "object", description: "쿼리 값" },
          body: { type: "object", description: "JSON 본문" },
        },
        required: ["app", "method", "path"],
      },
    },
  },
];

/** 도구 인자(JSON 문자열)를 객체로 읽는다. 실패하면 빈 객체. */
function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(typeof raw === "string" ? raw : "{}");
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 오류를 모델용 문자열로 만든다. */
function fail(error: string, extra: Partial<ToolOutcome> = {}): ToolOutcome {
  return { content: JSON.stringify({ error }), ...extra };
}

/** get_api_catalog: 그 앱의 /api/api-catalog 를 직원 쿠키로 조회한다. */
async function getApiCatalog(args: Record<string, unknown>, ctx: RunContext): Promise<ToolOutcome> {
  const app = findDevChatApp(args.app);
  if (!app) return fail("알 수 없는 앱입니다. 지시문의 앱 목록에서 key 를 확인하세요.");
  if (typeof args.path !== "string" || !args.path) return getCatalogList(app.key, args, ctx);
  const query: Record<string, string> = { path: args.path };
  if (typeof args.method === "string" && args.method) query.method = args.method.toUpperCase();
  const started = Date.now();
  const r = await callAppApi(app, "GET", CATALOG_PATH, {
    query,
    cookieHeader: ctx.cookieHeader,
    remainingMs: ctx.deadline - started,
    compactMaxChars: CATALOG_MAX_CHARS,
  });
  const meta = { appKey: app.key, method: "GET", path: CATALOG_PATH, status: r.status };
  return { content: r.content, ...meta, durationMs: Date.now() - started };
}

/** 앱 목록 원본을 받는다(같은 요청 안에서는 메모리에 둔 것을 다시 쓴다). 실패하면 오류 문자열. */
async function loadCatalogEntries(appKey: string, ctx: RunContext): Promise<{ entries?: CatalogEntry[]; error?: string; status?: number }> {
  const cached = ctx.catalogCache?.get(appKey);
  if (cached) return { entries: cached };
  const app = findDevChatApp(appKey);
  if (!app) return { error: JSON.stringify({ error: "알 수 없는 앱입니다." }) };
  const r = await callAppApi(app, "GET", CATALOG_PATH, {
    cookieHeader: ctx.cookieHeader,
    remainingMs: ctx.deadline - Date.now(),
    compactMaxChars: CATALOG_RAW_MAX_CHARS,
  });
  if (r.status !== 200) return { error: r.content, status: r.status };
  const parsed = JSON.parse(r.content) as { data?: unknown };
  const entries = toCatalogEntries(parsed.data);
  if (!ctx.catalogCache) ctx.catalogCache = new Map();
  ctx.catalogCache.set(appKey, entries);
  return { entries, status: r.status };
}

/** 목록 모드: keyword 로 찾거나, 많으면 경로 묶음만 넘긴다. */
async function getCatalogList(appKey: string, args: Record<string, unknown>, ctx: RunContext): Promise<ToolOutcome> {
  const started = Date.now();
  const loaded = await loadCatalogEntries(appKey, ctx);
  const meta = { appKey, method: "GET", path: CATALOG_PATH, status: loaded.status ?? 200, durationMs: Date.now() - started };
  if (!loaded.entries) return { content: loaded.error ?? "{}", ...meta };
  const keyword = typeof args.keyword === "string" ? args.keyword : undefined;
  return { content: JSON.stringify({ status: 200, data: catalogListView(loaded.entries, keyword) }), ...meta };
}

/** call_api 인자를 검사해 요청으로 만든다. 문제가 있으면 오류 문구. */
export function validateCall(args: Record<string, unknown>): ApiRequest | string {
  const app = findDevChatApp(args.app);
  if (!app) return "알 수 없는 앱입니다. 지시문의 앱 목록에서 key 를 확인하세요.";
  const method = typeof args.method === "string" ? args.method.toUpperCase() : "";
  if (!ALLOWED_METHODS.has(method)) return "허용되지 않는 메서드입니다.";
  const pathCheck = checkApiPath(args.path);
  if (!pathCheck.ok) return pathCheck.error;
  const path = args.path as string;
  const reason = blockedReason(app.key, path);
  if (reason) return `차단된 경로입니다(${reason}).`;
  return { app: app.key, method, path, query: args.query as Record<string, unknown>, body: args.body };
}

/** 검사를 마친 요청을 실제로 실행한다(보류 실행에도 쓴다). */
export async function executeRequest(req: ApiRequest, ctx: RunContext): Promise<ToolOutcome> {
  const app = findDevChatApp(req.app);
  if (!app) return fail("알 수 없는 앱입니다.");
  const started = Date.now();
  const r = await callAppApi(app, req.method, req.path, {
    query: req.query,
    body: req.body,
    cookieHeader: ctx.cookieHeader,
    remainingMs: ctx.deadline - started,
  });
  const meta = { appKey: app.key, method: req.method, path: req.path, status: r.status };
  return { content: r.content, ...meta, durationMs: Date.now() - started };
}

/** call_api: GET·POST 는 바로 실행, PUT/PATCH/DELETE 는 보류로 저장하고 확인을 요청한다. */
async function callApi(args: Record<string, unknown>, ctx: RunContext): Promise<ToolOutcome> {
  const req = validateCall(args);
  if (typeof req === "string") return fail(req, { appKey: String(args.app ?? ""), path: String(args.path ?? "") });
  if (!CONFIRM_METHODS.has(req.method)) return executeRequest(req, ctx);
  savePending(ctx.userEmail, ctx.conversationId, req);
  return {
    content: JSON.stringify({
      status: "confirmation_required",
      message: "사용자 확인 필요: 무엇을 바꾸는지 한 문장으로 묻고 답을 끝내세요. 사용자가 동의하면 관문이 이 요청을 그대로 실행합니다.",
    }),
    appKey: req.app,
    method: req.method,
    path: req.path,
  };
}

/** 도구 호출 하나를 실행한다. 예상 못 한 오류도 모델용 문구로 바꾼다. */
export async function runTool(call: ToolCall, ctx: RunContext): Promise<ToolOutcome> {
  const args = parseArgs(call.function.arguments);
  try {
    if (call.function.name === "get_api_catalog") return await getApiCatalog(args, ctx);
    if (call.function.name === "call_api") return await callApi(args, ctx);
    return fail("알 수 없는 도구입니다.");
  } catch (error) {
    const timeout = error instanceof Error && error.name === "TimeoutError";
    return fail(timeout ? "앱 응답 시간이 초과되었습니다." : "앱 호출 중 오류가 났습니다.");
  }
}

/** 진행 표시용 단계 문구(예: "장비 관리 조회: GET /api/equipment"). 앱 이름은 주소표 이름. */
export function describeToolCall(call: ToolCall): string {
  const args = parseArgs(call.function.arguments);
  const appName = findDevChatApp(args.app)?.name ?? String(args.app ?? "앱");
  if (call.function.name === "get_api_catalog") return `${appName} 사용법 확인`;
  if (call.function.name !== "call_api") return "도구 실행";
  const method = typeof args.method === "string" ? args.method.toUpperCase() : "";
  if (CONFIRM_METHODS.has(method)) return "수정 확인 대기";
  const label = method === "GET" ? "조회" : "요청";
  return `${appName} ${label}: ${method} ${String(args.path ?? "")}`;
}
