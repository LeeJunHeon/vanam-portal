// 모델 연결 — 계정의 AI 실행 API(OpenAI 호환 tool calling)를 부른다.
// CF_ACCOUNT_ID·CF_AI_TOKEN 이 없으면 호출하지 않는다(포털 다른 기능에는 영향 없음).
import { readModelStream, StreamFallback, type DeltaHandler, type StreamResult } from "@/lib/dev-chat/stream";
import type { ChatMessage, ToolCall } from "@/lib/dev-chat/types";

const API_BASE = "https://api.cloudflare.com/client/v4/accounts";
const DEFAULT_MODEL = "@cf/openai/gpt-oss-120b";
const MAX_TOKENS = 1500;
const REASONING_EFFORT = "low";
const MAX_CALL_MS = 60_000;
const MAX_ERROR_DETAIL = 300;
export const NOT_CONFIGURED_MESSAGE = "개발자 챗봇 설정이 되어 있지 않습니다";

/** 모델 한 번 호출 결과 */
export interface ModelReply {
  content: string;
  toolCalls: ToolCall[];
  neurons: number;
}

/** 스트리밍 중 화면으로 보낼 콜백 */
export interface ModelHooks {
  onDelta: DeltaHandler;
  /** 이미 보낸 글을 지운다(도구 호출로 끝난 차례·재시도) */
  onReset: () => void;
}

/** 호출 결과 + 방식(스트리밍/비스트리밍/재시도)·첫 글자까지 시간 */
export interface ModelCallResult extends ModelReply {
  mode: "stream" | "plain" | "retry";
  firstTokenMs: number | null;
  retryReason?: string;
}

/** 모델 호출 실패. message 는 사용자에게 보일 짧은 문구, detail 은 기록용 원인(300자 이내), status·code 는 HTTP 상태·오류 코드. */
export class ModelError extends Error {
  readonly detail: string;
  readonly status?: number;
  readonly code?: number;

  constructor(message: string, detail: string = "", status?: number, code?: number) {
    super(message);
    this.detail = detail;
    this.status = status;
    this.code = code;
  }
}

/**
 * 모델 API 로 보내기 직전에 메시지를 정리한다.
 * content 가 null·undefined 면 "", 문자열이 아니면 JSON 문자열로 바꾼다(API 가 null 을 거절함).
 * tool_calls·tool_call_id 는 그대로 둔다.
 */
export function normalizeModelMessages(messages: readonly unknown[]): ChatMessage[] {
  return messages.map((raw) => {
    const m = (raw ?? {}) as Partial<ChatMessage> & { content?: unknown };
    const c = m.content;
    const content = c === null || c === undefined ? "" : typeof c === "string" ? c : JSON.stringify(c);
    const out: ChatMessage = { role: m.role ?? "user", content };
    if (m.tool_calls !== undefined) out.tool_calls = m.tool_calls;
    if (m.tool_call_id !== undefined) out.tool_call_id = m.tool_call_id;
    return out;
  });
}

/** 실패 응답 본문에서 원인 문구(errors[0].message, 없으면 본문 앞부분, 300자 이내)와 오류 코드(errors[0].code)를 꺼낸다. */
export async function readModelErrorInfo(res: Response): Promise<{ detail: string; code?: number }> {
  const text = await res.text().catch(() => "");
  let detail = text;
  let code: number | undefined;
  try {
    const data = JSON.parse(text) as { errors?: { message?: unknown; code?: unknown }[] };
    const msg = data?.errors?.[0]?.message;
    if (typeof msg === "string" && msg) detail = msg;
    const c = Number(data?.errors?.[0]?.code);
    if (Number.isFinite(c)) code = c;
  } catch {
    // JSON 이 아니면 본문 앞부분을 쓴다
  }
  return { detail: detail.replace(/\s+/g, " ").trim().slice(0, MAX_ERROR_DETAIL), code };
}

/** 실패 응답 본문의 원인 문구(300자 이내). */
export async function readModelErrorDetail(res: Response): Promise<string> {
  return (await readModelErrorInfo(res)).detail;
}

interface ModelConfig {
  url: string;
  token: string;
}

/** 환경 변수에서 설정을 읽는다. 없으면 null. */
export function modelConfig(): ModelConfig | null {
  const account = process.env.CF_ACCOUNT_ID?.trim();
  const token = process.env.CF_AI_TOKEN?.trim();
  if (!account || !token) return null;
  const model = process.env.DEV_CHAT_MODEL?.trim() || DEFAULT_MODEL;
  return { url: `${API_BASE}/${encodeURIComponent(account)}/ai/run/${model}`, token };
}

/** 응답 JSON 에서 메시지·도구 호출·사용량을 꺼낸다. */
function parseReply(data: unknown): ModelReply {
  const result = (data as { result?: Record<string, unknown> } | null)?.result ?? {};
  const choices = result.choices as { message?: Record<string, unknown> }[] | undefined;
  const message = choices?.[0]?.message;
  if (!message) throw new ModelError("모델 응답 형식이 올바르지 않습니다.");
  const usage = result.usage as { neurons?: unknown } | undefined;
  const neurons = Number(usage?.neurons);
  const rawCalls = Array.isArray(message.tool_calls) ? (message.tool_calls as ToolCall[]) : [];
  return {
    content: typeof message.content === "string" ? message.content : "",
    toolCalls: rawCalls.filter((c) => c && c.function && typeof c.function.name === "string"),
    neurons: Number.isFinite(neurons) ? neurons : 0,
  };
}

/** 요청 본문을 만든다(보내기 직전 메시지 정리 포함). */
function buildBody(messages: ChatMessage[], tools: unknown[], stream: boolean): string {
  const body: Record<string, unknown> = {
    messages: normalizeModelMessages(messages),
    max_tokens: MAX_TOKENS,
    reasoning_effort: REASONING_EFFORT,
  };
  if (tools.length > 0) body.tools = tools;
  if (stream) body.stream = true;
  return JSON.stringify(body);
}

/** 모델 API 에 요청을 보낸다. */
function postModel(config: ModelConfig, body: string, remainingMs: number): Promise<Response> {
  return fetch(config.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(Math.max(1000, Math.min(remainingMs, MAX_CALL_MS))),
  });
}

/** 비스트리밍 호출(실패하면 원인을 로그에 남기고 ModelError). */
async function callPlain(config: ModelConfig, messages: ChatMessage[], tools: unknown[], remainingMs: number): Promise<ModelReply> {
  const res = await postModel(config, buildBody(messages, tools, false), remainingMs);
  if (!res.ok) {
    const { detail, code } = await readModelErrorInfo(res);
    console.error(`[dev-chat] 모델 오류 HTTP ${res.status}${code !== undefined ? ` 코드 ${code}` : ""}: ${detail}`);
    throw new ModelError(`모델 호출 실패 (HTTP ${res.status})`, detail, res.status, code);
  }
  return parseReply(await res.json());
}

/** 스트리밍 호출. 믿을 수 없는 응답이면 StreamFallback. */
async function callStream(
  config: ModelConfig,
  messages: ChatMessage[],
  tools: unknown[],
  remainingMs: number,
  onDelta: DeltaHandler,
): Promise<StreamResult> {
  const started = Date.now();
  const res = await postModel(config, buildBody(messages, tools, true), remainingMs);
  if (!res.ok) {
    const detail = await readModelErrorDetail(res);
    throw new StreamFallback(`HTTP ${res.status} ${detail}`.slice(0, MAX_ERROR_DETAIL));
  }
  if ((res.headers.get("content-type") ?? "").includes("application/json")) {
    return { ...parseReply(await res.json()), firstTokenMs: null };
  }
  return readModelStream(res, onDelta, started);
}

/** 스트리밍을 쓰는지(DEV_CHAT_STREAM 이 "0" 이면 끔, 기본 켜짐). */
export function streamEnabled(): boolean {
  return process.env.DEV_CHAT_STREAM?.trim() !== "0";
}

/**
 * 모델을 한 번 부른다. tools 가 비어 있으면 도구 없이 답만 받는다.
 * hooks 가 있고 스트리밍이 켜져 있으면 글 조각을 onDelta 로 넘긴다.
 * 스트림이 실패하거나 믿을 수 없으면 onReset 을 부르고 그 차례만 비스트리밍으로 다시 한다.
 */
export async function callModel(
  config: ModelConfig,
  messages: ChatMessage[],
  tools: unknown[],
  remainingMs: number,
  hooks?: ModelHooks,
): Promise<ModelCallResult> {
  if (!hooks || !streamEnabled()) {
    return { ...(await callPlain(config, messages, tools, remainingMs)), mode: "plain", firstTokenMs: null };
  }
  const started = Date.now();
  try {
    const r = await callStream(config, messages, tools, remainingMs, hooks.onDelta);
    if (r.toolCalls.length > 0) hooks.onReset();
    return { ...r, mode: "stream" };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") throw error;
    hooks.onReset();
    const reason = error instanceof StreamFallback ? error.message : "스트림 오류";
    const left = remainingMs - (Date.now() - started);
    const reply = await callPlain(config, messages, tools, left);
    return { ...reply, mode: "retry", firstTokenMs: null, retryReason: reason };
  }
}
