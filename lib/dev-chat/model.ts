// 모델 연결 — 계정의 AI 실행 API(OpenAI 호환 tool calling)를 부른다.
// CF_ACCOUNT_ID·CF_AI_TOKEN 이 없으면 호출하지 않는다(포털 다른 기능에는 영향 없음).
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

/** 모델 호출 실패. message 는 사용자에게 보일 짧은 문구, detail 은 기록용 원인(300자 이내). */
export class ModelError extends Error {
  readonly detail: string;

  constructor(message: string, detail: string = "") {
    super(message);
    this.detail = detail;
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

/** 실패 응답 본문에서 원인 문구(errors[0].message, 없으면 본문 앞부분)를 300자 이내로 꺼낸다. */
export async function readModelErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  let detail = text;
  try {
    const data = JSON.parse(text) as { errors?: { message?: unknown }[] };
    const msg = data?.errors?.[0]?.message;
    if (typeof msg === "string" && msg) detail = msg;
  } catch {
    // JSON 이 아니면 본문 앞부분을 쓴다
  }
  return detail.replace(/\s+/g, " ").trim().slice(0, MAX_ERROR_DETAIL);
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

/** 모델을 한 번 부른다. tools 가 비어 있으면 도구 없이 답만 받는다. */
export async function callModel(
  config: ModelConfig,
  messages: ChatMessage[],
  tools: unknown[],
  remainingMs: number,
): Promise<ModelReply> {
  const body: Record<string, unknown> = {
    messages: normalizeModelMessages(messages),
    max_tokens: MAX_TOKENS,
    reasoning_effort: REASONING_EFFORT,
  };
  if (tools.length > 0) body.tools = tools;
  const res = await fetch(config.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(1000, Math.min(remainingMs, MAX_CALL_MS))),
  });
  if (!res.ok) {
    const detail = await readModelErrorDetail(res);
    console.error(`[dev-chat] 모델 오류 HTTP ${res.status}: ${detail}`);
    throw new ModelError(`모델 호출 실패 (HTTP ${res.status})`, detail);
  }
  return parseReply(await res.json());
}
