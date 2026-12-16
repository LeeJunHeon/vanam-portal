// 포털 앱 정보 — 앱 열(왼쪽 카드)과 런처가 같이 쓴다
import {
  type LucideIcon,
  Award, BarChart3, BookOpen, Briefcase, Building2, Calendar, CalendarCheck, CalendarDays, CheckSquare,
  ClipboardList, Clock, Cpu, Droplet, FileText, Gauge, History, Home, IdCard, Languages, Layers,
  LayoutDashboard, LayoutGrid, ListChecks, Mic, NotebookPen, Package, Plane, QrCode, Search, Settings, Smartphone,
  Sparkles, Target, Users, Wind, Workflow, Wrench,
} from "lucide-react";
import { type AppKey } from "@/lib/launcher";

export interface PortalApp {
  key: AppKey;
  name: string;        // 앱 이름 (카드 제목)
  short: string;       // 약칭 (런처 타일 아래)
  base: string;        // 같은 origin 앱 경로
  description: string;
  icon: LucideIcon;
  iconBgColor: string; // 앱 카드·전체 메뉴 행 아이콘 박스
  iconColor: string;   // 앱 카드 아이콘
  tileBg: string;      // 런처 타일 배경
  tileFg: string;      // 런처 아이콘색
  adminOnly: boolean;  // admin·CEO 만 보임
  container: string;   // /api/nas-status 컨테이너 이름
}

export const PORTAL_APPS: Record<AppKey, PortalApp> = {
  inventory: {
    key: "inventory",
    name: "재고 관리",
    short: "재고",
    base: "/inventory",
    description: "웨이퍼·타겟·가스·소모품 입출고 및 바코드 추적",
    icon: Package,
    iconBgColor: "var(--ui-blue-50)",
    iconColor: "var(--ui-text-blue-500)",
    tileBg: "var(--ui-blue-100)",
    tileFg: "var(--ui-text-blue-600)",
    adminOnly: false,
    container: "inventory-web-nextjs",
  },
  equipment: {
    key: "equipment",
    name: "장비 관리",
    short: "장비",
    base: "/equipment",
    description: "수리·클리닝·Vent 이력 통합 관리",
    icon: Wrench,
    iconBgColor: "var(--ui-green-50)",
    iconColor: "var(--ui-text-green-600)",
    tileBg: "var(--ui-green-100)",
    tileFg: "var(--ui-text-green-700)",
    adminOnly: false,
    container: "equipment-web-nextjs",
  },
  hr: {
    key: "hr",
    name: "인사 관리",
    short: "인사",
    base: "/hr",
    description: "WiFi 자동 출퇴근·휴가·결재·성과 관리",
    icon: Calendar,
    iconBgColor: "var(--ui-purple-50)",
    iconColor: "var(--ui-text-purple-600)",
    tileBg: "var(--ui-purple-100)",
    tileFg: "var(--ui-text-purple-700)",
    adminOnly: false,
    container: "hr-nextjs",
  },
  office: {
    key: "office",
    name: "경영 지원",
    short: "경영지원",
    base: "/office",
    description: "지식재산권·장비관리대장·인사정보카드 통합 관리",
    icon: Briefcase,
    iconBgColor: "var(--ui-indigo-50)",
    iconColor: "var(--ui-text-indigo-500)",
    tileBg: "var(--ui-indigo-100)",
    tileFg: "var(--ui-text-indigo-600)",
    adminOnly: true,
    container: "office-web-nextjs",
  },
  process: {
    key: "process",
    name: "공정 관리",
    short: "공정",
    base: "/process",
    description: "증착 요청 기판 사진 기록",
    icon: Workflow,
    iconBgColor: "var(--ui-amber-50)",
    iconColor: "var(--ui-text-amber-600)",
    tileBg: "var(--ui-amber-100)",
    tileFg: "var(--ui-text-amber-700)",
    adminOnly: false,
    container: "process-web-nextjs",
  },
  translator: {
    key: "translator",
    name: "회의 관리",
    short: "회의",
    base: "/translator",
    description: "회의 기록·회의록 요약, 필요할 때 한↔영 통역",
    icon: NotebookPen,
    iconBgColor: "var(--ui-cyan-50)",
    iconColor: "var(--ui-text-cyan-600)",
    tileBg: "var(--ui-cyan-100)",
    tileFg: "var(--ui-text-cyan-700)",
    adminOnly: false,
    container: "translator",
  },
  assistant: {
    key: "assistant",
    name: "업무 관리",
    short: "업무 관리",
    base: "/assistant",
    description: "메일·채팅·일정에서 AI가 찾은 내 할 일",
    icon: Sparkles,
    iconBgColor: "var(--ui-teal-50)",
    iconColor: "var(--ui-text-teal-500)",
    tileBg: "var(--ui-teal-100)",
    tileFg: "var(--ui-text-teal-700)",
    adminOnly: false,
    container: "ai-assistant-web",
  },
};

// 왼쪽 앱 기본 순서는 lib/launcher.ts 에 둔다 (launcher 가 portal-apps 를 import 하면 순환 참조)
export { DEFAULT_APP_ORDER } from "@/lib/launcher";

// 앱 portal-menus 의 아이콘 이름 → lucide 컴포넌트 (모르는 이름은 LayoutGrid)
const MENU_ICONS: Record<string, LucideIcon> = {
  Home, Package, BarChart3, Clock, QrCode, Search, Layers, Target, Droplet, Building2, Users,
  FileText, Wrench, Wind, Sparkles, Settings, Cpu, Calendar, Plane, CheckSquare, CalendarDays,
  CalendarCheck, Smartphone, Award, IdCard, LayoutDashboard, ListChecks, ClipboardList, History,
  Gauge, Languages, Mic, BookOpen,
};

export function menuIcon(name: string): LucideIcon {
  return Object.prototype.hasOwnProperty.call(MENU_ICONS, name) ? MENU_ICONS[name] : LayoutGrid;
}
