// 수정·삭제(PUT/PATCH/DELETE) 확인 대기 저장소 (프로세스 메모리).
// 대화 ID + 사용자 이메일에 묶고 10분 뒤 만료된다. 사용자가 짧게 동의하면 관문이 그대로 실행한다.
import type { ApiRequest } from "@/lib/dev-chat/types";

const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_CONSENT_LENGTH = 20;
// 짧은 동의 낱말(띄어 쓴 여러 낱말이 모두 이 목록이면 동의로 본다)
const CONSENT_WORD_RE =
  /^(응|웅|어|네|넵|넹|예|ㅇㅇ|ㅇㅋ|ok|okay|yes|y|좋아|좋아요|그래|그래요|진행|진행해|진행해줘|진행해요|진행하세요|진행해주세요|확인|실행|실행해|실행해줘|실행해주세요|해줘|해주세요|주세요|부탁해|부탁해요|부탁드려요)$/;

interface PendingEntry {
  request: ApiRequest;
  expiresAt: number;
}

const pendings = new Map<string, PendingEntry>();

function keyOf(userEmail: string, conversationId: string): string {
  return `${userEmail}\u0000${conversationId}`;
}

/** 만료된 보류를 지운다. */
function cleanup(now: number): void {
  for (const [k, v] of pendings) if (v.expiresAt <= now) pendings.delete(k);
}

/** 보류를 저장한다(같은 대화의 이전 보류는 바꿔 끼운다). */
export function savePending(userEmail: string, conversationId: string, request: ApiRequest): void {
  const now = Date.now();
  cleanup(now);
  pendings.set(keyOf(userEmail, conversationId), { request, expiresAt: now + PENDING_TTL_MS });
}

/** 보류를 꺼낸다(꺼내면 지워진다). 없거나 만료면 null. */
export function takePending(userEmail: string, conversationId: string): ApiRequest | null {
  const now = Date.now();
  cleanup(now);
  const k = keyOf(userEmail, conversationId);
  const entry = pendings.get(k);
  pendings.delete(k);
  return entry ? entry.request : null;
}

/** 사용자의 말이 짧은 동의인지 판단한다(응/네/예/진행/확인/ㅇㅇ 등). */
export function isConsent(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!~?,\s]+$/g, "").replace(/[.!~,]/g, " ");
  if (t === "" || t.length > MAX_CONSENT_LENGTH) return false;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => CONSENT_WORD_RE.test(w));
}
