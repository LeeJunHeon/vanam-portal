// 날짜 기준점(한국 시각): 모델이 직접 계산하지 않게 관문이 오늘·어제·내일·이번 주 등을 계산해 지시문에 넣는다.

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** 날짜 기준점 값(모두 YYYY-MM-DD) */
export interface DateAnchors {
  today: string;
  weekday: string;
  yesterday: string;
  tomorrow: string;
  dayAfter: string;
  weekStart: string;
  weekEnd: string;
  lastWeekStart: string;
  lastWeekEnd: string;
  monthStart: string;
  monthEnd: string;
  lastMonthStart: string;
  lastMonthEnd: string;
}

/** UTC 자정 Date → YYYY-MM-DD */
function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** 기준 날짜(UTC 자정)에서 n일 뒤 */
function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * DAY_MS);
}

/** 한국 시각 기준 날짜 기준점을 계산한다. 주는 월~일. */
export function dateAnchors(now: Date = new Date()): DateAnchors {
  const k = new Date(now.getTime() + KST_OFFSET_MS);
  const today = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()));
  const dow = today.getUTCDay();
  const monday = addDays(today, -((dow + 6) % 7));
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  return {
    today: ymd(today),
    weekday: WEEKDAYS[dow],
    yesterday: ymd(addDays(today, -1)),
    tomorrow: ymd(addDays(today, 1)),
    dayAfter: ymd(addDays(today, 2)),
    weekStart: ymd(monday),
    weekEnd: ymd(addDays(monday, 6)),
    lastWeekStart: ymd(addDays(monday, -7)),
    lastWeekEnd: ymd(addDays(monday, -1)),
    monthStart: ymd(new Date(Date.UTC(y, m, 1))),
    monthEnd: ymd(new Date(Date.UTC(y, m + 1, 0))),
    lastMonthStart: ymd(new Date(Date.UTC(y, m - 1, 1))),
    lastMonthEnd: ymd(new Date(Date.UTC(y, m, 0))),
  };
}

/** 올해 날짜는 MM-DD, 다른 해면 YYYY-MM-DD */
function short(d: string, year: string): string {
  return d.startsWith(year) ? d.slice(5) : d;
}

/** 지시문용 [날짜] 줄(오늘만 연도 포함, 다른 해 날짜는 연도까지) */
export function dateAnchorLine(now: Date = new Date()): string {
  const a = dateAnchors(now);
  const y = a.today.slice(0, 4);
  const s = (d: string): string => short(d, y);
  return (
    `[날짜] KST 오늘 ${a.today}(${a.weekday}), 어제 ${s(a.yesterday)}, 내일 ${s(a.tomorrow)}, 모레 ${s(a.dayAfter)}, ` +
    `이번 주 ${s(a.weekStart)}~${s(a.weekEnd)}, 지난주 ${s(a.lastWeekStart)}~${s(a.lastWeekEnd)}, ` +
    `이번 달 ${s(a.monthStart)}~${s(a.monthEnd)}, 지난달 ${s(a.lastMonthStart)}~${s(a.lastMonthEnd)}`
  );
}
