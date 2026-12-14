// 개발자용 챗봇 기록(portal.dev_chat_logs). 응답 본문·쿠키는 남기지 않는다.
// 기록 쓰기가 실패해도(표가 아직 없어도) 챗봇은 계속 동작한다.
import { prisma } from "@/lib/prisma";

const MAX_USER_TEXT = 1000;
const MAX_NOTE = 300;
const MAX_PATH = 500;

/** 기록 한 줄 */
export interface DevChatLogEntry {
  userEmail: string;
  conversationId: string;
  kind: "message" | "tool" | "confirm" | "error" | "model";
  userText?: string;
  tool?: string;
  appKey?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  neurons?: number;
  note?: string;
}

/** 글자 수를 제한한다(없으면 null). */
function clip(value: string | undefined, max: number): string | null {
  return value === undefined ? null : value.slice(0, max);
}

/** 기록을 남긴다. 실패는 무시한다(로그에도 내용은 남기지 않음). */
export async function writeDevChatLog(entry: DevChatLogEntry): Promise<void> {
  try {
    await prisma.devChatLog.create({
      data: {
        userEmail: entry.userEmail,
        conversationId: entry.conversationId,
        kind: entry.kind,
        userText: clip(entry.userText, MAX_USER_TEXT),
        tool: entry.tool ?? null,
        appKey: entry.appKey ?? null,
        method: entry.method ?? null,
        path: clip(entry.path, MAX_PATH),
        status: entry.status ?? null,
        durationMs: entry.durationMs ?? null,
        neurons: entry.neurons ?? null,
        note: clip(entry.note, MAX_NOTE),
      },
    });
  } catch {
    // 표가 없거나 DB 오류여도 챗봇은 계속 동작한다
  }
}
