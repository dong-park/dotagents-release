/**
 * rich-answer 의 글 바꾸기. pi 에 기대지 않는 순수 함수만 둔다. 테스트: pi/test_rich_answer.mjs
 * 1. 제목: 「**굵은 글**」 한 줄이나 마크다운 제목을 막대 붙은 제목으로 바꾸고 앞뒤에 빈 줄을 둔다.
 * 2. 비교 카드: ```compare 블록을 테두리 상자로 그린다. 답이 다 온 뒤에만 그린다.
 */

/** 비교 카드와 영상 카드 글이 차지할 최대 칸 수 */
export const MAX_COLS = 72;
const FENCE_LINE = /^\s*(`{3,}|~{3,})/;
const ANSI = /\x1b\[[0-9;]*m/g;
const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;

/** 터미널 칸 수. 한글·한자는 두 칸, 색 코드는 0칸이다. */
export function cells(text: string): number {
  let n = 0;
  for (const ch of text.replace(ANSI, "")) n += WIDE.test(ch) ? 2 : 1;
  return n;
}

export type Paint = {
  /** 제목 앞 막대 색과, 막대 뒤 제목 글자 색으로 돌아가는 코드 */
  bar: (s: string) => string;
  border: (s: string) => string;
  head: (s: string) => string;
  cell: (s: string) => string;
  bad: (s: string) => string;
  good: (s: string) => string;
  arrow: (s: string) => string;
};

export const plain: Paint = { bar: (s) => s, border: (s) => s, head: (s) => s, cell: (s) => s, bad: (s) => s, good: (s) => s, arrow: (s) => s };

// 코드 블록 바깥 줄만 f 로 바꾼다. 블록 안 줄은 그대로 둔다.
function outsideFences(lines: string[], f: (line: string, i: number) => string[]): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  lines.forEach((line, i) => {
    const m = FENCE_LINE.exec(line);
    if (fence) {
      out.push(line);
      const t = line.trim();
      if (t.length >= fence.length && [...t].every((ch) => ch === fence![0])) fence = null;
      return;
    }
    if (m) {
      fence = m[1];
      out.push(line);
      return;
    }
    out.push(...f(line, i));
  });
  return out;
}

const BOLD_LINE = /^\*\*([^*\n]+?)\*\*:?\s*$/;
const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;

/** 제목으로 볼 줄이면 제목 글자를, 아니면 null 을 준다. */
export function headingText(line: string): string | null {
  const h = HEADING.exec(line);
  if (h) return h[1].replace(/^▍\s*/, "");
  const b = BOLD_LINE.exec(line);
  if (!b) return null;
  const text = b[1].trim();
  // 굵게 쓴 문장 한 줄은 제목이 아니다. 콜론으로 끝나거나 짧고 문장부호로 끝나지 않을 때만 제목으로 본다.
  if (line.trimEnd().endsWith(":") || text.endsWith(":")) return text.replace(/:$/, "");
  return cells(text) <= 40 && !/[.!?。]$/.test(text) ? text : null;
}

/** 제목 줄을 「## ▍제목」으로 바꾸고 앞뒤에 빈 줄을 둔다. */
export function headings(markdown: string, paint: Paint = plain): string {
  const lines = markdown.split("\n");
  const out = outsideFences(lines, (line) => {
    const text = headingText(line);
    if (text === null) return [line];
    return ["", `## ${paint.bar("▍")}${text}`, ""];
  });
  const md = out.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
  return markdown.endsWith("\n") ? md : md.replace(/\n+$/, "");
}

const COMPARE = /^([ \t]*)(`{3,}|~{3,})compare[ \t]*\n([\s\S]*?)\n\1\2[ \t]*$/gm;

type Cell = { text: string; tone: "cell" | "bad" | "good" };

function parseCell(raw: string): Cell {
  const t = raw.trim();
  if (t.startsWith("!")) return { text: t.slice(1).trim(), tone: "bad" };
  if (t.startsWith("+")) return { text: t.slice(1).trim(), tone: "good" };
  return { text: t, tone: "cell" };
}

export type Compare = { heads: string[]; rows: Cell[][] };

/** compare 블록 본문을 읽는다. 첫 줄은 칸 제목, 다음 줄부터 단계다. 칸은 | 로 나눈다. 칸이 2~3개가 아니면 null. */
export function parseCompare(body: string): Compare | null {
  const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const split = (l: string) => l.replace(/^\||\|$/g, "").split("|");
  const heads = split(lines[0]).map((h) => h.trim());
  if (heads.length < 2 || heads.length > 3) return null;
  const rows = lines.slice(1).map((l) => {
    const cs = split(l).map(parseCell);
    while (cs.length < heads.length) cs.push({ text: "", tone: "cell" });
    return cs.slice(0, heads.length);
  });
  return { heads, rows };
}

function fit(text: string, width: number): string {
  if (cells(text) <= width) return text;
  let out = "";
  for (const ch of text) {
    if (cells(out + ch) > width - 1) break;
    out += ch;
  }
  return `${out}…`;
}

function center(text: string, width: number): string {
  const t = fit(text, width);
  const gap = width - cells(t);
  const left = Math.floor(gap / 2);
  return " ".repeat(left) + t + " ".repeat(gap - left);
}

function left(text: string, width: number): string {
  const t = fit(text, width);
  return t + " ".repeat(width - cells(t));
}

const GAP = 3;

// 칸 여러 개를 나란히 둔 상자 하나를 그린다. 줄마다 가로 칸 수가 같다.
function box(heads: string[], rows: Cell[][], colW: number, paint: Paint): string[] {
  const inner = heads.length * colW + (heads.length - 1) * GAP;
  const edge = (l: string, r: string) => paint.border(`${l}${"─".repeat(inner + 2)}${r}`);
  const line = (parts: string[]) => `${paint.border("│")} ${parts.join(" ".repeat(GAP))} ${paint.border("│")}`;
  const out = [edge("╭", "╮"), line(heads.map((h) => paint.head(left(h, colW)))), line(heads.map(() => " ".repeat(colW)))];
  rows.forEach((row, i) => {
    if (i > 0) out.push(line(row.map(() => paint.arrow(center("↓", colW)))));
    out.push(line(row.map((c) => (c.text ? paint[c.tone](center(c.text, colW)) : " ".repeat(colW)))));
  });
  out.push(edge("╰", "╯"));
  return out;
}

/** 비교 카드를 줄 목록으로 그린다. 나란히 놓을 폭이 모자라면 칸마다 상자 하나씩 위아래로 쌓는다. */
export function drawCompare(c: Compare, width: number, paint: Paint = plain): string[] {
  const total = Math.min(width, MAX_COLS + 4);
  const want = Math.max(...c.heads.map(cells), ...c.rows.flat().map((x) => cells(x.text))) + 2;
  const n = c.heads.length;
  const side = Math.floor((total - 4 - (n - 1) * GAP) / n);
  if (side >= want) return box(c.heads, c.rows, Math.min(side, Math.max(want, 16)), paint);
  const colW = Math.max(4, total - 4);
  return c.heads.flatMap((h, k) => [...box([h], c.rows.map((r) => [r[k]]), colW, paint), ""]).slice(0, -1);
}

/** 줄 하나를 인라인 코드로 감싼다. 마크다운이 공백과 기호를 건드리지 않게 한다. */
export function codeSpan(line: string): string {
  const content = line || "\u00a0";
  const fence = "`".repeat(Math.max(0, ...Array.from(content.matchAll(/`+/g), (m) => m[0].length)) + 1);
  const pad = content.startsWith("`") || content.endsWith("`") ? " " : "";
  return `${fence}${pad}${content}${pad}${fence}`;
}

/** ```compare 블록을 카드로 바꾼다. 읽지 못한 블록은 그대로 둔다. */
export function compareCards(markdown: string, width: number, paint: Paint = plain): string {
  return markdown.replace(COMPARE, (block, indent: string, _fence: string, body: string) => {
    const c = parseCompare(body);
    if (!c) return block;
    const lines = drawCompare(c, width - indent.length, paint);
    return `\n${lines.map((l) => indent + codeSpan(l)).join("  \n")}\n`;
  });
}

/** 답 글 하나를 바꾼다. 그림·영상 카드(media)와 비교 카드는 답이 다 온 뒤에만 그린다. */
export function richAnswer(markdown: string, width: number, streaming: boolean, paint: Paint = plain, media?: (md: string, width: number) => string): string {
  let md = markdown;
  if (!streaming) md = compareCards(media ? media(md, width) : md, width, paint);
  return headings(md, paint);
}
