// 개발자용 챗봇 도구 2개: get_api_catalog, call_api (앱 목록은 지시문에 있다)
import { findDevChatApp } from "@/lib/dev-chat/apps";
import { blockedReason } from "@/lib/dev-chat/blocklist";
import { findCatalogEntry, notListedError } from "@/lib/dev-chat/catalog-match";
import type { CatalogEntry } from "@/lib/dev-chat/catalog-search";
import { getApiCatalog, loadCatalogEntries, pathHint, toAppPath, withHint } from "@/lib/dev-chat/catalog-tool";
import { rememberApi } from "@/lib/dev-chat/conv-memo";
import { callAppApi, type Prefilter } from "@/lib/dev-chat/http";
import { savePending } from "@/lib/dev-chat/pending";
import { parseRefine } from "@/lib/dev-chat/refine";
import { SEARCH_RETRY_NOTE, searchPrefilter, searchQuery } from "@/lib/dev-chat/search-retry";
import { checkApiPath } from "@/lib/dev-chat/url-guard";
import type { ApiRequest, RunContext, ToolCall, ToolOutcome } from "@/lib/dev-chat/types";

// 같은 요청이 이만큼 실패하면 그다음부터는 부르지 않는다
const MAX_SAME_FAILURES = 2;
const REPEAT_BLOCK_MESSAGE = "같은 요청이 두 번 실패했습니다. 목록을 다시 보고 다른 API 를 고르거나 사용자에게 설명하세요";
const REPEAT_BLOCK_NOTE = "반복 차단";
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const CONFIRM_METHODS = new Set(["PUT", "PATCH", "DELETE"]);
// 확인 필요 결과에 넣는 요청 요약 최대 글자 수
const REQUEST_SUMMARY_CHARS = 300;

/** 모델에게 알려 줄 도구 정의(OpenAI 호환 형식) */
export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "get_api_catalog",
      description: "앱의 화면용 API 사용법. path 없이 부르면 그 앱 API 전체 한 줄 목록(method path — 요약 [관리자]), path+method 를 주면 상세(query·body·source).",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "앱 key" },
          keyword: { type: "string", description: "선택: 맞는 줄을 목록 맨 위로 올릴 낱말(나머지도 다 보임)" },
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
      description:
        "직원 권한으로 앱 화면용 API 를 부른다. PUT/PATCH/DELETE 는 사용자 확인 후 실행. fields·where·sort·limit 은 받은 뒤 관문이 다듬는다.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "앱 key" },
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
          path: { type: "string", description: "목록에 나온 그대로의 /api/ 경로(동적 부분은 실제 값으로 채움)" },
          query: { type: "object", description: "쿼리 값" },
          body: { type: "object", description: "JSON 본문" },
          fields: { type: "array", items: { type: "string" }, description: "남길 필드(이름을 알 때만, 예: order.jobName)" },
          where: {
            type: "array",
            description: "[{field,op,value}] op: eq|ne|contains|gte|lte|in, 날짜 YYYY-MM-DD 는 KST 로 비교",
            items: { type: "object" },
          },
          sort: { type: "object", description: "{field, order: asc|desc}" },
          limit: { type: "integer", description: "1~50" },
          listPath: { type: "string", description: "목록 배열 위치(보통 생략)" },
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

/** call_api 인자를 검사해 요청으로 만든다. 문제가 있으면 오류 문구. 경로는 base 를 뗀 앱 기준으로 검사한다. */
export function validateCall(args: Record<string, unknown>): ApiRequest | string {
  const app = findDevChatApp(args.app);
  if (!app) return "알 수 없는 앱입니다. 지시문의 앱 목록에서 key 를 확인하세요.";
  const method = typeof args.method === "string" ? args.method.toUpperCase() : "";
  if (!ALLOWED_METHODS.has(method)) return "허용되지 않는 메서드입니다.";
  const path = typeof args.path === "string" ? toAppPath(app, args.path) : args.path;
  const pathCheck = checkApiPath(path);
  if (!pathCheck.ok) return pathCheck.error;
  const reason = blockedReason(app.key, path as string);
  if (reason) return `차단된 경로입니다(${reason}).`;
  const req: ApiRequest = { app: app.key, method, path: path as string, query: args.query as Record<string, unknown>, body: args.body };
  const refine = parseRefine(args);
  return refine ? { ...req, refine } : req;
}

/** 검사를 마친 요청을 실제로 실행한다(보류 실행에도 쓴다). prefilter 는 검색 0건 보완 때만. */
export async function executeRequest(req: ApiRequest, ctx: RunContext, prefilter?: Prefilter): Promise<ToolOutcome> {
  const app = findDevChatApp(req.app);
  if (!app) return fail("알 수 없는 앱입니다.");
  const started = Date.now();
  const r = await callAppApi(app, req.method, req.path, {
    query: req.query,
    body: req.body,
    cookieHeader: ctx.cookieHeader,
    remainingMs: ctx.deadline - started,
    refine: req.refine,
    prefilter,
  });
  const meta = { appKey: app.key, method: req.method, path: req.path, status: r.status, note: r.note, listCount: r.listCount };
  return { content: r.content, ...meta, durationMs: Date.now() - started };
}

/** 관문 거절 결과: 경로 문제면 비슷한 경로 안내를 붙인다. */
async function rejectCall(error: string, args: Record<string, unknown>, ctx: RunContext): Promise<ToolOutcome> {
  const app = findDevChatApp(args.app);
  const rawPath = typeof args.path === "string" ? args.path : "";
  const path = app ? toAppPath(app, rawPath) : rawPath;
  const extra = { appKey: String(args.app ?? ""), path, rejected: true };
  if (!app || checkApiPath(path).ok) return fail(error, extra);
  return { content: withHint(JSON.stringify({ error }), await pathHint(app, path, ctx)), ...extra };
}

/** 그 앱 사용법(모델 입력에는 넣지 않음). 이번 요청·서버 보관본이 없으면 이 직원의 쿠키로 받는다. 못 받으면 null. */
async function gateCatalog(appKey: string, ctx: RunContext): Promise<CatalogEntry[] | null> {
  const app = findDevChatApp(appKey);
  if (!app) return null;
  try {
    const { entries } = await loadCatalogEntries(app, ctx);
    return entries && entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

/** 성공한 GET 을 이번 대화 기억에 남긴다(사용법 경로·요약·쓴 fields). */
function rememberGet(req: ApiRequest, entries: CatalogEntry[] | null, ctx: RunContext): void {
  const entry = entries ? findCatalogEntry(entries, req.method, req.path) : null;
  rememberApi(ctx.userEmail, ctx.conversationId, {
    app: req.app,
    path: entry?.path ?? req.path,
    summary: entry?.summary ?? "",
    fields: req.refine?.fields,
  });
}

/** 관문 검사(경로·차단 목록·사용법): 통과하면 요청, 아니면 거절 문구. */
async function checkCall(args: Record<string, unknown>, ctx: RunContext): Promise<{ req: ApiRequest; entries: CatalogEntry[] | null } | string> {
  const req = validateCall(args);
  if (typeof req === "string") return req;
  const entries = await gateCatalog(req.app, ctx);
  const notListed = entries ? notListedError(entries, req.method, req.path) : null;
  return notListed ?? { req, entries };
}

/**
 * 검색 0건 보완: GET 의 검색용 값으로 목록이 0건이면 그 값만 빼고 한 번 더 부른 뒤 관문이 거른다(한 요청에 한 번).
 * 재호출도 같은 관문 검사를 거친다. 다시 부르지 않았으면 null, 불렀으면 결과와 기록 행.
 */
export async function retryWithoutSearch(req: ApiRequest, args: Record<string, unknown>, first: ToolOutcome, ctx: RunContext): Promise<ToolOutcome | null> {
  const search = searchQuery(req);
  if (!search || first.listCount !== 0 || ctx.searchRetried) return null;
  ctx.searchRetried = true;
  const base = { appKey: req.app, method: req.method, path: req.path };
  const checked = await checkCall({ ...args, query: search.rest }, ctx);
  if (typeof checked === "string") return { ...first, extraLogs: [{ ...base, note: `${SEARCH_RETRY_NOTE}: 관문 거절(${checked})` }] };
  const r = await executeRequest(checked.req, ctx, searchPrefilter(search.term, checked.req.refine?.listPath));
  const log = { ...base, status: r.status, durationMs: r.durationMs, note: [SEARCH_RETRY_NOTE, r.note].filter(Boolean).join(", ") };
  const ok = r.status !== undefined && r.status >= 200 && r.status < 300;
  return ok ? { ...first, content: r.content, extraLogs: [log] } : { ...first, extraLogs: [log] };
}

/** 확인 필요 결과에 넣는 요청 요약(method·앱 기준 path·query·body, 300자 이내) */
export function requestSummary(req: ApiRequest): string {
  const parts = [`${req.method} ${req.path}`];
  if (req.query && Object.keys(req.query).length > 0) parts.push(`query=${JSON.stringify(req.query)}`);
  if (req.body !== undefined) parts.push(`body=${JSON.stringify(req.body)}`);
  const text = parts.join(" ");
  return text.length > REQUEST_SUMMARY_CHARS ? `${text.slice(0, REQUEST_SUMMARY_CHARS - 1)}…` : text;
}

/** call_api: GET·POST 는 바로 실행, PUT/PATCH/DELETE 는 보류로 저장하고 확인을 요청한다. 404 면 경로 안내를 붙인다. */
async function callApi(args: Record<string, unknown>, ctx: RunContext): Promise<ToolOutcome> {
  const req = validateCall(args);
  if (typeof req === "string") return rejectCall(req, args, ctx);
  const entries = await gateCatalog(req.app, ctx);
  const notListed = entries ? notListedError(entries, req.method, req.path) : null;
  if (notListed) return fail(notListed, { appKey: req.app, method: req.method, path: req.path, rejected: true });
  if (!CONFIRM_METHODS.has(req.method)) {
    const outcome = await executeRequest(req, ctx);
    const ok = outcome.status !== undefined && outcome.status >= 200 && outcome.status < 300;
    if (ok && req.method === "GET") rememberGet(req, entries, ctx);
    const retried = ok ? await retryWithoutSearch(req, args, outcome, ctx) : null;
    if (retried) return retried;
    const app = findDevChatApp(req.app);
    if (outcome.status !== 404 || !app) return outcome;
    return { ...outcome, content: withHint(outcome.content, await pathHint(app, req.path, ctx)) };
  }
  savePending(ctx.userEmail, ctx.conversationId, req);
  return {
    content: JSON.stringify({
      status: "confirmation_required",
      message: "사용자 확인 필요: 무엇을·무엇으로·언제부터·계속 적용인지 한 문장으로 묻고 답을 끝내세요. 사용자가 동의하면 관문이 이 요청을 그대로 실행합니다.",
      request: requestSummary(req),
    }),
    appKey: req.app,
    method: req.method,
    path: req.path,
  };
}

/** 반복 실패를 세는 열쇠: 도구·앱·method·앱 기준 경로 */
export function failureKey(name: string, args: Record<string, unknown>): string {
  const app = findDevChatApp(args.app);
  const rawPath = typeof args.path === "string" ? args.path : "";
  const path = app ? toAppPath(app, rawPath) : rawPath;
  const method = typeof args.method === "string" ? args.method.toUpperCase() : "";
  return `${name}|${String(args.app ?? "")}|${method}|${path}`;
}

/** 4xx 응답이거나 관문이 거절한 결과인지 */
function isFailure(outcome: ToolOutcome): boolean {
  return outcome.rejected === true || (outcome.status !== undefined && outcome.status >= 400 && outcome.status < 500);
}

/** 같은 요청이 두 번 실패했으면 부르지 않고, 아니면 실행한 뒤 실패를 센다. */
async function guarded(key: string, ctx: RunContext, run: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
  if (!ctx.failCounts) ctx.failCounts = new Map();
  const count = ctx.failCounts.get(key) ?? 0;
  if (count >= MAX_SAME_FAILURES) return fail(REPEAT_BLOCK_MESSAGE, { note: REPEAT_BLOCK_NOTE });
  const outcome = await run();
  if (isFailure(outcome)) ctx.failCounts.set(key, count + 1);
  return outcome;
}

/** 도구 호출 하나를 실행한다. 예상 못 한 오류도 모델용 문구로 바꾼다. */
export async function runTool(call: ToolCall, ctx: RunContext): Promise<ToolOutcome> {
  const args = parseArgs(call.function.arguments);
  try {
    const name = call.function.name;
    if (name === "get_api_catalog" && typeof args.path !== "string") return await getApiCatalog(args, ctx);
    if (name === "get_api_catalog") return await guarded(failureKey(name, args), ctx, () => getApiCatalog(args, ctx));
    if (name === "call_api") return await guarded(failureKey(name, args), ctx, () => callApi(args, ctx));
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
