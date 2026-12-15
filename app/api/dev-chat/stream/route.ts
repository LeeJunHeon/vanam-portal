// 개발자용 챗봇 실시간 전달(SSE): GET ?jobId= (작업을 만든 사용자만)
// 연결되면 현재 단계·진행 중 글을 먼저 보내고, 이후 step·delta·reset·done·error 를 그대로 보낸다.
// Cache-Control: no-transform 이 있으면 Next 의 응답 압축이 걸리지 않아 조각이 모이지 않는다.
import { auth } from "@/auth";
import { subscribeDevChatJob, type DevChatEvent, type DevChatJob } from "@/lib/dev-chat/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PING_MS = 15_000;
const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/** SSE 한 건 문자열 */
function sseFrame(event: DevChatEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** 늦게 붙은 구독자에게 보낼 현재 상태 */
function snapshotFrames(job: DevChatJob): string[] {
  const frames = job.steps.map((step) => sseFrame({ type: "step", step }));
  if (job.partial) frames.push(sseFrame({ type: "delta", text: job.partial }));
  if (job.status === "done") frames.push(sseFrame({ type: "done", content: job.content ?? "", neurons: job.neurons, usage: job.usage }));
  if (job.status === "error") frames.push(sseFrame({ type: "error", error: job.error ?? "" }));
  return frames;
}

/** 작업 이벤트를 SSE 스트림으로 만든다. 끝나거나 끊기면 구독·핑을 정리한다. */
function eventStream(jobId: string, email: string, signal: AbortSignal): ReadableStream<Uint8Array> | null {
  const enc = new TextEncoder();
  let cleanup = (): void => undefined;
  let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
  const send = (text: string): void => {
    try {
      ctrl?.enqueue(enc.encode(text));
    } catch {
      cleanup();
    }
  };
  const sub = subscribeDevChatJob(jobId, email, (event) => {
    send(sseFrame(event));
    if (event.type === "done" || event.type === "error") cleanup();
  });
  if (!sub) return null;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      ctrl = controller;
      const ping = setInterval(() => send(": ping\n\n"), PING_MS);
      cleanup = () => {
        clearInterval(ping);
        sub.unsubscribe();
        signal.removeEventListener("abort", cleanup);
        ctrl = null;
        try {
          controller.close();
        } catch {
          // 이미 닫힌 경우
        }
      };
      signal.addEventListener("abort", cleanup);
      for (const frame of snapshotFrames(sub.job)) send(frame);
      if (sub.job.status !== "pending") cleanup();
    },
    cancel() {
      cleanup();
    },
  });
}

/** GET: 작업 이벤트를 실시간으로 보낸다. */
export async function GET(req: Request): Promise<Response> {
  const session = await auth();
  const email = session?.user?.email;
  if (!email) return Response.json({ error: "로그인이 필요합니다." }, { status: 401 });
  const jobId = new URL(req.url).searchParams.get("jobId");
  if (!jobId) return Response.json({ error: "jobId 가 필요합니다." }, { status: 400 });
  const stream = eventStream(jobId, email, req.signal);
  if (!stream) return Response.json({ error: "작업을 찾을 수 없습니다." }, { status: 404 });
  return new Response(stream, { headers: SSE_HEADERS });
}
