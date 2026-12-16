// 개발자용 챗봇 공통 타입

/** 모델이 요청한 도구 호출 하나 */
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/** 모델과 주고받는 대화 메시지 */
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  /** 모델 API 는 null 을 거절하므로 항상 문자열(도구 호출만 있는 답은 "") */
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

/** 화면에서 받는 대화 메시지(사용자·도우미만) */
export interface ClientMessage {
  role: "user" | "assistant";
  content: string;
}

/** 관문이 대신 실행할 화면용 API 요청 */
export interface ApiRequest {
  app: string;
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
  /** 받은 뒤 응답 다듬기(앱으로 가는 요청에는 쓰지 않는다) */
  refine?: import("@/lib/dev-chat/refine").RefineOptions;
}

/** 작업 하나를 처리하는 데 필요한 정보(쿠키는 메모리에서만 다룬다) */
export interface RunContext {
  jobId: string;
  userEmail: string;
  /** 포털 세션의 사용자 이름(없으면 빈 글) */
  userName: string;
  conversationId: string;
  cookieHeader: string;
  messages: ClientMessage[];
  deadline: number;
  /** 같은 요청 안에서 받은 앱 API 목록(다시 받지 않는다) */
  catalogCache?: Map<string, import("@/lib/dev-chat/catalog-search").CatalogEntry[]>;
  /** 같은 요청 안에서 모델에게 목록을 이미 준 앱(다시 부르면 짧게 준다) */
  catalogListed?: Set<string>;
  /** 같은 요청 안에서 검색 0건 보완(검색어 없이 다시)을 이미 했는지(한 요청에 한 번만) */
  searchRetried?: boolean;
  /** 같은 요청 안에서 실패한 (도구·앱·method·경로)별 횟수 */
  failCounts?: Map<string, number>;
}

/** 도구 실행 결과(모델에게 줄 문자열 + 기록용 정보) */
export interface ToolOutcome {
  content: string;
  appKey?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  /** 기록 note(예: 반복 차단) */
  note?: string;
  /** 관문이 거절했는지(기록에는 남기지 않는다) */
  rejected?: boolean;
  /** 다듬기 전 목록 항목 수(검색 0건 보완 판단용) */
  listCount?: number;
  /** 이 도구 호출 안에서 관문이 더 부른 요청(기록 표에 tool 행으로 따로 남긴다) */
  extraLogs?: Omit<ToolOutcome, "content" | "extraLogs">[];
}
