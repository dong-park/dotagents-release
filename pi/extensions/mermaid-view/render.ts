/**
 * Mermaid 코드를 PNG 로 만든다. 브라우저 없이 돈다. 넓은 가로 흐름도는 세로 글자 그림으로도 바꾼다.
 * beautiful-mermaid 가 SVG 를 만들고 resvg 가 PNG 로 굽는다.
 * resvg 는 CSS 변수와 color-mix 를 모른다. 굽기 전에 색 값으로 바꾼다.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_BLOCKS = 4;
const COLORS = { bg: "#15161a", fg: "#d5d8dd" };
// [글꼴 파일, 그 파일의 한글 글꼴 이름]. 하나도 없으면 기기의 글꼴을 전부 읽는다. 맥에서 2초쯤 걸린다.
const FONTS: [string, string][] = [
  ["/System/Library/Fonts/AppleSDGothicNeo.ttc", "Apple SD Gothic Neo"],
  ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "Noto Sans CJK KR"],
  ["/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc", "Noto Sans CJK KR"],
  ["/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", "Noto Sans CJK KR"],
];

const FENCE = /^([ \t]*)```mermaid[^\n]*\n([\s\S]*?)\n[ \t]*```[ \t]*$/gm;
const SIDEWAYS = /^([ \t]*(?:flowchart|graph)[ \t]+)(?:LR|RL)\b/m;

// 목록 안에 들여 쓴 블록은 그 들여쓰기만큼 걷어낸다.
const dedent = (body: string, indent: string) =>
  body.split("\n").map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line)).join("\n").trimEnd();

/** 답 글에서 ```mermaid 블록의 코드를 고른다. */
export function mermaidBlocks(text: string): string[] {
  const blocks: string[] = [];
  for (const m of text.matchAll(FENCE)) {
    const code = dedent(m[2], m[1]);
    if (code.trim()) blocks.push(code);
    if (blocks.length === MAX_BLOCKS) break;
  }
  return blocks;
}

/** 가로 흐름도를 세로로 바꾼 코드다. 가로 흐름도가 아니면 null 이다. */
export function tall(code: string): string | null {
  return SIDEWAYS.test(code) ? code.replace(SIDEWAYS, "$1TD") : null;
}

/** 글자 그림의 폭과 줄이다. 그리지 못하면 draw 가 null 을 돌려준다. */
export type Drawing = { width: number; lines: string[] };
type Draw = (code: string) => Drawing | null;

/** 줄 하나를 인라인 코드로 감싼다. pi 내장 Mermaid 그림과 같은 모양이다. 빈 줄은 높이가 없어 nbsp 를 넣는다. */
export function codeSpan(line: string): string {
  const content = line || "\u00a0";
  const fence = "`".repeat(Math.max(0, ...Array.from(content.matchAll(/`+/g), (m) => m[0].length)) + 1);
  const pad = content.startsWith("`") || content.endsWith("`") ? " " : "";
  return `${fence}${pad}${content}${pad}${fence}`;
}

/**
 * pi 내장 그림은 화면보다 넓으면 코드를 그대로 둔다. 그렇게 남은 가로 흐름도를 세로로 그려 그 자리에 넣는다.
 * 세로로도 넘치거나 그리지 못하면 코드를 둔다.
 */
export function tallMarkdown(markdown: string, width: number, draw: Draw): string {
  return markdown.replace(FENCE, (block, indent: string, body: string) => {
    const code = tall(dedent(body, indent));
    const art = code ? draw(code) : null;
    if (!art || art.width > width - indent.length) return block;
    return `${indent ? "" : "\n"}${art.lines.map((line) => indent + codeSpan(line)).join("  \n")}`;
  });
}

/** 폭이 width 인 화면에 글자 그림으로 들어가는지. 원래 방향은 pi 가, 세로로 돌린 것은 tallMarkdown 이 그린다. */
export function fitsText(code: string, width: number, draw: Draw): boolean {
  return [code, tall(code)].some((c) => {
    const art = c ? draw(c) : null;
    return Boolean(art && art.width <= width);
  });
}

type Rgb = [number, number, number];

function rgb(color: string): Rgb | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** 괄호 밖의 쉼표로 나눈다. */
function args(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** SVG 안의 `var(--이름)` 을 색 값으로 바꾼다. 색을 직접 칠한 노드는 글자색을 배경 밝기에 맞춘다. */
export function flatten(svg: string): { svg: string; bg: string } {
  const vars: Record<string, string> = {};
  const root = /<svg[^>]*\sstyle="([^"]*)"/.exec(svg)?.[1] ?? "";
  for (const m of root.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) vars[m[1]] = m[2].trim();
  const block = (/svg\s*\{([^}]*)\}/.exec(svg)?.[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();

  const value = (expr: string, depth = 0): string | null => {
    const e = expr.trim();
    if (depth > 12) return null;
    if (e.startsWith("var(")) {
      const [name, ...fallback] = args(e.slice(4, -1));
      const own = vars[name] === undefined ? null : value(vars[name], depth + 1);
      return own ?? (fallback.length ? value(fallback.join(","), depth + 1) : null);
    }
    if (e.startsWith("color-mix(")) {
      const [, a, b] = args(e.slice(10, -1));
      const am = /^(.*?)\s+([\d.]+)%$/.exec(a ?? "");
      const ca = rgb(value(am ? am[1] : a ?? "", depth + 1) ?? "");
      const cb = rgb(value((b ?? "").replace(/\s+[\d.]+%$/, ""), depth + 1) ?? "");
      if (!ca || !cb) return null;
      const p = am ? Number(am[2]) / 100 : 0.5;
      return hex(ca.map((v, i) => v * p + cb[i] * (1 - p)) as Rgb);
    }
    return rgb(e) ? e : null;
  };

  const base = value("var(--_node-fill)");
  const out = svg
    .replace(/@import[^;]*;/g, "")
    .replace(/var\((--[\w-]+)\)/g, (all, name) => (vars[name] === undefined ? all : value(vars[name]) ?? all))
    .replace(/<g class="node"[^>]*>[\s\S]*?<\/g>/g, (node) => {
      const fill = rgb(/<(?:rect|polygon|circle|ellipse|path)[^>]*\sfill="(#[0-9a-fA-F]{3,6})"/.exec(node)?.[1] ?? "");
      if (!fill || (base && hex(fill) === base.toLowerCase())) return node;
      const light = (0.2126 * fill[0] + 0.7152 * fill[1] + 0.0722 * fill[2]) / 255 > 0.55;
      return node.replace(/(<text[^>]*\sfill=")[^"]*(")/g, `$1${light ? "#16301c" : "#f2f3f5"}$2`);
    });
  return { svg: out, bg: value("var(--bg)") ?? COLORS.bg };
}

/** 그리지 못하면 null 이다. 지원하지 않는 그래프 종류와 문법 오류가 여기에 든다. */
export async function renderPng(code: string): Promise<Buffer | null> {
  try {
    const { renderMermaidSVG } = await import("beautiful-mermaid");
    const { Resvg } = await import("@resvg/resvg-js");
    const font = FONTS.find(([file]) => existsSync(file));
    const flat = flatten(renderMermaidSVG(code, { ...COLORS, font: font?.[1] ?? "sans-serif", padding: 24 }));
    const fonts = font ? { loadSystemFonts: false, fontFiles: [font[0]], defaultFontFamily: font[1] } : { loadSystemFonts: true };
    return Buffer.from(new Resvg(flat.svg, { background: flat.bg, fitTo: { mode: "zoom", value: 2 }, font: fonts }).render().asPng());
  } catch {
    return null;
  }
}

/** `dir` 에 PNG 를 두고 경로를 돌려준다. 같은 코드는 다시 그리지 않는다. */
export async function renderFile(code: string, dir: string): Promise<string | null> {
  const path = join(dir, `${createHash("sha1").update(code).digest("hex").slice(0, 16)}.png`);
  if (existsSync(path)) return path;
  const png = await renderPng(code);
  if (!png) return null;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, png);
  return path;
}
