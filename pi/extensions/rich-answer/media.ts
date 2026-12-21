/**
 * rich-answer 의 그림 자리. 답이 다 온 뒤에만 바꾼다. 테스트: pi/test_rich_answer.mjs
 * ⑦ 한 줄에 따로 쓴 `![설명](/경로.png)` 를 그 자리에 그림으로 그린다. 아래에 설명과 「크게 보기」 링크를 둔다. 60칸보다 좁은 화면에서는 링크만 둔다.
 * ⑥ 한 줄에 따로 쓴 유튜브 주소를 썸네일·제목·채널 카드로 그린다. 정보를 아직 못 받았으면 제목 없는 카드다.
 * 그림 줄은 pi-tui Image 가 만든 줄을 코드 조각으로 감싸 넣는다. 빈 줄은 마크다운이 지우지 않게 줄바꿈 없는 공백으로 채운다.
 */
import { cells, MAX_COLS } from "./render.ts";

const FENCE_LINE = /^\s*(`{3,}|~{3,})/;
const NBSP = "\u00a0";

export type Video = { title?: string; author?: string; png?: string };
export type MediaDeps = {
  /** 그림 파일을 최대 cols 칸, rows 줄로 그린 줄들. 그리지 못하면 null. */
  image(path: string, cols: number, rows: number): string[] | null;
  /** 받아 둔 영상 정보. 없으면 null. */
  video(id: string): Video | null;
  exists(path: string): boolean;
};

/** 유튜브 주소에서 영상 id 를 꺼낸다. */
export function youtubeId(url: string): string | null {
  const m =
    /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/)([\w-]{11})/.exec(url) ??
    /^https?:\/\/youtu\.be\/([\w-]{11})/.exec(url);
  return m ? m[1] : null;
}

/** 글 속 유튜브 영상 id 를 나온 순서대로 겹치지 않게. */
export function youtubeIds(text: string): string[] {
  const ids: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s)<>\]]+/g)) {
    const id = youtubeId(m[0]);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

const IMAGE_LINE = /^\s*!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)\s*$/;
const LINK_LINE = /^\s*(?:[-*]\s+)?(?:\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?\s*\)|<?(https?:\/\/[^\s>]+)>?)\s*$/;

function local(target: string): string | null {
  if (target.startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(target).pathname);
    } catch {
      return null;
    }
  }
  return target.startsWith("/") ? target : null;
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

// 제목을 width 칸 두 줄까지 낱말 사이로 나눈다. 넘치면 둘째 줄 끝을 … 로 줄인다.
function twoLines(text: string, width: number): string[] {
  if (cells(text) <= width) return [text];
  const words = text.split(/\s+/);
  let first = "";
  while (words.length && cells(first ? `${first} ${words[0]}` : words[0]) <= width) first = first ? `${first} ${words.shift()}` : words.shift()!;
  if (!first) return [fit(text, width)];
  return [first, fit(words.join(" "), width)];
}

// 마크다운이 굵게·링크로 읽지 않게 기호를 무른다.
const escape = (s: string) => s.replace(/([\\`*_[\]<>#|])/g, "\\$1");

function block(lines: string[]): string {
  return `\n${lines.map((l) => l || NBSP).join("  \n")}\n`;
}

// pi 마크다운은 그림 줄에 왼쪽 여백을 붙이지 않는다. 글과 같은 칸에서 시작하게 답 여백(1칸)만큼 민다.
export const IMAGE_PAD = 1;
// kitty 그림 줄은 수백 KB 이고 4096자 조각마다 `_` 가 든다. 마크다운이 `_` 마다 강조 짝을 줄 끝까지 찾아 그림 한 장에 0.2초가 든다.
// 코드 조각 안은 마크다운이 읽지 않고 그대로 낸다.
const verbatim = (l: string) => (l.includes("\x1b_G") && !l.includes("`") ? `\`${l}\`` : l);
const padImage = (lines: string[]) => lines.map((l, i) => (i === 0 ? NBSP.repeat(IMAGE_PAD) + verbatim(l) : l));

export const CHART_COLS = 60;
export const CHART_ROWS = 20;
export const THUMB_COLS = 24;
export const THUMB_ROWS = 8;
// 터미널로 보내는 그림 자료가 스크롤과 원격 화면을 느리게 한다. 가장 큰 그림 칸에 보이는 크기까지만 보낸다.
// 칸 하나를 16×32픽셀로 본다. 원본은 「크게 보기」로 연다.
export const IMAGE_BOX = { w: CHART_COLS * 16, h: CHART_ROWS * 32 };

/** 그림을 칸에 넣는 긴 변. 가로와 세로가 모두 칸에 든다. 키우지는 않는다. */
export function fitSide(w: number, h: number, box: { w: number; h: number }): number {
  return Math.round(Math.max(w, h) * Math.min(box.w / w, box.h / h, 1));
}

// 폰처럼 좁은 화면에는 그림을 보내지 않는다. pi 는 창 크기가 바뀔 때마다 화면의 그림을 전부 다시 보낸다.
// 폰은 중계 서버를 거쳐 붙어서 그 자료가 다 갈 때까지 화면이 멈춘다. linked-images 도 같은 값을 쓴다.
export const NARROW_COLS = 60;
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;

function chart(alt: string, path: string, width: number, deps: MediaDeps): string | null {
  if (!deps.exists(path)) return null;
  const caption = `${alt ? `${escape(alt)} · ` : ""}[크게 보기](<file://${path}>)`;
  if (width < NARROW_COLS) return IMAGE_FILE.test(path) ? block([caption]) : null;
  const img = deps.image(path, Math.min(CHART_COLS, width), CHART_ROWS);
  if (!img) return null;
  // pi-tui 는 그림 줄 수를 내려 잡기도 한다. Rex 처럼 비율대로 그리는 터미널에서는 그림 끝이 그만큼 아래 줄을 덮는다.
  return block([...padImage(img), "", caption]);
}

function card(id: string, url: string, width: number, deps: MediaDeps): string {
  const v = deps.video(id) ?? {};
  const link = `[원본 영상 ↗](${url})`;
  const title = v.title ?? "YouTube 영상";
  const img = v.png && deps.exists(v.png) && width >= NARROW_COLS ? deps.image(v.png, THUMB_COLS, THUMB_ROWS) : null;
  if (!img) {
    const text = [`▶ **${escape(fit(title, width - 2))}**`, v.author ? escape(fit(v.author, width)) : "", link].filter(Boolean);
    return block(text);
  }
  const room = Math.min(width, MAX_COLS) - THUMB_COLS - 2;
  const text = [...twoLines(title, room).map((t) => `**${escape(t)}**`), v.author ? escape(fit(v.author, room)) : "", link].filter(Boolean);
  const pad = NBSP.repeat(THUMB_COLS + 2);
  // 첫 줄은 그림 줄이라 글을 못 붙인다. 둘째 줄부터 그림 오른쪽에 글을 둔다.
  const rows = padImage(img).map((line, i) => (i === 0 ? line : `${pad}${text[i - 1] ?? ""}`));
  for (let i = img.length; i <= text.length; i++) rows.push(`${pad}${text[i - 1]}`);
  return block(rows);
}

/** 답 글에서 그림 줄과 유튜브 줄을 바꾼다. 코드 블록 안은 그대로 둔다. */
export function media(markdown: string, width: number, deps: MediaDeps): string {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    const f = FENCE_LINE.exec(line);
    if (fence) {
      out.push(line);
      const t = line.trim();
      if (t.length >= fence.length && [...t].every((ch) => ch === fence![0])) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      out.push(line);
      continue;
    }
    const im = IMAGE_LINE.exec(line);
    if (im) {
      const path = local(im[2] ?? im[3]);
      const drawn = path ? chart(im[1].trim(), path, width, deps) : null;
      out.push(drawn ?? line);
      continue;
    }
    const lk = LINK_LINE.exec(line);
    const url = lk ? (lk[1] ?? lk[2]) : null;
    const id = url ? youtubeId(url) : null;
    out.push(id && url ? card(id, url, width, deps) : line);
  }
  return out.join("\n");
}
