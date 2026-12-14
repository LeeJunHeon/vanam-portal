// API 사용법 안내의 세션 확인 — 앱마다 다른 유일한 파일(포털).
// 포털 로그인은 등록·활성 사용자만 허용한다(lib/sign-in-policy.ts).
import { NextResponse } from "next/server";
import { auth } from "@/auth";

/** 로그인하지 않았으면 거절 응답(401), 맞으면 null. */
export async function checkCatalogSession(): Promise<NextResponse | null> {
  const session = await auth();
  if (!session?.user?.email) {
    return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  }
  return null;
}
