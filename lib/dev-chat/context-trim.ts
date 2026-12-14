// 모델에게 보내는 입력 줄이기(사용량 절약).
// - 대화 기록: 최근 10개만, 이전 도우미 답은 500자까지
// - 도구 결과: 가장 최근 2개만 원문, 그 이전 것은 앞 500자 + 줄임 표시(관문 안의 원문은 그대로 둔다)
import type { ChatMessage, ClientMessage } from "@/lib/dev-chat/types";

const HISTORY_KEEP = 10;
const ASSISTANT_MAX_CHARS = 500;
const TOOL_KEEP_RAW = 2;
const TOOL_HEAD_CHARS = 500;

/** 대화 기록을 줄인다(최근 10개, 이전 도우미 답은 500자). */
export function trimHistory(messages: ClientMessage[]): ClientMessage[] {
  return messages.slice(-HISTORY_KEEP).map((m) =>
    m.role === "assistant" && m.content.length > ASSISTANT_MAX_CHARS
      ? { role: m.role, content: m.content.slice(0, ASSISTANT_MAX_CHARS) + "…" }
      : m,
  );
}

/** 오래된 도구 결과를 줄인 사본을 만든다(원래 배열은 바꾸지 않는다). */
export function compactToolResults(messages: ChatMessage[]): ChatMessage[] {
  const toolIdx = messages.map((m, i) => (m.role === "tool" ? i : -1)).filter((i) => i >= 0);
  const old = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - TOOL_KEEP_RAW)));
  return messages.map((m, i) => {
    if (!old.has(i) || m.content.length <= TOOL_HEAD_CHARS) return m;
    return { ...m, content: `${m.content.slice(0, TOOL_HEAD_CHARS)}(이전 결과 줄임, 원래 ${m.content.length}자)` };
  });
}
