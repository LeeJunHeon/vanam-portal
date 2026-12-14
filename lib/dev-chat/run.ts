// 개발자용 챗봇 처리 반복: 모델 ↔ 도구를 최대 10번 주고받고 답을 작업에 남긴다.
import { listDevChatApps } from "@/lib/dev-chat/apps";
import { completeDevChatJob, failDevChatJob } from "@/lib/dev-chat/jobs";
import { writeDevChatLog } from "@/lib/dev-chat/log";
import { callModel, modelConfig, ModelError, NOT_CONFIGURED_MESSAGE } from "@/lib/dev-chat/model";
import { isConsent, takePending } from "@/lib/dev-chat/pending";
import { buildSystemPrompt } from "@/lib/dev-chat/prompt";
import { executeRequest, runTool, TOOL_DEFINITIONS } from "@/lib/dev-chat/tools";
import type { ApiRequest, ChatMessage, RunContext, ToolCall } from "@/lib/dev-chat/types";

const MAX_STEPS = 10;
const CONFIRMED_CALL_ID = "confirmed-request";
const LIMIT_NOTE = "도구 사용 한도에 도달했다. 더 이상 도구를 부르지 말고 지금까지 한 일과 결과를 짧게 정리해 답하라.";
const CANCEL_NOTE = "직전에 확인을 요청한 변경은 사용자가 동의하지 않아 취소되었다. 필요하면 다시 요청하라고 안내하라.";
const TIMEOUT_MESSAGE = "제한 시간(120초)을 넘겨 처리를 멈췄습니다. 요청을 나눠서 다시 말씀해 주세요.";
const EMPTY_REPLY = "답을 만들지 못했습니다. 다시 말씀해 주세요.";
const GENERIC_ERROR = "처리 중 오류가 났습니다. 잠시 후 다시 시도해 주세요.";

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
    const outcome = await runTool(call, ctx);
    const { content, ...meta } = outcome;
    await writeDevChatLog({ ...logBase(ctx), kind: "tool", tool: call.function.name, ...meta });
    messages.push({ role: "tool", tool_call_id: call.id, content });
  }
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
    const reply = await callModel(config, sent, last ? [] : TOOL_DEFINITIONS, remaining);
    state.neurons += reply.neurons;
    if (reply.toolCalls.length === 0) return reply.content.trim() || EMPTY_REPLY;
    messages.push({ role: "assistant", content: reply.content ?? "", tool_calls: reply.toolCalls });
    await runToolCalls(reply.toolCalls, messages, ctx);
  }
  return EMPTY_REPLY;
}

/** 오류를 사용자용 문구로 바꾼다. */
function errorMessage(error: unknown): string {
  if (error instanceof ModelError) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return TIMEOUT_MESSAGE;
  return GENERIC_ERROR;
}

/** 기록 표 note: 사용자 문구 + 모델 오류 원인(있으면). 길이는 기록 쓰기에서 300자로 자른다. */
function errorNote(error: unknown, msg: string): string {
  return error instanceof ModelError && error.detail ? `${msg} — ${error.detail}` : msg;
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
    const { extra, note } = await handlePending(ctx);
    const messages: ChatMessage[] = [
      { role: "system", content: buildSystemPrompt(listDevChatApps(), note) },
      ...ctx.messages.map((m) => ({ role: m.role, content: m.content })),
      ...extra,
    ];
    const answer = await loop(messages, ctx, state);
    completeDevChatJob(ctx.jobId, answer, state.neurons);
    await writeDevChatLog({ ...logBase(ctx), kind: "message", neurons: state.neurons, note: "답 완료" });
  } catch (error) {
    const msg = errorMessage(error);
    failDevChatJob(ctx.jobId, msg, state.neurons);
    await writeDevChatLog({ ...logBase(ctx), kind: "error", neurons: state.neurons, note: errorNote(error, msg) });
  }
}
