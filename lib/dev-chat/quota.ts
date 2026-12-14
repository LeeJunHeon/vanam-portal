// 하루 사용량 한도 보호. 기록 표의 오늘(UTC 00:00 이후, 외부 AI 한도와 같은 기준) neurons 합으로 판단한다.
// 합은 요청이 끝날 때 남는 행(kind message·error)만 더한다. DB 조회가 실패하면 막지 않는다.
import { prisma } from "@/lib/prisma";

const DEFAULT_DAILY_LIMIT = 8000;
export const QUOTA_MESSAGE = "오늘 개발자 챗봇 사용 한도에 도달했습니다(한국 시간 오전 9시에 초기화)";

/** 하루 한도(DEV_CHAT_DAILY_NEURON_LIMIT, 기본 8000). 0 이하면 한도 없음. */
export function dailyNeuronLimit(): number {
  const raw = process.env.DEV_CHAT_DAILY_NEURON_LIMIT?.trim();
  if (!raw) return DEFAULT_DAILY_LIMIT;
  const n = Number(raw);
  return Number.isFinite(n) ? n : DEFAULT_DAILY_LIMIT;
}

/** 오늘 UTC 00:00 */
export function utcDayStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** 사용량이 한도 이상인지(한도가 0 이하면 항상 false). */
export function isOverLimit(used: number, limit: number): boolean {
  return limit > 0 && used >= limit;
}

/** 오늘 사용량 합. 조회 실패면 null. */
export async function todayNeurons(now: Date = new Date()): Promise<number | null> {
  try {
    const r = await prisma.devChatLog.aggregate({
      _sum: { neurons: true },
      where: { createdAt: { gte: utcDayStart(now) }, kind: { in: ["message", "error"] } },
    });
    return r._sum.neurons ?? 0;
  } catch {
    return null;
  }
}

/** 오늘 한도에 도달했는지(조회 실패면 false = 막지 않음). */
export async function dailyQuotaExceeded(): Promise<boolean> {
  const limit = dailyNeuronLimit();
  if (limit <= 0) return false;
  const used = await todayNeurons();
  return used !== null && isOverLimit(used, limit);
}
