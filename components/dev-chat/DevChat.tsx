"use client";

// 개발자용 챗봇 채팅 화면. 대화는 화면 상태에만 둔다(저장하지 않음).
// 진행 단계와 답 글을 실시간(SSE)으로 받고, 안 되면 폴링으로 자동 전환한다.
import { useEffect, useRef, useState } from "react";
import { Loader2, Plus, Send, Terminal } from "lucide-react";
import Markdown from "@/components/dev-chat/Markdown";
import { followJob, startJob, type ChatMsg } from "@/components/dev-chat/client";

/** 진행 중 표시(마지막 단계 문구 + 이어서 써지는 답) */
interface Live {
  step: string;
  text: string;
}

const FIRST_STEP = "요청 보내는 중";

function newConversationId(): string {
  return crypto.randomUUID();
}

function Bubble({ msg, bases }: { msg: ChatMsg; bases: string[] }) {
  const mine = msg.role === "user";
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed break-words ${
          mine ? "bg-blue-500 text-white whitespace-pre-wrap" : "bg-white text-gray-800 border border-gray-200"
        }`}
      >
        {mine ? msg.content : <Markdown text={msg.content} bases={bases} />}
        {!mine && typeof msg.neurons === "number" && msg.neurons > 0 && (
          <p className="mt-1 text-[10px] text-gray-400">
            사용량 {Math.round(msg.neurons)} neurons{msg.usage ? ` · ${msg.usage}` : ""}
          </p>
        )}
      </div>
    </div>
  );
}

function LiveBubble({ live, bases }: { live: Live; bases: string[] }) {
  return (
    <div className="space-y-1.5">
      {live.text && <Bubble msg={{ role: "assistant", content: live.text }} bases={bases} />}
      <div className="flex items-center gap-2 text-[12px] text-gray-500">
        <Loader2 size={14} className="animate-spin" /> {live.step || "처리 중"}…
      </div>
    </div>
  );
}

function ChatHeader({ onReset }: { onReset: () => void }) {
  return (
  <header className="flex items-center justify-between mb-3">
    <div className="flex items-center gap-2">
      <div className="w-8 h-8 rounded-lg bg-blue-500 flex items-center justify-center">
        <Terminal size={16} className="text-white" />
      </div>
      <h1 className="text-sm font-bold text-gray-900">개발자 챗봇</h1>
    </div>
    <button
      type="button"
      onClick={onReset}
      className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-gray-100 text-gray-700 text-[12px] font-semibold border border-gray-200 transition-colors"
    >
      <Plus size={14} /> 새 대화
    </button>
  </header>
  );
}

function ChatInput({ value, onChange, onSend, busy }: { value: string; onChange: (v: string) => void; onSend: () => void; busy: boolean }) {
  return (
  <form
    className="mt-3 flex gap-2"
    onSubmit={(e) => {
      e.preventDefault();
      onSend();
    }}
  >
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          onSend();
        }
      }}
      rows={2}
      placeholder="무엇을 할까요? (Enter 보내기, Shift+Enter 줄바꿈)"
      className="flex-1 resize-none px-3 py-2 rounded-xl border border-gray-200 bg-white text-[13px] text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-200"
    />
    <button
      type="submit"
      disabled={busy || !value.trim()}
      className="px-3 rounded-xl bg-blue-500 hover:bg-blue-600 text-white disabled:bg-gray-200 disabled:text-gray-400 transition-colors"
      aria-label="보내기"
    >
      <Send size={16} />
    </button>
  </form>
  );
}

/** 대화 상태와 보내기·새 대화 처리 */
function useDevChatSession() {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [live, setLive] = useState<Live | null>(null);
  const conversationRef = useRef<string>(newConversationId());
  const abortRef = useRef<AbortController | null>(null);

  // 페이지를 떠나면 연결을 닫는다
  useEffect(() => () => abortRef.current?.abort(), []);

  function finish(history: ChatMsg[], content: string, abort: AbortController, neurons?: number, usage?: string) {
    if (abort.signal.aborted) return;
    setMessages([...history, { role: "assistant", content, neurons, usage }]);
    setLive(null);
    abort.abort();
  }

  async function send() {
    const text = input.trim();
    if (!text || live !== null) return;
    const history: ChatMsg[] = [...messages, { role: "user", content: text }];
    setMessages(history);
    setInput("");
    setLive({ step: FIRST_STEP, text: "" });
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      const jobId = await startJob(conversationRef.current, history);
      await followJob(jobId, {
        onStep: (step) => setLive((l) => (l ? { ...l, step } : l)),
        onDelta: (t) => setLive((l) => (l ? { ...l, text: l.text + t } : l)),
        onReplace: (t) => setLive((l) => (l ? { ...l, text: t } : l)),
        onDone: (content, neurons, usage) => finish(history, content, abort, neurons, usage),
        onError: (message) => finish(history, message, abort),
      }, abort.signal);
    } catch (e) {
      finish(history, e instanceof Error ? e.message : "요청 중 오류가 났습니다.", abort);
    }
  }

  function reset() {
    abortRef.current?.abort();
    conversationRef.current = newConversationId();
    setMessages([]);
    setInput("");
    setLive(null);
  }

  return { messages, input, setInput, live, send, reset };
}

export default function DevChat({ linkBases }: { linkBases: string[] }) {
  const { messages, input, setInput, live, send, reset } = useDevChatSession();
  const endRef = useRef<HTMLDivElement>(null);
  const busy = live !== null;
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, live?.text, live?.step]);

  return (
    <div className="max-w-3xl mx-auto h-screen flex flex-col p-3 sm:p-6">
      <ChatHeader onReset={reset} />
      <main className="flex-1 overflow-y-auto space-y-2.5 rounded-2xl bg-gray-50 border border-gray-200 p-3">
        {messages.length === 0 && !busy && (
          <p className="text-center text-[12px] text-gray-400 mt-6">
            내 권한으로 ERP 를 조회·등록합니다. 수정·삭제는 실행 전에 한 번 더 묻습니다.
          </p>
        )}
        {messages.map((m, i) => (
          <Bubble key={i} msg={m} bases={linkBases} />
        ))}
        {live && <LiveBubble live={live} bases={linkBases} />}
        <div ref={endRef} />
      </main>
      <ChatInput value={input} onChange={setInput} onSend={() => void send()} busy={busy} />
    </div>
  );
}
