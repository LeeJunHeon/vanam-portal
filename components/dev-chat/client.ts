// 개발자 챗봇 화면의 서버 통신: 작업 시작, 실시간 전달(SSE) 읽기, 예비 폴링.

export interface ChatMsg {
  role: "user" | "assistant";
  content: string;
  /** 답에 쓴 사용량(도우미 답만) */
  neurons?: number;
  /** 사용량 옆 덧붙임("최근 24시간 N / 한도") */
  usage?: string;
}

/** 진행 상황을 화면에 반영하는 콜백 */
export interface JobHandlers {
  onStep: (step: string) => void;
  onDelta: (text: string) => void;
  /** 진행 중 글 전체 바꾸기(빈 글이면 지우기) */
  onReplace: (text: string) => void;
  onDone: (content: string, neurons?: number, usage?: string) => void;
  onError: (message: string) => void;
}

const POLL_MS = 600;
const IDLE_MS = 10_000;
const MAX_WAIT_MS = 135_000;

/** 스트림을 쓸 수 없어 폴링으로 바꿔야 할 때 */
class StreamUnavailable extends Error {}

/** 작업을 시작한다. 성공하면 jobId, 실패하면 오류 문구를 던진다. */
export async function startJob(conversationId: string, messages: ChatMsg[]): Promise<string> {
  const res = await fetch("/api/dev-chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId, messages: messages.map((m) => ({ role: m.role, content: m.content })) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.jobId) throw new Error(data.error || "요청을 보내지 못했습니다.");
  return data.jobId as string;
}

/** SSE 한 건을 처리한다. 끝(done·error)이면 true. */
function handleFrame(frame: string, h: JobHandlers): boolean {
  const data = frame.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
  if (!data) return false;
  const ev = JSON.parse(data) as { type: string; step?: string; text?: string; content?: string; error?: string; neurons?: number; usage?: string };
  if (ev.type === "step") h.onStep(ev.step ?? "");
  else if (ev.type === "delta") h.onDelta(ev.text ?? "");
  else if (ev.type === "reset") h.onReplace("");
  else if (ev.type === "done") h.onDone(ev.content ?? "", ev.neurons, ev.usage);
  else if (ev.type === "error") h.onError(ev.error ?? "처리 중 오류가 났습니다.");
  return ev.type === "done" || ev.type === "error";
}

/** 실시간 전달을 읽는다. 연결 실패·10초 무소식이면 StreamUnavailable. */
async function readStream(jobId: string, h: JobHandlers, signal: AbortSignal): Promise<void> {
  const idle = new AbortController();
  const onAbort = (): void => idle.abort();
  signal.addEventListener("abort", onAbort);
  let timer = setTimeout(() => idle.abort(), IDLE_MS);
  try {
    const res = await fetch(`/api/dev-chat/stream?jobId=${encodeURIComponent(jobId)}`, { signal: idle.signal, cache: "no-store" });
    if (!res.ok || !res.body) throw new StreamUnavailable();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new StreamUnavailable();
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), IDLE_MS);
      buf += decoder.decode(value, { stream: true });
      const frames = buf.split("\n\n");
      buf = frames.pop() ?? "";
      for (const f of frames) if (handleFrame(f, h)) return;
    }
  } catch (e) {
    if (signal.aborted) return;
    throw e instanceof StreamUnavailable ? e : new StreamUnavailable();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

/** 예비: 600ms 간격으로 결과를 확인한다. */
async function poll(jobId: string, h: JobHandlers, signal: AbortSignal): Promise<void> {
  const started = Date.now();
  while (!signal.aborted && Date.now() - started < MAX_WAIT_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (signal.aborted) return;
    const res = await fetch(`/api/dev-chat/result?jobId=${encodeURIComponent(jobId)}`, { cache: "no-store", signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return h.onError(data.error || "결과를 가져오지 못했습니다.");
    if (data.status === "done") return h.onDone(
      data.content || "",
      typeof data.neurons === "number" ? data.neurons : undefined,
      typeof data.usage === "string" ? data.usage : undefined,
    );
    if (data.status === "error") return h.onError(data.error || "처리 중 오류가 났습니다.");
    const steps: string[] = Array.isArray(data.steps) ? data.steps : [];
    if (steps.length > 0) h.onStep(steps[steps.length - 1]);
    h.onReplace(typeof data.partial === "string" ? data.partial : "");
  }
  if (!signal.aborted) h.onError("응답이 너무 오래 걸려 기다리기를 멈췄습니다.");
}

/** 작업 결과를 따라간다: 먼저 실시간 전달, 안 되면 폴링으로 자동 전환. */
export async function followJob(jobId: string, h: JobHandlers, signal: AbortSignal): Promise<void> {
  try {
    await readStream(jobId, h, signal);
  } catch {
    if (!signal.aborted) await poll(jobId, h, signal).catch(() => {
      if (!signal.aborted) h.onError("결과를 가져오지 못했습니다.");
    });
  }
}
