// 개발자 챗봇 답 글용 작은 마크다운 렌더러(새 패키지·innerHTML 없이 React 요소로만).
// 지원: 문단·줄바꿈, **굵게**, `코드`, - 목록, 1. 목록, | 표 |(머리줄 + 구분줄), [이름](/경로) 링크(허용 경로만).
// 글이 이어서 들어오는 중이라 형식이 덜 끝났으면 글자 그대로 보여 준다.
import type { ReactNode } from "react";

const INLINE_RE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[([^\]\n]+)\]\((\/[^)\s]*)\))/g;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const UL_RE = /^\s*[-*]\s+(.*)$/;
const OL_RE = /^\s*\d+[.)]\s+(.*)$/;
const HEADING_RE = /^\s*#{1,6}\s+(.*)$/;

/** 앱 화면 경로로 시작하는 상대 링크만 허용한다. */
export function isAllowedLink(href: string, bases: string[]): boolean {
  if (href === "/") return true;
  if (href.startsWith("//") || href.includes("\\")) return false;
  return bases.some((b) => href === b || href.startsWith(b + "/") || href.startsWith(b + "?"));
}

/** 한 줄 안의 굵게·코드·링크를 React 요소로 바꾼다. */
function renderInline(text: string, bases: string[], keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0;
    const key = `${keyBase}-${n++}`;
    let node: ReactNode = null;
    if (m[1]) node = <code key={key} className="px-1 py-0.5 rounded bg-gray-100 text-[12px] font-mono">{m[1].slice(1, -1)}</code>;
    else if (m[2]) node = <strong key={key}>{renderInline(m[2].slice(2, -2), bases, key)}</strong>;
    else if (m[3] && isAllowedLink(m[5], bases)) {
      node = (
        <a key={key} href={m[5]} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline hover:text-blue-800">
          {m[4]}
        </a>
      );
    }
    if (node === null) continue;
    out.push(text.slice(last, idx), node);
    last = idx + m[0].length;
  }
  out.push(text.slice(last));
  return out.filter((x) => x !== "");
}

/** | a | b | → ["a", "b"] */
function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

/** 표 블록(머리줄·구분줄·본문줄) */
function renderTable(lines: string[], bases: string[], key: string): ReactNode {
  const head = splitRow(lines[0]);
  const rows = lines.slice(2).map(splitRow);
  return (
    <div key={key} className="overflow-x-auto my-1.5">
      <table className="min-w-full text-[12px] border-collapse">
        <thead>
          <tr>
            {head.map((c, i) => (
              <th key={i} className="px-2 py-1 border border-gray-200 bg-gray-50 text-left font-semibold whitespace-nowrap">{renderInline(c, bases, `${key}-h${i}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((c, ci) => (
                <td key={ci} className="px-2 py-1 border border-gray-200 align-top">{renderInline(c, bases, `${key}-${ri}-${ci}`)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 목록 블록 */
function renderList(items: string[], ordered: boolean, bases: string[], key: string): ReactNode {
  const children = items.map((it, i) => <li key={i}>{renderInline(it, bases, `${key}-${i}`)}</li>);
  return ordered
    ? <ol key={key} className="list-decimal pl-5 my-1 space-y-0.5">{children}</ol>
    : <ul key={key} className="list-disc pl-5 my-1 space-y-0.5">{children}</ul>;
}

/** 문단 블록(줄바꿈 유지, 제목 줄은 굵게) */
function renderParagraph(lines: string[], bases: string[], key: string): ReactNode {
  return (
    <p key={key} className="my-1">
      {lines.map((l, i) => {
        const h = l.match(HEADING_RE);
        const inner = h ? <strong>{renderInline(h[1], bases, `${key}-${i}`)}</strong> : renderInline(l, bases, `${key}-${i}`);
        return <span key={i}>{i > 0 && <br />}{inner}</span>;
      })}
    </p>
  );
}

/** i 줄부터 같은 종류의 줄을 모은다(test 는 줄 번호를 받는다). */
function collect(lines: string[], i: number, test: (j: number) => boolean): string[] {
  const out: string[] = [];
  while (i + out.length < lines.length && test(i + out.length)) out.push(lines[i + out.length]);
  return out;
}

/** j 줄이 표의 시작(머리줄 + 구분줄)인지 */
function isTableStart(lines: string[], j: number): boolean {
  return lines[j].trim().startsWith("|") && j + 1 < lines.length && TABLE_SEP_RE.test(lines[j + 1]);
}

/** j 줄이 문단에 들어가는 줄인지 */
function isParagraphLine(lines: string[], j: number): boolean {
  const l = lines[j];
  return l.trim() !== "" && !UL_RE.test(l) && !OL_RE.test(l) && !isTableStart(lines, j);
}

/** 답 글 전체를 블록 단위로 렌더링한다. */
export function renderMarkdown(text: string, bases: string[]): ReactNode[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const key = `b${i}`;
    if (line.trim() === "") { i += 1; continue; }
    if (isTableStart(lines, i)) {
      const rows = [line, lines[i + 1], ...collect(lines, i + 2, (j) => lines[j].trim().startsWith("|"))];
      blocks.push(renderTable(rows, bases, key));
      i += rows.length;
    } else if (UL_RE.test(line) || OL_RE.test(line)) {
      const ordered = OL_RE.test(line);
      const re = ordered ? OL_RE : UL_RE;
      const items = collect(lines, i, (j) => re.test(lines[j]));
      blocks.push(renderList(items.map((l) => (l.match(re) as RegExpMatchArray)[1]), ordered, bases, key));
      i += items.length;
    } else {
      const para = collect(lines, i, (j) => isParagraphLine(lines, j));
      const take = para.length > 0 ? para : [line];
      blocks.push(renderParagraph(take, bases, key));
      i += take.length;
    }
  }
  return blocks;
}

/** 답 글 컴포넌트 */
export default function Markdown({ text, bases }: { text: string; bases: string[] }) {
  return <div className="space-y-0.5">{renderMarkdown(text, bases)}</div>;
}
