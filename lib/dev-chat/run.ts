// 개발자용 챗봇 처리 반복: 모델 ↔ 도구를 최대 10번 주고받고 답을 작업에 남긴다.
import { listDevChatApps } from "@/lib/dev-chat/apps";
import { compactToolResults, trimHistory } from "@/lib/dev-chat/context-trim";
import {
  addDevChatStep,
  appendDevChatDelta,
  completeDevChatJob,
  failDevChatJob,
  resetDevChatPartial,
} from "@/lib/dev-chat/jobs";
import { writeDevChatLog } from "@/lib/dev-chat/log";
import {
  callModel,
  modelConfig,
  ModelError,
  normalizeModelMessages,
  NOT_CONFIGURED_MESSAGE,
  type ModelCallResult,
  type ModelHooks,
} from "@/lib/dev-chat/model";
import { memoLines, recallApis } from "@/lib/dev-chat/conv-memo";
import { isConsent, takePending } from "@/lib/dev-chat/pending";
import { buildSystemPrompt } from "@/lib/dev-chat/prompt";
import {
  freeQuotaMessage,
  isFreeQuotaError,
  isOverLimit,
  recentUsage,
  resumeAt,
  usageLabel,
  type RecentUsage,
} from "@/lib/dev-chat/quota";
import { describeToolCall, executeRequest, runTool, TOOL_DEFINITIONS } from "@/lib/dev-chat/tools";
import type { ApiRequest, ChatMessage, RunContext, ToolCall } from "@/lib/dev-chat/types";

const MAX_STEPS = 10;
const CONFIRMED_CALL_ID = "confirmed-request";
const LIMIT_NOTE = "도구 사용 한도에 도달했다. 더 이상 도구를 부르지 말고 지금까지 한 일과 결과를 짧게 정리해 답하라.";
const CANCEL_NOTE =
  "직전에 확인을 요청한 변경은 사용자가 동의하지 않아 취소되었다. 사용자의 새 말에 먼저 답하라. 질문이면 조회로 답하고, 같은 변경을 바로 다시 부르지 않는다.";
const TIMEOUT_MESSAGE = "제한 시간(120초)을 넘겨 처리를 멈췄습니다. 요청을 나눠서 다시 말씀해 주세요.";
const EMPTY_REPLY = "답을 만들지 못했습니다. 다시 말씀해 주세요.";
const GENERIC_ERROR = "처리 중 오류가 났습니다. 잠시 후 다시 시도해 주세요.";
const RETRY_LATER = "잠시 후 다시 시도해 주세요.";
const HTTP_TOO_MANY = 429;
const STEP_THINKING = "생각하는 중";
const STEP_WRITING = "답 쓰는 중";
const STEP_CONFIRMED = "확인한 변경 실행";
const MODE_LABELS: Record<ModelCallResult["mode"], string> = { stream: "스트리밍", plain: "비스트리밍", retry: "재시도" };

/** 작업 하나를 처리하는 동안의 누적 정보 */
interface RunState {
  neurons: number;
}

/** 기록 공통 부분 */
function logBase(ctx: RunContext): { userEmail: string; conversationId: string } {
  return { userEmail: ctx.userEmail, conversationId: ctx.conversationId };
}

/** 모델이 그 요청을 부른 것처럼 대화에 붙일 메시지 두 개(도구 호출 + 결과). */
function confirmedMessages(req: ApiRequest, resultContent: string): ChatMessage[] {
  const call: ToolCall = {
    id: CONFIRMED_CALL_ID,
    type: "function",
    function: { name: "call_api", arguments: JSON.stringify(req) },
  };
  return [
    { role: "assistant", content: "", tool_calls: [call] },
    { role: "tool", tool_call_id: CONFIRMED_CALL_ID, content: resultContent },
  ];
}

/**
 * 보류된 수정·삭제를 처리한다.
 * 사용자가 짧게 동의했으면 보류된 요청을 그대로 실행해 결과 메시지를 돌려주고,
 * 동의가 아니면 보류를 취소하고 지시문에 붙일 안내를 돌려준다.
 */
async function handlePending(ctx: RunContext): Promise<{ extra: ChatMessage[]; note?: string }> {
  const pending = takePending(ctx.userEmail, ctx.conversationId);
  if (!pending) return { extra: [] };
  const lastUser = ctx.messages[ctx.messages.length - 1]?.content ?? "";
  if (!isConsent(lastUser)) {
    await writeDevChatLog({ ...logBase(ctx), kind: "confirm", appKey: pending.app, method: pending.method, path: pending.path, note: "취소" });
    return { extra: [], note: CANCEL_NOTE };
  }
  addDevChatStep(ctx.jobId, STEP_CONFIRMED);
  const outcome = await executeRequest(pending, ctx);
  await writeDevChatLog({
    ...logBase(ctx),
    kind: "confirm",
    tool: "call_api",
    appKey: outcome.appKey,
    method: outcome.method,
    path: outcome.path,
    status: outcome.status,
    durationMs: outcome.durationMs,
    note: "동의 후 실행",
  });
  return { extra: confirmedMessages(pending, outcome.content) };
}

/** 도구 호출들을 실행하고 결과를 대화에 붙인다. */
async function runToolCalls(calls: ToolCall[], messages: ChatMessage[], ctx: RunContext): Promise<void> {
  for (const call of calls) {
    addDevChatStep(ctx.jobId, describeToolCall(call));
    const outcome = await runTool(call, ctx);
    const { content, appKey, method, path, status, durationMs, note } = outcome;
    await writeDevChatLog({ ...logBase(ctx), kind: "tool", tool: call.function.name, appKey, method, path, status, durationMs, note });
    for (const x of outcome.extraLogs ?? []) {
      await writeDevChatLog({ ...logBase(ctx), kind: "tool", tool: call.function.name, appKey: x.appKey, method: x.method, path: x.path, status: x.status, durationMs: x.durationMs, note: x.note });
    }
    messages.push({ role: "tool", tool_call_id: call.id, content });
  }
}

/** 화면으로 글 조각을 보내는 콜백(첫 조각에서 "답 쓰는 중" 단계를 남긴다). */
function streamHooks(ctx: RunContext): ModelHooks {
  let writing = false;
  return {
    onDelta: (text: string) => {
      if (!writing) addDevChatStep(ctx.jobId, STEP_WRITING);
      writing = true;
      appendDevChatDelta(ctx.jobId, text);
    },
    onReset: () => {
      writing = false;
      resetDevChatPartial(ctx.jobId);
    },
  };
}

/** 모델 호출 기록 note: 방식·도구 호출 수·입력 글자 수·첫 글자까지 시간·재시도 사유 */
function modelNote(r: ModelCallResult, inputChars: number): string {
  const parts = [MODE_LABELS[r.mode], `도구 호출 ${r.toolCalls.length}개`, `입력 ${inputChars}자`];
  if (r.firstTokenMs !== null) parts.push(`첫 글자 ${r.firstTokenMs}ms`);
  if (r.retryReason) parts.push(`재시도 사유: ${r.retryReason}`);
  return parts.join(", ");
}

/** 모델을 부르고 기록 표에 kind "model" 행을 남긴다. */
async function callModelLogged(
  config: NonNullable<ReturnType<typeof modelConfig>>,
  messages: ChatMessage[],
  tools: unknown[],
  remaining: number,
  ctx: RunContext,
): Promise<ModelCallResult> {
  addDevChatStep(ctx.jobId, STEP_THINKING);
  // 오래된 도구 결과는 줄여서 보낸다(대화 배열의 원문은 그대로)
  const sent = compactToolResults(messages);
  const inputChars = JSON.stringify(normalizeModelMessages(sent)).length;
  const started = Date.now();
  const r = await callModel(config, sent, tools, remaining, streamHooks(ctx));
  await writeDevChatLog({ ...logBase(ctx), kind: "model", durationMs: Date.now() - started, neurons: r.neurons, note: modelNote(r, inputChars) });
  return r;
}

/** 모델 ↔ 도구 반복. 마지막 차례에는 도구 없이 정리 답을 받는다. */
async function loop(messages: ChatMessage[], ctx: RunContext, state: RunState): Promise<string> {
  const config = modelConfig();
  if (!config) return NOT_CONFIGURED_MESSAGE;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const remaining = ctx.deadline - Date.now();
    if (remaining <= 0) return TIMEOUT_MESSAGE;
    const last = step === MAX_STEPS - 1;
    const sent: ChatMessage[] = last ? [...messages, { role: "system", content: LIMIT_NOTE }] : messages;
    const reply = await callModelLogged(config, sent, last ? [] : TOOL_DEFINITIONS, remaining, ctx);
    state.neurons += reply.neurons;
    if (reply.toolCalls.length === 0) return reply.content.trim() || EMPTY_REPLY;
    messages.push({ role: "assistant", content: reply.content ?? "", tool_calls: reply.toolCalls });
    await runToolCalls(reply.toolCalls, messages, ctx);
  }
  return EMPTY_REPLY;
}

/** 오류를 사용자용 문구로 바꾼다. */
function errorMessage(error: unknown): string {
  if (error instanceof ModelError && error.status === HTTP_TOO_MANY) return `${error.message} ${RETRY_LATER}`;
  if (error instanceof ModelError) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return TIMEOUT_MESSAGE;
  return GENERIC_ERROR;
}

/** 기록 표 note: 사용자 문구 + 모델 오류 원인(있으면). 길이는 기록 쓰기에서 300자로 자른다. */
function errorNote(error: unknown, msg: string): string {
  return error instanceof ModelError && error.detail ? `${msg} — ${error.detail}` : msg;
}

/** 지시문: 앱 목록·날짜·지금 사용자·이번 대화에서 쓴 API·[참고] 안내 */
function systemPrompt(ctx: RunContext, note?: string): string {
  const memo = memoLines(recallApis(ctx.userEmail, ctx.conversationId));
  return buildSystemPrompt(listDevChatApps(), { name: ctx.userName, email: ctx.userEmail }, { note, memo });
}

/** 무료 한도 소진으로 끝낸다: 안내 문구(다시 쓸 수 있는 시각)로 답하고 kind error 로 기록한다. */
async function finishFreeQuota(ctx: RunContext, usage: RecentUsage | null, neurons: number, source: string): Promise<void> {
  const at = usage ? resumeAt(usage.rows, usage.limit) : null;
  completeDevChatJob(ctx.jobId, freeQuotaMessage(at), neurons);
  const used = usage ? ` 최근 24시간 ${Math.round(usage.used)}/${usage.limit}` : "";
  await writeDevChatLog({ ...logBase(ctx), kind: "error", neurons, note: `무료 한도(${source})${used}` });
}

/** 외부 AI 가 무료 한도 소진(429)으로 막은 오류인지 */
function isFreeQuotaModelError(error: unknown): boolean {
  return error instanceof ModelError && isFreeQuotaError(error.status, error.code, error.detail);
}

/** 작업 하나를 끝까지 처리한다(after() 안에서 부른다). 절대 throw 하지 않는다. */
export async function runDevChat(ctx: RunContext): Promise<void> {
  const state: RunState = { neurons: 0 };
  const lastUser = ctx.messages[ctx.messages.length - 1]?.content ?? "";
  await writeDevChatLog({ ...logBase(ctx), kind: "message", userText: lastUser });
  try {
    if (!modelConfig()) {
      completeDevChatJob(ctx.jobId, NOT_CONFIGURED_MESSAGE, 0);
      return;
    }
    const usage = await recentUsage();
    if (usage && isOverLimit(usage.used, usage.limit)) return await finishFreeQuota(ctx, usage, 0, "관문");
    const { extra, note } = await handlePending(ctx);
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt(ctx, note) },
      ...trimHistory(ctx.messages).map((m) => ({ role: m.role, content: m.content })),
      ...extra,
    ];
    const answer = await loop(messages, ctx, state);
    const label = usage && usage.limit > 0 ? usageLabel(usage.used + state.neurons, usage.limit) : undefined;
    completeDevChatJob(ctx.jobId, answer, state.neurons, label);
    await writeDevChatLog({ ...logBase(ctx), kind: "message", neurons: state.neurons, note: "답 완료" });
  } catch (error) {
    if (isFreeQuotaModelError(error)) return await finishFreeQuota(ctx, await recentUsage(), state.neurons, "Cloudflare 429");
    const msg = errorMessage(error);
    failDevChatJob(ctx.jobId, msg, state.neurons);
    await writeDevChatLog({ ...logBase(ctx), kind: "error", neurons: state.neurons, note: errorNote(error, msg) });
  }
}
