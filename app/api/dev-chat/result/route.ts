// 개발자용 챗봇 작업 결과 조회: GET ?jobId= (작업을 만든 사용자만)
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getDevChatJob } from "@/lib/dev-chat/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: 작업 상태와 답(끝났으면)을 돌려준다. */
export async function GET(req: Request): Promise<NextResponse> {
  const session = await auth();
  const userEmail = session?.user?.email;
  if (!userEmail) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });

  const jobId = new URL(req.url).searchParams.get("jobId");
  if (!jobId) return NextResponse.json({ error: "jobId 가 필요합니다." }, { status: 400 });

  const job = getDevChatJob(jobId, userEmail);
  if (!job) return NextResponse.json({ error: "작업을 찾을 수 없습니다." }, { status: 404 });
  return NextResponse.json({
    status: job.status,
    content: job.content ?? null,
    error: job.error ?? null,
    neurons: job.neurons,
    usage: job.usage ?? null,
    steps: job.steps,
    partial: job.partial,
  });
}
