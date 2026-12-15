// 개발자용 숨김 챗봇 화면(메뉴·링크 없음, 검색 제외). 포털 로그인 필요.
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import DevChat from "@/components/dev-chat/DevChat";
import { PORTAL_APPS } from "@/lib/portal-apps";

export const metadata: Metadata = {
  title: "개발자 챗봇",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

export const dynamic = "force-dynamic";

/** 화면 바로가기로 허용할 앱 경로들 */
function linkBases(): string[] {
  return Object.values(PORTAL_APPS).map((a) => a.base).filter(Boolean);
}

export default async function DevChatPage() {
  const session = await auth();
  if (!session?.user?.email) redirect("/login");
  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--ui-canvas)" }}>
      <DevChat linkBases={linkBases()} />
    </div>
  );
}
