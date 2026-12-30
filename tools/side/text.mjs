// 글을 칸 폭에 맞춘 줄로 바꾼다. 입력칸 줄바꿈도 여기 있다.
import { cellWidth, cols, fit, pad } from "../q/tui.mjs";
export { cellWidth, cols, fit, pad };

const RESET = "\x1b[0m";
export const S = { inverse: "\x1b[7m", bold: "\x1b[1m", dim: "\x1b[2m", red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m", blue: "\x1b[34m", mag: "\x1b[35m" };
export const paint = (style, s) => (style && s ? style + s + RESET : s);
// 줄 전체에 배경을 깐다. 줄 안의 색이 끝날 때 배경도 풀리므로 다시 켠다.
export const ground = (bg, s) => (bg ? bg + s.replaceAll(RESET, RESET + bg) + RESET : s);
// 터미널 배경색(OSC 11 의 답)에서 고른 줄과 묻는 줄의 색을 만든다. 배경에 글자색 쪽으로 조금 섞어 밝은 터미널과 어두운 터미널에서 모두 옅게 뜬다.
export function look(reply) {
  const m = String(reply).match(/^11;rgba?:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)/i);
  if (!m) return null;
  const rgb = m.slice(1).map((h) => parseInt(h, 16) / (16 ** h.length - 1)), dark = rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11 < 0.5;
  return { pick: `\x1b[48;2;${rgb.map((v) => Math.round(255 * (v + ((dark ? 1 : 0) - v) * (dark ? 0.13 : 0.08)))).join(";")}m`, ask: `\x1b[38;5;${dark ? 214 : 166}m`, rest: `\x1b[38;5;${dark ? 94 : 216}m` };
}
// 바깥에서 온 글의 제어 문자를 뗀다. 남겨 두면 대화 속 글이 화면을 깨뜨린다.
export const clean = (s) => String(s ?? "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
  .replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");

// 색이 붙은 조각들을 띄어쓰기에서 접는다. 한 줄보다 긴 낱말만 글자로 끊는다.
export function wrapSpans(spans, w) {
  w = Math.max(2, w);
  const lines = [];
  let line = [], used = 0, word = [], wordW = 0;
  const flushWord = () => {
    if (used && used + wordW > w) { lines.push(line); line = []; used = 0; }
    for (const c of word) {
      if (used + c[2] > w) { lines.push(line); line = []; used = 0; }
      line.push(c); used += c[2];
    }
    word = []; wordW = 0;
  };
  for (const [text, style] of spans) for (const ch of text) {
    const c = [ch, style, cellWidth(ch.codePointAt(0))];
    if (ch !== " ") { word.push(c); wordW += c[2]; continue; }
    flushWord();
    if (used + 1 <= w) { line.push(c); used++; }
  }
  flushWord();
  lines.push(line);
  return lines.map((l) => {
    while (l.length && l.at(-1)[0] === " ") l.pop();
    let out = "", cur = "";
    for (const [ch, style] of l) {
      if (style !== cur) { if (cur) out += RESET; out += style; cur = style; }
      out += ch;
    }
    return cur ? out + RESET : out;
  });
}

// 여러 줄 입력칸. 글자 배열과 커서 자리만 갖는다.
export class Editor {
  constructor(text = "") { this.set(text); }
  get text() { return this.ch.join(""); }
  set(text) { this.ch = [...String(text).normalize("NFC")]; this.at = this.ch.length; }
  insert(text) { const add = [...clean(text).normalize("NFC")]; this.ch.splice(this.at, 0, ...add); this.at += add.length; }
  key(name, w = 80) {
    const c = this.ch, start = () => { let i = this.at; while (i > 0 && c[i - 1] !== "\n") i--; return i; };
    const end = () => { let i = this.at; while (i < c.length && c[i] !== "\n") i++; return i; };
    const wordLeft = () => { let i = this.at; while (i > 0 && /\s/.test(c[i - 1])) i--; while (i > 0 && !/\s/.test(c[i - 1])) i--; return i; };
    switch (name) {
      case "left": this.at = Math.max(0, this.at - 1); return true;
      case "right": this.at = Math.min(c.length, this.at + 1); return true;
      case "ctrl+left": this.at = wordLeft(); return true;
      case "ctrl+right": while (this.at < c.length && /\s/.test(c[this.at])) this.at++; while (this.at < c.length && !/\s/.test(c[this.at])) this.at++; return true;
      case "home": case "ctrl+a": this.at = start(); return true;
      case "end": case "ctrl+e": this.at = end(); return true;
      case "backspace": if (this.at) c.splice(--this.at, 1); return true;
      case "delete": c.splice(this.at, 1); return true;
      case "ctrl+u": { const s = start(); c.splice(s, this.at - s); this.at = s; return true; }
      case "ctrl+k": c.splice(this.at, end() - this.at); return true;
      case "ctrl+w": { const s = wordLeft(); c.splice(s, this.at - s); this.at = s; return true; }
      case "up": case "down": {
        const { spots, row, col } = this.layout(w), want = row + (name === "up" ? -1 : 1);
        const line = spots.map((p, i) => [p, i]).filter(([p]) => p[0] === want);
        if (!line.length) return false;
        this.at = (line.filter(([p]) => p[1] <= col).at(-1) ?? line[0])[1];
        return true;
      }
    }
    return false;
  }
  layout(w) {
    w = Math.max(2, w);
    const lines = [""], spots = [];
    let col = 0;
    for (const ch of this.ch) {
      if (ch === "\n") { spots.push([lines.length - 1, col]); lines.push(""); col = 0; continue; }
      const c = cellWidth(ch.codePointAt(0));
      if (col + c > w) { lines.push(""); col = 0; }
      spots.push([lines.length - 1, col]);
      lines[lines.length - 1] += ch; col += c;
    }
    if (col >= w) { lines.push(""); col = 0; }
    spots.push([lines.length - 1, col]);
    const [row, c] = spots[this.at];
    return { lines, spots, row, col: c };
  }
}
