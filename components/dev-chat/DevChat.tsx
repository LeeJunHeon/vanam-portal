"use client";

// 개발자용 챗봇 채팅 화면. 대화는 화면 상태에만 둔다(저장하지 않음).
import { useRef, useState, type ReactNode } from "react";
import { Loader2, Plus, Send, Terminal } from "lucide-react";

interface Msg {
  role: "user" | "assistant";
  content: string;
}

const POLL_MS = 1500;
const MAX_WAIT_MS = 135_000;
const LINK_RE = /\[([^\]]+)\]\((\/[^)\s]*)\)/g;

/** 새 대화 ID */
function newConversationId(): string {
  return crypto.randomUUID();
}

/** 앱 화면 경로로 시작하는 상대 링크만 허용한다. */
function isAllowedLink(href: string, bases: string[]): boolean {
  if (href === "/") return true;
  if (href.startsWith("//") || href.includes("\\")) return false;
  return bases.some((b) => href === b || href.startsWith(b + "/") || href.startsWith(b + "?"));
}

/** 답 글에서 [이름](/경로) 를 링크로 바꾼다. 허용되지 않은 링크는 글자 그대로 둔다. */
function renderContent(text: string, bases: string[]): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const idx = m.index ?? 0;
    if (!isAllowedLink(m[2], bases)) continue;
    out.push(text.slice(last, idx));
    out.push(
      <a key={idx} href={m[2]} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline hover:text-blue-800">
        {m[1]}
      </a>,
    );
    last = idx + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

/** 작업 결과를 기다린다(끝나면 답 또는 오류 문구). */
async function waitForResult(jobId: string): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < MAX_WAIT_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const res = await fetch(`/api/dev-chat/result?jobId=${encodeURIComponent(jobId)}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return data.error || "결과를 가져오지 못했습니다.";
    if (data.status === "done") return data.content || "";
    if (data.status === "error") return data.error || "처리 중 오류가 났습니다.";
  }
  return "응답이 너무 오래 걸려 기다리기를 멈췄습니다.";
}

/** 메시지를 보내고 답을 받는다. */
async function ask(conversationId: string, messages: Msg[]): Promise<string> {
  const res = await fetch("/api/dev-chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId, messages }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.jobId) return data.error || "요청을 보내지 못했습니다.";
  return waitForResult(data.jobId);
}

function Bubble({ msg, bases }: { msg: Msg; bases: string[] }) {
  const mine = msg.role === "user";
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
          mine ? "bg-blue-500 text-white" : "bg-white text-gray-800 border border-gray-200"
        }`}
      >
        {mine ? msg.content : renderContent(msg.content, bases)}
      </div>
    </div>
  );
}

export default function DevChat({ linkBases }: { linkBases: string[] }) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const conversationRef = useRef<string>(newConversationId());
  const endRef = useRef<HTMLDivElement>(null);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    const next: Msg[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setInput("");
    setBusy(true);
    const conversationId = conversationRef.current;
    const answer = await ask(conversationId, next).catch(() => "요청 중 오류가 났습니다.");
    if (conversationRef.current === conversationId) {
      setMessages([...next, { role: "assistant", content: answer }]);
    }
    setBusy(false);
    setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
  }

  function reset() {
    conversationRef.current = newConversationId();
    setMessages([]);
    setInput("");
    setBusy(false);
  }

  return (
    <div className="max-w-3xl mx-auto h-screen flex flex-col p-3 sm:p-6">
      <header className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-blue-500 flex items-center justify-center">
            <Terminal size={16} className="text-white" />
          </div>
          <h1 className="text-sm font-bold text-gray-900">개발자 챗봇</h1>
        </div>
        <button
          type="button"
          onClick={reset}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-gray-100 text-gray-700 text-[12px] font-semibold border border-gray-200 transition-colors"
        >
          <Plus size={14} /> 새 대화
        </button>
      </header>

      <main className="flex-1 overflow-y-auto space-y-2.5 rounded-2xl bg-gray-50 border border-gray-200 p-3">
        {messages.length === 0 && (
          <p className="text-center text-[12px] text-gray-400 mt-6">
            내 권한으로 ERP 를 조회·등록합니다. 수정·삭제는 실행 전에 한 번 더 묻습니다.
          </p>
        )}
        {messages.map((m, i) => (
          <Bubble key={i} msg={m} bases={linkBases} />
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-[12px] text-gray-500">
            <Loader2 size={14} className="animate-spin" /> 처리 중…
          </div>
        )}
        <div ref={endRef} />
      </main>

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          rows={2}
          placeholder="무엇을 할까요? (Enter 보내기, Shift+Enter 줄바꿈)"
          className="flex-1 resize-none px-3 py-2 rounded-xl border border-gray-200 bg-white text-[13px] text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-200"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="px-3 rounded-xl bg-blue-500 hover:bg-blue-600 text-white disabled:bg-gray-200 disabled:text-gray-400 transition-colors"
          aria-label="보내기"
        >
          <Send size={16} />
        </button>
      </form>
    </div>
  );
}
