// 요청 Cookie 머리글에서 포털 로그인 쿠키만 골라낸다.
// 쿠키 값은 메모리에서만 다루며 로그·DB·응답 어디에도 남기지 않는다.

const SESSION_COOKIE_RE = /^__Secure-authjs\.session-token(?:\.(\d+))?$/;

/** 쿠키 이름의 나뉜 번호(.0 .1 …). 번호가 없으면 -1(나뉘지 않은 쿠키). */
function chunkIndex(name: string): number {
  const m = name.match(SESSION_COOKIE_RE);
  return m && m[1] !== undefined ? Number(m[1]) : -1;
}

/**
 * Cookie 머리글 값에서 __Secure-authjs.session-token(및 .0 .1 …)만 번호 순으로 골라
 * 다시 Cookie 머리글 값으로 만든다. 없으면 빈 문자열.
 */
export function pickSessionCookies(cookieHeader: string | null | undefined): string {
  if (!cookieHeader) return "";
  const picked: { name: string; value: string; order: number }[] = [];
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!SESSION_COOKIE_RE.test(name)) continue;
    picked.push({ name, value: part.slice(eq + 1).trim(), order: chunkIndex(name) });
  }
  picked.sort((a, b) => a.order - b.order);
  return picked.map((c) => `${c.name}=${c.value}`).join("; ");
}
