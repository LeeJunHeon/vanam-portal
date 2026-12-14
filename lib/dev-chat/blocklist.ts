// 항상 차단하는 경로(권한과 상관없이 거절).
// 환경 변수 DEV_CHAT_BLOCK 에 정규식을 쉼표·줄바꿈으로 나눠 적으면 더 막을 수 있다.
// 추가 정규식은 "앱키:경로"(예: hr:/api/approvals) 와 경로 둘 다에 맞춰 본다.

interface BlockRule {
  /** 적용할 앱(없으면 모든 앱) */
  app?: string;
  pattern: RegExp;
  reason: string;
}

const BUILTIN_RULES: BlockRule[] = [
  { pattern: /^\/api\/auth(\/|$)/, reason: "로그인 경로" },
  { pattern: /^\/api\/internal(\/|$)/, reason: "내부 전용 경로" },
  { pattern: /^\/api\/api-catalog(\/|$)/, reason: "사용법 안내는 get_api_catalog 로만 조회" },
  { pattern: /\/admin\/users(\/|$)/, reason: "사용자 관리" },
  { app: "portal", pattern: /^\/api\/chat(\/|$)/, reason: "포털 기존 챗봇" },
  { app: "portal", pattern: /^\/api\/[^/]+-write(\/|$)/, reason: "포털 기존 챗봇 쓰기" },
  { app: "portal", pattern: /^\/api\/hr-read(\/|$)/, reason: "포털 기존 챗봇 조회" },
  { app: "portal", pattern: /^\/api\/schemas(\/|$)/, reason: "포털 기존 챗봇 스키마" },
  { app: "portal", pattern: /^\/api\/push(\/|$)/, reason: "알림 발송" },
  { app: "portal", pattern: /^\/api\/dev-chat(\/|$)/, reason: "개발자 챗봇 자신" },
  { pattern: /\/send$/, reason: "외부로 보내는 기능" },
  { pattern: /chat-test/, reason: "외부로 보내는 기능" },
  { pattern: /\/share$/, reason: "외부로 보내는 기능" },
  { app: "translator", pattern: /^\/api\/admin\/records\/delete(\/|$)/, reason: "회의 기록 삭제" },
];

const EXTRA_REASON = "추가 차단 목록(DEV_CHAT_BLOCK)";

/** DEV_CHAT_BLOCK 을 정규식 목록으로 읽는다. 잘못된 정규식은 건너뛴다. */
function extraPatterns(): RegExp[] {
  const raw = process.env.DEV_CHAT_BLOCK ?? "";
  const out: RegExp[] = [];
  for (const piece of raw.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)) {
    try {
      out.push(new RegExp(piece));
    } catch {
      console.warn("[dev-chat] DEV_CHAT_BLOCK 에 잘못된 정규식이 있어 건너뜀");
    }
  }
  return out;
}

/** 경로의 끝 / 와 대소문자 차이로 빠져나가지 않게 맞춘다. */
function normalizePath(path: string): string {
  return path.toLowerCase().replace(/\/+$/, "");
}

/** 차단 대상이면 이유 문구, 아니면 null. 경로는 앱 base 를 뺀 /api/... 형태. */
export function blockedReason(appKey: string, path: string): string | null {
  const p = normalizePath(path);
  for (const rule of BUILTIN_RULES) {
    if (rule.app && rule.app !== appKey) continue;
    if (rule.pattern.test(p)) return rule.reason;
  }
  for (const re of extraPatterns()) {
    if (re.test(`${appKey}:${path}`) || re.test(path)) return EXTRA_REASON;
  }
  return null;
}
