// 모델에게 보내는 입력 줄이기(사용량 절약).
// - 대화 기록: 최근 10개만, 이전 도우미 답은 500자까지
// - 도구 결과: 가장 최근 2개만 원문, 그 이전 것은 앞 500자 + 줄임 표시(관문 안의 원문은 그대로 둔다)
// - 예외: API 목록(get_api_catalog 를 path 없이 부른 결과)은 줄이지 않는다. 같은 앱 목록이 여러 번이면 최신 하나만 남긴다.
import type { ChatMessage, ClientMessage } from "@/lib/dev-chat/types";

const HISTORY_KEEP = 10;
const ASSISTANT_MAX_CHARS = 500;
const TOOL_KEEP_RAW = 2;
const TOOL_HEAD_CHARS = 500;
const CATALOG_TOOL = "get_api_catalog";
const DUPLICATE_LIST_NOTE = "(같은 앱 API 목록이 뒤에 다시 있어 뺌)";

/** 대화 기록을 줄인다(최근 10개, 이전 도우미 답은 500자). */
export function trimHistory(messages: ClientMessage[]): ClientMessage[] {
  return messages.slice(-HISTORY_KEEP).map((m) =>
    m.role === "assistant" && m.content.length > ASSISTANT_MAX_CHARS
      ? { role: m.role, content: m.content.slice(0, ASSISTANT_MAX_CHARS) + "…" }
      : m,
  );
}

/** 목록 결과인 도구 메시지의 id → 앱 key(도우미의 도구 호출에서 찾는다). */
function catalogListCalls(messages: ChatMessage[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of messages) {
    for (const c of m.tool_calls ?? []) {
      if (c.function.name !== CATALOG_TOOL) continue;
      try {
        const args = JSON.parse(c.function.arguments || "{}") as { app?: unknown; path?: unknown };
        if (typeof args.path !== "string" || !args.path) out.set(c.id, String(args.app ?? ""));
      } catch {
        // 인자를 못 읽으면 일반 도구 결과로 본다
      }
    }
  }
  return out;
}

/** 같은 앱 목록이 여러 번이면 마지막 것만 남길 위치들(나머지는 빼는 표시로 바꾼다). */
function staleListIndexes(messages: ChatMessage[], lists: Map<string, string>): Set<number> {
  const latest = new Map<string, number>();
  messages.forEach((m, i) => {
    const app = m.role === "tool" && m.tool_call_id ? lists.get(m.tool_call_id) : undefined;
    if (app !== undefined) latest.set(app, i);
  });
  const stale = new Set<number>();
  messages.forEach((m, i) => {
    const app = m.role === "tool" && m.tool_call_id ? lists.get(m.tool_call_id) : undefined;
    if (app !== undefined && latest.get(app) !== i) stale.add(i);
  });
  return stale;
}

/** 오래된 도구 결과를 줄인 사본을 만든다(원래 배열은 바꾸지 않는다). */
export function compactToolResults(messages: ChatMessage[]): ChatMessage[] {
  const lists = catalogListCalls(messages);
  const isList = (m: ChatMessage): boolean => m.role === "tool" && !!m.tool_call_id && lists.has(m.tool_call_id);
  const stale = staleListIndexes(messages, lists);
  const toolIdx = messages.map((m, i) => (m.role === "tool" && !isList(m) ? i : -1)).filter((i) => i >= 0);
  const old = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - TOOL_KEEP_RAW)));
  return messages.map((m, i) => {
    if (stale.has(i)) return { ...m, content: DUPLICATE_LIST_NOTE };
    if (!old.has(i) || m.content.length <= TOOL_HEAD_CHARS) return m;
    return { ...m, content: `${m.content.slice(0, TOOL_HEAD_CHARS)}(이전 결과 줄임, 원래 ${m.content.length}자)` };
  });
}
