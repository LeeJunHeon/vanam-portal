// 개발자용 챗봇 작업 저장소 (프로세스 메모리, 기존 lib/chat-jobs.ts 와 별개).
// 작업은 만든 사용자 이메일로만 조회할 수 있다. 컨테이너 재시작 시 사라진다.

const JOB_TTL_MS = 15 * 60 * 1000;

/** 작업 상태 */
export interface DevChatJob {
  ownerEmail: string;
  status: "pending" | "done" | "error";
  content?: string;
  error?: string;
  neurons: number;
  createdAt: number;
}

const jobs = new Map<string, DevChatJob>();

/** 오래된 작업을 지운다. */
function cleanup(): void {
  const now = Date.now();
  for (const [id, j] of jobs) if (now - j.createdAt > JOB_TTL_MS) jobs.delete(id);
}

/** 새 작업을 만든다. */
export function createDevChatJob(ownerEmail: string): string {
  cleanup();
  const id = crypto.randomUUID();
  jobs.set(id, { ownerEmail, status: "pending", neurons: 0, createdAt: Date.now() });
  return id;
}

/** 작업을 끝낸다(답 + 사용량). */
export function completeDevChatJob(id: string, content: string, neurons: number): void {
  const j = jobs.get(id);
  if (j) Object.assign(j, { status: "done", content, neurons });
}

/** 작업을 실패로 끝낸다(사용자에게 보일 짧은 문구). */
export function failDevChatJob(id: string, error: string, neurons: number): void {
  const j = jobs.get(id);
  if (j) Object.assign(j, { status: "error", error, neurons });
}

/** 그 사용자가 만든 작업만 돌려준다. 남의 작업이거나 없으면 undefined. */
export function getDevChatJob(id: string, ownerEmail: string): DevChatJob | undefined {
  cleanup();
  const j = jobs.get(id);
  return j && j.ownerEmail === ownerEmail ? j : undefined;
}
