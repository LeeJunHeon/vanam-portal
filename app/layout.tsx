import type { Metadata, Viewport } from "next";
import { SessionProvider } from "next-auth/react";
import { auth } from "@/auth";
import PushManager from "@/components/PushManager";
import ChatWidgetGate from "@/components/portal/ChatWidgetGate";
import "./globals.css";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { ThemeSync } from "@/components/ThemeToggle";

export const metadata: Metadata = {
  title: "VanaM Platform",
  description: "VanaM 통합 플랫폼",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "VanaM",
  },
  icons: {
    icon: "/icon-v3-192.png",
    apple: "/icon-v3-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#1e3a8a",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // 서버 사이드 세션 확인 — 미인증 사용자에게는 ChatWidget을 HTML에 포함시키지 않음
  const session = await auth();

  return (
    <html lang="ko" suppressHydrationWarning>
      <head>
        {/* 화면 테마: 그리기 전에 쿠키(erp-theme)를 읽어 <html data-theme> 을 정한다 */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css"
        />
      </head>
      <body>
        <ThemeSync />
        <SessionProvider>
          {children}
          {session?.user && <ChatWidgetGate />}
          <PushManager />
        </SessionProvider>
      </body>
    </html>
  );
}
