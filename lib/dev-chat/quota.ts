// 하루 사용량 한도 보호. 외부 AI 의 실제 차단은 "최근 24시간 합계"에 가깝게 동작하므로
// 기록 표의 지금부터 최근 24시간 neurons 합(kind message·error, 요청이 끝날 때 남는 행)으로 판단한다.
// DB 조회가 실패하면 막지 않는다.
import { prisma } from "@/lib/prisma";

const DEFAULT_DAILY_LIMIT = 9000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
// 다시 쓸 수 있는 시각: 합계가 (한도 - 여유) 아래로 내려갈 때
const RESUME_MARGIN = 500;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const FREE_QUOTA_HEAD = "무료 사용량(최근 24시간 기준)을 다 썼습니다.";
const FREE_QUOTA_NO_TIME = "잠시 뒤 다시 시도해 주세요.";
// 외부 AI 의 무료 한도 소진 오류(코드 3036 또는 문구)
const FREE_QUOTA_CODE = 3036;
const FREE_QUOTA_TEXT = "daily free allocation";

/** 사용량 기록 한 줄(시각 + neurons) */
export interface UsageRow {
  createdAt: Date;
  neurons: number;
}

/** 최근 24시간 사용량 */
export interface RecentUsage {
  used: number;
  limit: number;
  rows: UsageRow[];
}

/** 하루 한도(DEV_CHAT_DAILY_NEURON_LIMIT, 기본 9000). 0 이하면 한도 없음. */
export function dailyNeuronLimit(): number {
  const raw = process.env.DEV_CHAT_DAILY_NEURON_LIMIT?.trim();
  if (!raw) return DEFAULT_DAILY_LIMIT;
  const n = Number(raw);
  return Number.isFinite(n) ? n : DEFAULT_DAILY_LIMIT;
}

/** 최근 24시간 시작 시각 */
export function windowStart(now: Date = new Date()): Date {
  return new Date(now.getTime() - WINDOW_MS);
}

/** 사용량이 한도 이상인지(한도가 0 이하면 항상 false). */
export function isOverLimit(used: number, limit: number): boolean {
  return limit > 0 && used >= limit;
}

/** 기록 중 최근 24시간 안의 것만 합한다(24시간 전 시각과 같으면 포함). */
export function sumRecent(rows: UsageRow[], now: Date = new Date()): number {
  const start = windowStart(now).getTime();
  return rows.reduce((s, r) => (r.createdAt.getTime() >= start ? s + r.neurons : s), 0);
}

/**
 * 다시 쓸 수 있는 가장 이른 시각: 최근 24시간 기록을 오래된 것부터 빼 나가며
 * 합계가 (한도 - 500) 아래로 내려가는 기록의 시각 + 24시간. 계산이 안 되면 null.
 */
export function resumeAt(rows: UsageRow[], limit: number, now: Date = new Date()): Date | null {
  if (limit <= 0) return null;
  const start = windowStart(now).getTime();
  const recent = rows.filter((r) => r.createdAt.getTime() >= start).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const target = limit - RESUME_MARGIN;
  let total = recent.reduce((s, r) => s + r.neurons, 0);
  if (total < target) return null;
  for (const r of recent) {
    total -= r.neurons;
    if (total < target) return new Date(r.createdAt.getTime() + WINDOW_MS);
  }
  return null;
}

/** 한국 시각 "M월 D일 HH:MM" */
export function kstLabel(d: Date): string {
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  const hh = String(k.getUTCHours()).padStart(2, "0");
  const mm = String(k.getUTCMinutes()).padStart(2, "0");
  return `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일 ${hh}:${mm}`;
}

/** 무료 한도 소진 안내(시각을 모르면 시각 없이). */
export function freeQuotaMessage(at: Date | null): string {
  return at ? `${FREE_QUOTA_HEAD} 약 ${kstLabel(at)}(KST) 이후 다시 쓸 수 있습니다.` : `${FREE_QUOTA_HEAD} ${FREE_QUOTA_NO_TIME}`;
}

/** 외부 AI 오류가 무료 한도 소진인지(HTTP 429 + 코드 3036 또는 "daily free allocation" 문구). */
export function isFreeQuotaError(status: number | undefined, code: number | undefined, detail: string): boolean {
  if (status !== 429) return false;
  return code === FREE_QUOTA_CODE || detail.toLowerCase().includes(FREE_QUOTA_TEXT);
}

/** 사용량 표시 덧붙임: "최근 24시간 N / 한도" */
export function usageLabel(used: number, limit: number): string {
  return `최근 24시간 ${Math.round(used).toLocaleString("ko-KR")} / ${Math.round(limit).toLocaleString("ko-KR")}`;
}

/** 최근 24시간 사용 기록(neurons 가 있는 message·error 행). 조회 실패면 null. */
export async function recentUsage(now: Date = new Date()): Promise<RecentUsage | null> {
  try {
    const found = await prisma.devChatLog.findMany({
      select: { createdAt: true, neurons: true },
      where: { createdAt: { gte: windowStart(now) }, kind: { in: ["message", "error"] }, neurons: { gt: 0 } },
      orderBy: { createdAt: "asc" },
    });
    const rows = found.map((r) => ({ createdAt: r.createdAt, neurons: Number(r.neurons ?? 0) }));
    return { used: sumRecent(rows, now), limit: dailyNeuronLimit(), rows };
  } catch {
    return null;
  }
}
