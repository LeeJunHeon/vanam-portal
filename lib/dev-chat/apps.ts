// 개발자용 챗봇 앱 주소표 — 직원 쿠키는 이 표에 있는 주소로만 보낸다.
// 앱 이름·설명은 lib/portal-apps.ts 의 PORTAL_APPS 를 그대로 쓰고, 포털 자신을 더한다.
import { PORTAL_APPS } from "@/lib/portal-apps";

/** 챗봇이 부를 수 있는 앱 하나 */
export interface DevChatApp {
  key: string;
  name: string;
  description: string;
  /** 화면 바로가기에 쓰는 공개 경로(예: /equipment, 포털은 "") */
  publicBase: string;
  /** 관문이 서버 안에서 부르는 내부 주소(앱 base 포함) */
  internalUrl: string;
}

/** 내부 주소 기본값. 환경 변수 DEV_CHAT_URL_<KEY 대문자> 로 덮어쓸 수 있다. */
const DEFAULT_INTERNAL_URLS: Record<string, string> = {
  inventory: "http://inventory-web-nextjs:3000/inventory",
  equipment: "http://equipment-web-nextjs:3003/equipment",
  hr: "http://hr-nextjs:3000/hr",
  office: "http://office-web-nextjs:3000/office",
  process: "http://process-web-nextjs:3000/process",
  assistant: "http://ai-assistant-web:8000/assistant",
  translator: "http://192.168.0.83:8790/translator",
  portal: "http://127.0.0.1:3000",
};

const PORTAL_SELF = {
  key: "portal",
  name: "포털",
  description: "포털 첫 화면·런처·알림·서버 상태",
  base: "",
};

/** 환경 변수 덮어쓰기를 반영한 내부 주소(끝의 / 제거). */
function internalUrlFor(key: string): string {
  const fromEnv = process.env[`DEV_CHAT_URL_${key.toUpperCase()}`]?.trim();
  return (fromEnv || DEFAULT_INTERNAL_URLS[key] || "").replace(/\/+$/, "");
}

/** 주소표 전체(내부 주소가 비어 있는 앱은 뺀다). */
export function listDevChatApps(): DevChatApp[] {
  const entries = [...Object.values(PORTAL_APPS), PORTAL_SELF];
  return entries
    .map((a) => ({
      key: a.key,
      name: a.name,
      description: a.description,
      publicBase: a.base,
      internalUrl: internalUrlFor(a.key),
    }))
    .filter((a) => a.internalUrl !== "");
}

/** 키로 앱을 찾는다. 없으면 null. */
export function findDevChatApp(key: unknown): DevChatApp | null {
  if (typeof key !== "string") return null;
  return listDevChatApps().find((a) => a.key === key) ?? null;
}

/** 앱 base: 내부 주소의 경로 부분(예: /translator, 포털은 ""). 주소가 잘못되면 "". */
export function appBase(app: DevChatApp): string {
  try {
    return new URL(app.internalUrl).pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}
