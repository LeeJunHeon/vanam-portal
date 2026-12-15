// 이번 대화에서 쓴 API 기억(프로세스 메모리). 직원 이메일 + 대화 ID 에 묶고 30분 뒤 만료된다(보류 저장과 같은 방식).
// 2xx 로 성공한 GET 만 최근 6개 남긴다. 쓰기(POST·PUT·PATCH·DELETE)는 넣지 않는다. 응답 내용은 남기지 않는다.

const MEMO_TTL_MS = 30 * 60 * 1000;
const MAX_MEMO_ITEMS = 6;
const SUMMARY_CHARS = 40;
const MEMO_HEAD = "[이번 대화에서 쓴 API]";

/** 기억 하나 */
export interface MemoItem {
  app: string;
  /** 사용법 목록의 경로(동적 구간은 [id] 그대로), 목록에 없으면 실제 경로 */
  path: string;
  summary: string;
  fields?: string[];
}

interface MemoEntry {
  items: MemoItem[];
  expiresAt: number;
}

const memos = new Map<string, MemoEntry>();

function keyOf(userEmail: string, conversationId: string): string {
  return `${userEmail}\u0000${conversationId}`;
}

/** 만료된 기억을 지운다. */
function cleanup(now: number): void {
  for (const [k, v] of memos) if (v.expiresAt <= now) memos.delete(k);
}

/** 성공한 GET 하나를 기억한다(같은 앱·경로는 최신으로 옮김, 최대 6개). */
export function rememberApi(userEmail: string, conversationId: string, item: MemoItem, now: number = Date.now()): void {
  cleanup(now);
  const k = keyOf(userEmail, conversationId);
  const prev = memos.get(k)?.items ?? [];
  const clean: MemoItem = { ...item, summary: item.summary.slice(0, SUMMARY_CHARS) };
  const items = [...prev.filter((p) => !(p.app === item.app && p.path === item.path)), clean].slice(-MAX_MEMO_ITEMS);
  memos.set(k, { items, expiresAt: now + MEMO_TTL_MS });
}

/** 이번 대화의 기억(없거나 만료면 빈 배열). */
export function recallApis(userEmail: string, conversationId: string, now: number = Date.now()): MemoItem[] {
  cleanup(now);
  return memos.get(keyOf(userEmail, conversationId))?.items ?? [];
}

/** 지시문용 줄들(없으면 빈 배열): "[이번 대화에서 쓴 API]" + "- hr GET /api/my-shift — 요약 (fields: a, b)" */
export function memoLines(items: MemoItem[]): string[] {
  if (items.length === 0) return [];
  const lines = items.map((i) => {
    const summary = i.summary ? ` — ${i.summary}` : "";
    const fields = i.fields && i.fields.length > 0 ? ` (fields: ${i.fields.join(", ")})` : "";
    return `- ${i.app} GET ${i.path}${summary}${fields}`;
  });
  return [MEMO_HEAD, ...lines];
}
