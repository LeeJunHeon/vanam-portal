// 개발자용 챗봇 작업 시작: { conversationId, messages } → { jobId }
// 처리는 응답 뒤 after() 에서 한다. 직원 로그인 쿠키는 메모리에서만 작업에 넘긴다.
import { NextResponse, after } from "next/server";
import { auth } from "@/auth";
import { pickSessionCookies } from "@/lib/dev-chat/cookies";
import { parseDevChatInput } from "@/lib/dev-chat/input";
import { createDevChatJob } from "@/lib/dev-chat/jobs";
import { runDevChat } from "@/lib/dev-chat/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOTAL_LIMIT_MS = 120_000;

/** POST: 작업을 만들고 jobId 를 돌려준다. */
export async function POST(req: Request): Promise<NextResponse> {
  const session = await auth();
  const userEmail = session?.user?.email;
  if (!userEmail) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });

  const body: unknown = await req.json().catch(() => null);
  const input = parseDevChatInput(body);
  if (typeof input === "string") return NextResponse.json({ error: input }, { status: 400 });

  const cookieHeader = pickSessionCookies(req.headers.get("cookie"));
  if (!cookieHeader) {
    return NextResponse.json({ error: "로그인 쿠키를 찾을 수 없습니다. 다시 로그인해 주세요." }, { status: 401 });
  }

  const jobId = createDevChatJob(userEmail);
  const ctx = {
    jobId,
    userEmail,
    userName: session?.user?.name?.trim() ?? "",
    conversationId: input.conversationId,
    cookieHeader,
    messages: input.messages,
    deadline: Date.now() + TOTAL_LIMIT_MS,
  };
  after(() => runDevChat(ctx));
  return NextResponse.json({ jobId });
}
