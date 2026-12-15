// 개발자용 챗봇 작업 저장소 (프로세스 메모리, 기존 lib/chat-jobs.ts 와 별개).
// 작업은 만든 사용자 이메일로만 조회·구독할 수 있다. 컨테이너 재시작 시 사라진다.
// 이벤트(step·delta·reset·done·error)는 모델이 쓴 답 글과 단계 문구만 싣는다(쿠키·앱 응답 원문 없음).

const JOB_TTL_MS = 15 * 60 * 1000;
const LISTENER_KEEP_MS = 5 * 60 * 1000;
const MAX_STEPS = 10;

/** 작업 이벤트 */
export type DevChatEvent =
  | { type: "step"; step: string }
  | { type: "delta"; text: string }
  | { type: "reset" }
  | { type: "done"; content: string; neurons: number; usage?: string }
  | { type: "error"; error: string };

type Listener = (event: DevChatEvent) => void;

/** 작업 상태 */
export interface DevChatJob {
  ownerEmail: string;
  status: "pending" | "done" | "error";
  content?: string;
  error?: string;
  neurons: number;
  /** 사용량 표시 덧붙임("최근 24시간 N / 한도"), 모르면 없음 */
  usage?: string;
  /** 진행 단계 문구(최근 10개) */
  steps: string[];
  /** 진행 중 답 글(스트리밍 중일 때만) */
  partial: string;
  createdAt: number;
}

const jobs = new Map<string, DevChatJob>();
const listeners = new Map<string, Set<Listener>>();

/** 오래된 작업을 지운다. */
function cleanup(): void {
  const now = Date.now();
  for (const [id, j] of jobs) {
    if (now - j.createdAt > JOB_TTL_MS) {
      jobs.delete(id);
      listeners.delete(id);
    }
  }
}

/** 그 작업의 구독자에게 이벤트를 보낸다. 구독자 오류는 무시한다. */
function emit(id: string, event: DevChatEvent): void {
  for (const fn of listeners.get(id) ?? []) {
    try {
      fn(event);
    } catch {
      // 끊긴 연결 등 구독자 쪽 오류는 작업에 영향을 주지 않는다
    }
  }
}

/** 작업이 끝나면 5분 뒤 구독 정보를 정리한다. */
function scheduleListenerCleanup(id: string): void {
  const timer = setTimeout(() => listeners.delete(id), LISTENER_KEEP_MS);
  timer.unref?.();
}

/** 새 작업을 만든다. */
export function createDevChatJob(ownerEmail: string): string {
  cleanup();
  const id = crypto.randomUUID();
  jobs.set(id, { ownerEmail, status: "pending", neurons: 0, steps: [], partial: "", createdAt: Date.now() });
  return id;
}

/** 작업을 끝낸다(답 + 사용량 + 최근 24시간 표시). */
export function completeDevChatJob(id: string, content: string, neurons: number, usage?: string): void {
  const j = jobs.get(id);
  if (!j) return;
  Object.assign(j, { status: "done", content, neurons, usage, partial: "" });
  emit(id, { type: "done", content, neurons, usage });
  scheduleListenerCleanup(id);
}

/** 작업을 실패로 끝낸다(사용자에게 보일 짧은 문구). */
export function failDevChatJob(id: string, error: string, neurons: number): void {
  const j = jobs.get(id);
  if (!j) return;
  Object.assign(j, { status: "error", error, neurons, partial: "" });
  emit(id, { type: "error", error });
  scheduleListenerCleanup(id);
}

/** 진행 단계를 더한다(바로 앞과 같으면 건너뛰고, 최근 10개만 남긴다). */
export function addDevChatStep(id: string, step: string): void {
  const j = jobs.get(id);
  if (!j || j.status !== "pending" || j.steps[j.steps.length - 1] === step) return;
  j.steps.push(step);
  if (j.steps.length > MAX_STEPS) j.steps.splice(0, j.steps.length - MAX_STEPS);
  emit(id, { type: "step", step });
}

/** 진행 중 답 글에 조각을 이어 붙인다. */
export function appendDevChatDelta(id: string, text: string): void {
  const j = jobs.get(id);
  if (!j || j.status !== "pending" || !text) return;
  j.partial += text;
  emit(id, { type: "delta", text });
}

/** 진행 중 답 글을 지운다(도구 호출로 끝난 차례·재시도). */
export function resetDevChatPartial(id: string): void {
  const j = jobs.get(id);
  if (!j || j.status !== "pending") return;
  j.partial = "";
  emit(id, { type: "reset" });
}

/** 그 사용자가 만든 작업만 돌려준다. 남의 작업이거나 없으면 undefined. */
export function getDevChatJob(id: string, ownerEmail: string): DevChatJob | undefined {
  cleanup();
  const j = jobs.get(id);
  return j && j.ownerEmail === ownerEmail ? j : undefined;
}

/**
 * 작업 이벤트를 구독한다(작업 주인만). 늦게 붙어도 이어서 보이게 현재 상태를 함께 돌려준다.
 * 남의 작업이거나 없으면 undefined.
 */
export function subscribeDevChatJob(
  id: string,
  ownerEmail: string,
  fn: Listener,
): { job: DevChatJob; unsubscribe: () => void } | undefined {
  const job = getDevChatJob(id, ownerEmail);
  if (!job) return undefined;
  const set = listeners.get(id) ?? new Set<Listener>();
  set.add(fn);
  listeners.set(id, set);
  return { job, unsubscribe: () => listeners.get(id)?.delete(fn) };
}
