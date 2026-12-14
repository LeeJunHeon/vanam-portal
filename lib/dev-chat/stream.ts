// 모델 스트리밍(SSE) 응답을 읽어 글·도구 호출·사용량으로 조립한다.
// 두 형식을 모두 처리한다: (가) 네이티브 { response, tool_calls } (나) OpenAI { choices: [{ delta, finish_reason }] }.
// reasoning·reasoning_content 조각은 버린다. 이상하면 StreamFallback 을 던져 비스트리밍으로 다시 하게 한다.
import type { ToolCall } from "@/lib/dev-chat/types";

// 글 안에 도구 호출 형식이 섞였는지(모델이 도구 호출을 글로 써 버린 경우)
const TOOL_TEXT_RE = /to=functions\.|"arguments"\s*:|\{\s*"(app|path|method)"\s*:/;
const DONE_MARK = "[DONE]";

/** 스트림을 믿을 수 없어 비스트리밍으로 다시 해야 할 때 */
export class StreamFallback extends Error {}

/** 글 조각을 받을 콜백 */
export type DeltaHandler = (text: string) => void;

/** 조립 결과 */
export interface StreamResult {
  content: string;
  toolCalls: ToolCall[];
  neurons: number;
  firstTokenMs: number | null;
}

interface PartialCall {
  id: string;
  name: string;
  args: string;
}

interface Acc {
  text: string;
  calls: Map<number, PartialCall>;
  finish: string | null;
  neurons: number;
  firstTokenMs: number | null;
  started: number;
}

/** 글 조각을 쌓고 콜백으로 넘긴다. */
function pushText(acc: Acc, text: unknown, onDelta: DeltaHandler): void {
  if (typeof text !== "string" || text === "") return;
  if (acc.firstTokenMs === null) acc.firstTokenMs = Date.now() - acc.started;
  acc.text += text;
  onDelta(text);
}

/** 도구 호출 조각을 index 별로 이어 붙인다(네이티브 형식은 통째로 온다). */
function mergeCalls(acc: Acc, raw: unknown): void {
  if (!Array.isArray(raw)) return;
  raw.forEach((c: Record<string, unknown>, i: number) => {
    const fn = (c.function ?? c) as Record<string, unknown>;
    // index 가 있으면 조각(이어 붙임), 없으면 통째로 온 호출(그 자리를 바꿔 끼움)
    const piece = typeof c.index === "number";
    const index = piece ? (c.index as number) : i;
    const cur = (piece && acc.calls.get(index)) || { id: "", name: "", args: "" };
    if (typeof c.id === "string") cur.id = c.id;
    if (typeof fn.name === "string") cur.name = piece ? cur.name + fn.name : fn.name;
    const a = fn.arguments;
    if (typeof a === "string") cur.args = piece ? cur.args + a : a;
    else if (a && typeof a === "object") cur.args = JSON.stringify(a);
    acc.calls.set(index, cur);
  });
}

/** 청크 하나를 반영한다. */
function applyChunk(acc: Acc, chunk: Record<string, unknown>, onDelta: DeltaHandler): void {
  const o = (chunk.result ?? chunk) as Record<string, unknown>;
  const neurons = Number((o.usage as { neurons?: unknown } | undefined)?.neurons);
  if (Number.isFinite(neurons)) acc.neurons = neurons;
  pushText(acc, o.response, onDelta);
  mergeCalls(acc, o.tool_calls);
  const choice = (o.choices as Record<string, unknown>[] | undefined)?.[0];
  if (!choice) return;
  const delta = (choice.delta ?? {}) as Record<string, unknown>;
  pushText(acc, delta.content, onDelta);
  mergeCalls(acc, delta.tool_calls);
  if (typeof choice.finish_reason === "string") acc.finish = choice.finish_reason;
}

/** SSE 한 줄을 처리한다. 끝 표시면 true. */
function handleLine(acc: Acc, line: string, onDelta: DeltaHandler): boolean {
  if (!line.startsWith("data:")) return false;
  const payload = line.slice(5).trim();
  if (payload === "") return false;
  if (payload === DONE_MARK) return true;
  let chunk: unknown;
  try {
    chunk = JSON.parse(payload);
  } catch {
    throw new StreamFallback("스트림 파싱 실패");
  }
  if (chunk && typeof chunk === "object") applyChunk(acc, chunk as Record<string, unknown>, onDelta);
  return false;
}

/** 완성된 도구 호출 목록을 만든다. 이름이 없거나 인자가 JSON 이 아니면 재시도. */
function finishCalls(acc: Acc): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const [index, c] of [...acc.calls.entries()].sort((a, b) => a[0] - b[0])) {
    const args = c.args.trim() || "{}";
    try {
      JSON.parse(args);
    } catch {
      throw new StreamFallback("도구 인자 미완성");
    }
    if (!c.name) throw new StreamFallback("도구 이름 없음");
    calls.push({ id: c.id || `call_${index}`, type: "function", function: { name: c.name, arguments: args } });
  }
  return calls;
}

/** 다 읽은 뒤 결과를 검사해 돌려준다. */
function finalize(acc: Acc): StreamResult {
  const toolCalls = finishCalls(acc);
  if (acc.finish === "tool_calls" && toolCalls.length === 0) throw new StreamFallback("도구 호출 없음");
  if (TOOL_TEXT_RE.test(acc.text)) throw new StreamFallback("글 안에 도구 호출 형식");
  if (toolCalls.length === 0 && acc.text.trim() === "") throw new StreamFallback("빈 응답");
  return { content: acc.text, toolCalls, neurons: acc.neurons, firstTokenMs: acc.firstTokenMs };
}

/** SSE 응답 본문을 끝까지 읽어 조립한다. */
export async function readModelStream(res: Response, onDelta: DeltaHandler, started: number): Promise<StreamResult> {
  if (!res.body) throw new StreamFallback("스트림 본문 없음");
  const acc: Acc = { text: "", calls: new Map(), finish: null, neurons: 0, firstTokenMs: null, started };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split(/\r?\n/);
    buffer = done ? "" : (lines.pop() ?? "");
    for (const line of lines) {
      if (handleLine(acc, line, onDelta)) {
        await reader.cancel().catch(() => undefined);
        return finalize(acc);
      }
    }
    if (done) return finalize(acc);
  }
}
