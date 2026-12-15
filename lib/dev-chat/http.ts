// 직원 쿠키로 앱의 화면용 API 를 부른다. 주소는 반드시 주소표 + 경로 검사를 거친다.
import type { DevChatApp } from "@/lib/dev-chat/apps";
import { buildAppUrl } from "@/lib/dev-chat/url-guard";
import { refineData, type RefineOptions } from "@/lib/dev-chat/refine";
import { compactJson, shrinkJson } from "@/lib/dev-chat/shrink";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_REQUEST_MS = 30_000;
const MAX_ERROR_TEXT = 300;
const FILE_RESPONSE_NOTE = "파일 응답은 지원하지 않음";

/** 앱 호출 결과(모델에게 줄 문자열 + 상태 코드) */
export interface AppCallResult {
  status: number;
  content: string;
  /** 응답 다듬기 요약(기록 note 용) */
  note?: string;
}

/** 쓰기 요청의 Origin 값(DEV_CHAT_PUBLIC_ORIGIN, 없으면 NEXTAUTH_URL 의 origin). */
export function publicOrigin(): string {
  const raw = process.env.DEV_CHAT_PUBLIC_ORIGIN?.trim() || process.env.NEXTAUTH_URL?.trim() || "";
  try {
    return raw ? new URL(raw).origin : "";
  } catch {
    return "";
  }
}

/** 요청 머리글을 만든다(쿠키 + 쓰기면 Origin·Content-Type). */
function buildHeaders(method: string, cookieHeader: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json", Cookie: cookieHeader };
  if (WRITE_METHODS.has(method)) {
    headers["Content-Type"] = "application/json";
    const origin = publicOrigin();
    if (origin) headers.Origin = origin;
  }
  return headers;
}

/** 오류 응답에서 error 문구만 꺼낸다. */
function errorText(data: unknown): string {
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    const msg = d.error ?? d.message ?? d.detail;
    if (typeof msg === "string") return msg.slice(0, MAX_ERROR_TEXT);
    if (msg !== undefined) return JSON.stringify(msg).slice(0, MAX_ERROR_TEXT);
  }
  return "";
}

/**
 * 응답을 모델용 문자열로 바꾼다(JSON 이 아니면 내용 대신 안내만).
 * compactMaxChars 가 있으면(사용법 안내) 빈 값만 지우고, 없으면 (다듬기 인자가 있으면 먼저 다듬고) 단계별로 줄인다.
 */
async function readResponse(res: Response, compactMaxChars?: number, refine?: RefineOptions): Promise<Omit<AppCallResult, "status">> {
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("json")) {
    await res.body?.cancel();
    return { content: JSON.stringify({ status: res.status, note: FILE_RESPONSE_NOTE }) };
  }
  const data: unknown = await res.json().catch(() => null);
  if (res.status >= 400) return { content: JSON.stringify({ status: res.status, error: errorText(data) }) };
  if (compactMaxChars) return { content: `{"status":${res.status},"data":${compactJson(data, compactMaxChars)}}` };
  const refined = refineData(data, refine);
  const text = shrinkJson(refined ? refined.data : data);
  return { content: `{"status":${res.status},"data":${text}}`, note: refined?.note };
}

/**
 * 앱 API 를 부른다. 주소가 검사를 통과하지 못하면 부르지 않는다.
 * 다른 주소로 넘겨 주는 응답(3xx)은 따라가지 않는다(쿠키가 새지 않게).
 */
export async function callAppApi(
  app: DevChatApp,
  method: string,
  path: string,
  options: {
    query?: unknown;
    body?: unknown;
    cookieHeader: string;
    remainingMs: number;
    compactMaxChars?: number;
    /** 받은 뒤 다듬기(앱으로 가는 요청에는 영향 없음) */
    refine?: RefineOptions;
  },
): Promise<AppCallResult> {
  const url = buildAppUrl(app, path, options.query);
  if (!url) return { status: 400, content: JSON.stringify({ error: "허용되지 않는 경로입니다." }) };
  const res = await fetch(url, {
    method,
    headers: buildHeaders(method, options.cookieHeader),
    body: WRITE_METHODS.has(method) ? JSON.stringify(options.body ?? {}) : undefined,
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(Math.max(1000, Math.min(options.remainingMs, MAX_REQUEST_MS))),
  });
  return { status: res.status, ...(await readResponse(res, options.compactMaxChars, options.refine)) };
}
