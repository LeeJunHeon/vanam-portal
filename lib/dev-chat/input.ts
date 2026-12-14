// 화면에서 받은 요청 본문 정리: user/assistant 만, 최근 20개, system 은 버린다.
import type { ClientMessage } from "@/lib/dev-chat/types";

const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 4000;
const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

/** 정리된 요청 */
export interface DevChatInput {
  conversationId: string;
  messages: ClientMessage[];
}

/** 메시지 배열을 정리한다(역할·형식이 맞지 않는 것은 버린다). */
export function sanitizeMessages(raw: unknown): ClientMessage[] {
  if (!Array.isArray(raw)) return [];
  const kept: ClientMessage[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    const { role, content } = m as { role?: unknown; content?: unknown };
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") continue;
    const text = content.trim().slice(0, MAX_MESSAGE_CHARS);
    if (text) kept.push({ role, content: text });
  }
  return kept.slice(-MAX_MESSAGES);
}

/** 요청 본문을 검사·정리한다. 문제가 있으면 오류 문구. */
export function parseDevChatInput(body: unknown): DevChatInput | string {
  if (!body || typeof body !== "object") return "요청 형식이 올바르지 않습니다.";
  const { conversationId, messages } = body as { conversationId?: unknown; messages?: unknown };
  if (typeof conversationId !== "string" || !CONVERSATION_ID_RE.test(conversationId)) {
    return "대화 ID 가 올바르지 않습니다.";
  }
  const cleaned = sanitizeMessages(messages);
  if (cleaned.length === 0 || cleaned[cleaned.length - 1].role !== "user") {
    return "마지막 메시지는 사용자 메시지여야 합니다.";
  }
  return { conversationId, messages: cleaned };
}
