// q watch 의 목록·대화 관제판. 터미널(TTY)에서 `q watch` 를 열면 뜬다. --once·--json·파이프 출력은 q.mjs 의 글 관제판이다.
// 목록: 창 전체 폭이다. 카드 한 장(또는 큐 밖 에이전트 오류·질문 하나)이 한 줄인 목록이다. 점 색이 누구 차례인지 말한다(listRows).
//   맨 윗줄 「● 오류 N ● 내 차례 N ● 머지 N ● 일꾼 N ● 끝 N」이 점 색 범례와 수다. 오류·머지·끝은 있을 때만이다.
//   노랑 내 차례는 주인이 생각해야 끝나는 카드, 청록 머지는 판단이 끝나 머지(또는 v·r 예약)만 남은 카드다. 예약한 카드는 회색 기다림이다.
//   끝 무리 줄은 처음에 숨는다. d 로 보이고 숨긴다. 숨겨도 범례의 끝 수는 그대로다. 이 상태는 관제판을 띄운 동안만이다.
//   카드는 큐(기기·큐)마다 「▾ <큐> · M장 · 내 차례 N · 머지 N · 하는 중 K」 머리줄 아래 번호순이다. 큐 묶음 순서는 급한 카드가 있는 큐가 위다. Space 로 접고 편다.
//   선행을 기다리는 카드는 같은 묶음의 선행 카드 바로 아래 └ 다. PR 검사가 도는 결과 카드는 회색 기다림이고 번호 뒤 「CI N분」, 큐 머리줄에 「CI N」이다.
//   그 안에서 같은 「줄기: <토픽>」 줄을 쓴 카드, 또는 선행·찾은 곳 줄로 이어진 카드가 목록에 2장 이상이면
//   「▾ <토픽> · N장 · 정할 것 n · 하는 중 k」 머리줄 아래 한 묶음이다(lineagesOf·treeRows). 카드 줄 번호 뒤는 「하는 중 N분」·「NNN 기다림」이다(rowTail).
//   러너가 24시간 안에 묻지 않고 한 일이 있으면 목록 맨 아래 줄이 「⟳ 자동으로 한 일 N」이다. d 와 상관없이 늘 맨 아래다.
//   이 줄에서 Enter 를 누르면 모달이 자동 목록(autoView)이다. j/k 로 한 일을 고르고 Enter 로 그 카드를 연다. Esc 는 자동 목록으로 돌아온다.
// 카드 판: Enter 로 목록 위에 뜨는 모달이다. Esc 로 닫는다. 처음은 첫 화면(briefLines)이다: 제목, 결과 세 줄 요약, 할 일 하나, CI·검토 한 줄, 늘 보이는 입력줄 「❯」.
//   e 로 펼치면 고른 카드의 머리(제목 전체·할 일·마감·PR·판정·진행 막대·지금), 점검 칸, 대화다. 다시 e 면 첫 화면이다.
//   줄기 머리줄을 고르면 줄기 머리·그림·정할 것·기다리는 것·줄기 대화·입력줄이다. 보내기는 받는 카드 하나에 q say 한 번이다.
// 키는 KEYS 하나에서 나온다. 입력줄 키 안내(HINTS), ? 키 목록, 키 처리가 모두 이 목록을 읽는다. 목록에 없는 키는 아무 일도 하지 않는다.
// 이 프로세스는 큐 파일을 직접 쓰지 않는다. 바꾸는 일은 q 명령(say·ok)과 chief 봇 귓속말(bot dm)로만 한다.
// 이 기기 카드 파일은 0.5초마다 살펴 바뀌면 다시 읽는다. 다른 기기는 every 초마다 읽는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// ---------- 칸 너비 ----------
// 글자 하나가 터미널에서 차지하는 칸. 한글·한자·전각은 두 칸, 결합 문자는 0칸이다.
export function cellWidth(c) {
  if ((c >= 0x300 && c <= 0x36f) || (c >= 0x1160 && c <= 0x11ff) || (c >= 0x200b && c <= 0x200f) || (c >= 0xfe00 && c <= 0xfe0f)) return 0;
  if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f)
    || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1f64f) || (c >= 0x1f900 && c <= 0x1f9ff) || (c >= 0x20000 && c <= 0x3fffd)) return 2;
  return 1;
}
const SGR = /\x1b\[[0-9;]*m/g;
const OSC8 = /\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_TOKEN = /(\x1b\[[0-9;]*m|\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\))/;
export const strip = (s) => String(s ?? "").replace(SGR, "").replace(OSC8, "");
export const cols = (s) => [...strip(s)].reduce((n, ch) => n + cellWidth(ch.codePointAt(0)), 0);
// 줄을 width 칸에 맞춘다. 넘치면 자르고 「…」를 붙인다. 색·링크 코드는 칸을 쓰지 않는다.
export function fit(line, width) {
  const parts = String(line ?? "").split(ANSI_TOKEN);
  const clean = (s) => s.replace(/\t/g, " ").replace(/[\x00-\x08\x0a-\x1a\x1c-\x1f\x7f]/g, "");
  if (!(width > 0)) return parts.map((p) => (p.startsWith("\x1b") ? p : clean(p))).join("");
  const total = parts.reduce((n, p) => (p.startsWith("\x1b") ? n : n + [...clean(p)].reduce((k, ch) => k + cellWidth(ch.codePointAt(0)), 0)), 0);
  if (total <= width) return parts.map((p) => (p.startsWith("\x1b") ? p : clean(p))).join("");
  let out = "", used = 0, colored = false, linkEnd = null;
  for (const p of parts) {
    if (p.startsWith("\x1b]8;;")) { out += p; linkEnd = /^\x1b\]8;;(?:\x07|\x1b\\)$/.test(p) ? null : (p.endsWith("\x07") ? "\x1b]8;;\x07" : "\x1b]8;;\x1b\\"); continue; }
    if (p.startsWith("\x1b")) { out += p; colored = true; continue; }
    for (const ch of clean(p)) {
      const c = cellWidth(ch.codePointAt(0));
      if (used + c > width - 1) return `${out}…${linkEnd ?? ""}${colored ? "\x1b[0m" : ""}`;
      out += ch; used += c;
    }
  }
  return `${out}…${linkEnd ?? ""}${colored ? "\x1b[0m" : ""}`;
}
// 관제판 안에서 쓰는 자르기. 칸이 0 이하면 빈 글이다(fit 은 칸이 없으면 자르지 않는다).
const clip = (s, w) => (w > 0 ? fit(s, w) : "");
// 줄을 width 칸에 맞추고 남는 칸을 빈칸으로 채운다.
export function pad(s, w) { const f = clip(s, w); return f + " ".repeat(Math.max(0, w - cols(f))); }
// 글을 width 칸마다 접는다. 색 코드는 버린다.
export function wrap(line, w) {
  line = strip(line).replace(/\t/g, " ").replace(/[\x00-\x1f\x7f]/g, "");
  if (!(w > 0)) return [line];
  const out = [];
  let cur = "", used = 0;
  for (const ch of line) {
    const c = cellWidth(ch.codePointAt(0));
    if (used + c > w) { out.push(cur); cur = ""; used = 0; }
    cur += ch; used += c;
  }
  out.push(cur);
  return out;
}
// 글을 띄어쓰기에서 접는다. 한 줄보다 긴 낱말(경로·주소)은 「/」 뒤에서 접고, 그래도 긴 조각만 글자 단위로 끊는다.
// 「·」로 줄을 시작하지 않는다. 첫 줄은 w 칸, 이어진 줄은 w2 칸이다. 색 코드는 버리고 줄 끝 빈칸은 지운다.
// 답 입력줄은 커서 자리를 지키려고 wrap 을 쓴다.
export function wrapText(text, w, w2 = w) {
  text = strip(text).replace(/\t/g, " ").replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (!(w > 0)) return [text];
  w2 = Math.max(1, w2);
  const out = [];
  const room = () => (out.length ? w2 : w);
  const push = (l) => out.push(l.trimEnd());
  let cur = "";
  for (const [, gap, word] of text.matchAll(/(\s*)(\S+)/g)) {
    const add = cur ? gap : "";
    if (cols(cur + add + word) <= room()) { cur += add + word; continue; }
    if (cur) {
      // 「·」 하나가 넘치면 앞 낱말을 데리고 내려간다. 데려간 줄이 이어진 줄 칸에 들어갈 때만이다.
      const k = word === "·" ? cur.search(/\s+\S+$/) : -1;
      const carry = k > 0 ? cur.slice(k).trimStart() + add + word : "";
      if (carry && cols(carry) <= w2) { push(cur.slice(0, k)); cur = carry; continue; }
      push(cur);
      cur = "";
    }
    if (cols(word) <= room()) { cur = word; continue; }
    // 한 줄보다 긴 낱말: 「/」 뒤에서 조각을 채우고, 한 줄보다 긴 조각은 글자로 끊는다.
    for (const piece of word.match(/[^/]*\/+|[^/]+/g)) {
      if (cols(cur + piece) <= room()) { cur += piece; continue; }
      if (cur) { push(cur); cur = ""; }
      let rest = [...piece];
      while (cols(rest.join("")) > room()) {
        let used = 0, i = 0;
        for (; i < rest.length; i++) { const c = cellWidth(rest[i].codePointAt(0)); if (used + c > room()) break; used += c; }
        i = Math.max(1, i);
        push(rest.slice(0, i).join(""));
        rest = rest.slice(i);
      }
      cur = rest.join("");
    }
  }
  push(cur);
  return out;
}

// ---------- 키 읽기 ----------
// raw 입력을 키 이름으로 나눈다. 글자 키는 그 글자가 이름이다(한글 포함). 붙여 넣은 글은 paste 하나다.
// 입력은 덩이로 나뉘어 온다. 붙여 넣기 중간이나 ESC 시퀀스 중간에서 끊기면 다음 덩이까지 들고 있는다.
// 그래야 붙여 넣은 글의 줄바꿈이 Enter 로 읽혀 쓰던 답이 잘린 채 보내지지 않는다.
const CSI = { A: "up", B: "down", C: "right", D: "left", Z: "shift+tab", H: "home", F: "end" };
const TILDE = { 1: "home", 3: "delete", 4: "end", 5: "pageup", 6: "pagedown", 7: "home", 8: "end", "27;2;13": "shift+enter" };
const PASTE_START = "\x1b[200~", PASTE_END = "\x1b[201~";
// s 의 끝이 mark 의 앞부분과 겹치는 길이.
const overlap = (s, mark) => { for (let k = Math.min(s.length, mark.length - 1); k > 0; k--) if (s.endsWith(mark.slice(0, k))) return k; return 0; };
export class KeyReader {
  constructor() { this.buf = ""; this.paste = null; }
  get pending() { return Boolean(this.buf) && this.paste == null && !/^\x1b\]\d/.test(this.buf); }
  feed(data) {
    const s = this.buf + data, out = [];
    this.buf = "";
    let i = 0;
    while (i < s.length) {
      if (this.paste != null) {
        const end = s.indexOf(PASTE_END, i);
        if (end < 0) { const keep = overlap(s.slice(i), PASTE_END); this.paste += s.slice(i, s.length - keep); this.buf = s.slice(s.length - keep); break; }
        out.push({ name: "paste", text: this.paste + s.slice(i, end) });
        this.paste = null;
        i = end + PASTE_END.length;
        continue;
      }
      if (s.startsWith(PASTE_START, i)) { this.paste = ""; i += PASTE_START.length; continue; }
      if (s[i] === "\x1b") {
        const rest = s.slice(i);
        if (rest.startsWith("\x1b\r") || rest.startsWith("\x1b\n")) { out.push({ name: "alt+enter" }); i += 2; continue; }
        const mm = rest.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
        if (mm) { out.push({ name: "mouse", btn: +mm[1], col: +mm[2], row: +mm[3], press: mm[4] === "M" }); i += mm[0].length; continue; }
        const m = rest.match(/^\x1b\[([0-9;?]*)([@-~])/) ?? rest.match(/^\x1bO()([A-Z])/);
        if (m) {
          const [p, fin] = [m[1], m[2]];
          let name = `csi:${p}${fin}`;
          if (fin === "~" && TILDE[p]) name = TILDE[p];
          else if (fin === "u" && p === "13;2") name = "shift+enter";
          else if (p === "1;5" && fin === "C") name = "ctrl+right";
          else if (p === "1;5" && fin === "D") name = "ctrl+left";
          else if (CSI[fin]) name = CSI[fin];
          out.push({ name });
          i += m[0].length;
          continue;
        }
        // 터미널이 색을 물은 데 답한 것이다. 글자로 흘리면 명령으로 읽힌다. 덜 왔으면 이어서 받는다.
        const osc = rest.match(/^\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)/);
        if (osc) { out.push({ name: "osc", reply: osc[1] }); i += osc[0].length; continue; }
        if (/^\x1b(\[[0-9;?<]*|O|\](\d[^\x07\x1b]{0,64}\x1b?)?)?$/.test(rest)) { this.buf = rest; break; }
        out.push({ name: "esc" });
        i++;
        continue;
      }
      const ch = String.fromCodePoint(s.codePointAt(i));
      i += ch.length;
      const code = ch.codePointAt(0);
      if (ch === "\r") out.push({ name: "enter" });
      else if (ch === "\n") out.push({ name: "ctrl+j" });
      else if (ch === "\t") out.push({ name: "tab" });
      else if (ch === "\x7f" || ch === "\b") out.push({ name: "backspace" });
      else if (code < 0x20) out.push({ name: `ctrl+${String.fromCharCode(code + 96)}` });
      else out.push({ name: ch, text: ch });
    }
    return out;
  }
  // 다음 덩이가 오지 않으면 들고 있던 ESC 를 Esc 키로 낸다.
  flush() {
    if (!this.pending) return [];
    this.buf = "";
    return [{ name: "esc" }];
  }
}
export function parseKeys(data) { const r = new KeyReader(); return [...r.feed(data), ...r.flush()]; }

// 두벌식 자판에서 한글 글자를 친 영어 자리. 한글 상태로 누른 단축키를 영어 키로 돌린다. 한글이 아니면 null 이다.
const JAMO = { ㄱ: "r", ㄲ: "R", ㄳ: "rt", ㄴ: "s", ㄵ: "sw", ㄶ: "sg", ㄷ: "e", ㄸ: "E", ㄹ: "f", ㄺ: "fr", ㄻ: "fa", ㄼ: "fq", ㄽ: "ft", ㄾ: "fx", ㄿ: "fv", ㅀ: "fg",
  ㅁ: "a", ㅂ: "q", ㅃ: "Q", ㅄ: "qt", ㅅ: "t", ㅆ: "T", ㅇ: "d", ㅈ: "w", ㅉ: "W", ㅊ: "c", ㅋ: "z", ㅌ: "x", ㅍ: "v", ㅎ: "g",
  ㅏ: "k", ㅐ: "o", ㅑ: "i", ㅒ: "O", ㅓ: "j", ㅔ: "p", ㅕ: "u", ㅖ: "P", ㅗ: "h", ㅘ: "hk", ㅙ: "ho", ㅚ: "hl", ㅛ: "y", ㅜ: "n", ㅝ: "nj", ㅞ: "np", ㅟ: "nl", ㅠ: "b", ㅡ: "m", ㅢ: "ml", ㅣ: "l" };
const LEAD = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ", VOWEL = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ", TAIL = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ";
export function qwertyOf(text) {
  let out = "";
  for (const ch of String(text ?? "")) {
    const c = ch.codePointAt(0) - 0xac00;
    if (JAMO[ch]) out += JAMO[ch];
    else if (c >= 0 && c < 11172) out += JAMO[LEAD[Math.floor(c / 588)]] + JAMO[VOWEL[Math.floor((c % 588) / 28)]] + (c % 28 ? JAMO[TAIL[c % 28]] : "");
    else return null;
  }
  return out || null;
}

// ---------- 키 목록 ----------
// 모드마다 키. mode "*" 는 어디서나다. codes 는 받는 키 이름(배열이나 함수)이고 when 은 지금 되는지다.
// 입력줄 키 안내는 지금 모드에서 when 이 참인 것만(HINTS), ? 목록은 모두를 보인다. 둘 다 이 목록에서만 만든다.
export const MODES = { view: "보기", write: "쓰기", pr: "PR", reserve: "예약", dest: "행선지", destname: "새 행선지", palette: "명령판", command: "명령줄", confirm: "확인", dropstem: "줄기 빼기", help: "키 목록", chief: "chief 창", "*": "어디서나" };
const card = (t) => Boolean(t.curCard());
export const KEYS = [
  { mode: "view", key: "j/k", label: "고르기 (모달에서는 정할 것·자동 한 일)", codes: ["j", "k", "down", "up"], run: (t, k) => t.move(k === "j" || k === "down" ? 1 : -1) },
  { mode: "view", key: "J/K", label: "대화 넘기기", codes: ["J", "K", "pageup", "pagedown"], when: (t) => Boolean(t.cur()) && !t.autoOn(), run: (t, k) => t.scrollChat(k === "K" ? 3 : k === "J" ? -3 : k === "pageup" ? 10 : -10) },
  { mode: "view", key: "Enter", label: "모달로 열기 (자동 목록이면 그 카드 열기)", codes: ["enter"], when: (t) => Boolean(t.cur()) && (!t.s.zoom || t.autoOn()), run: (t) => t.openCur() },
  { mode: "view", key: "e", label: "본문·대화 펼치기·접기", codes: ["e"], when: (t) => t.s.zoom && card(t), run: (t) => t.toggleFold() },
  { mode: "view", key: "i", label: "그림 열기", codes: ["i"], when: (t) => t.cardImages().length > 0, run: (t) => t.openImages() },
  { mode: "view", key: "a", label: "답 (줄기면 받는 카드에)", codes: ["a"], when: (t) => card(t) || Boolean(t.curLine()), run: (t) => (t.curLine() ? t.answerLine() : t.answer(t.curCard())) },
  { mode: "view", key: "Space", label: "큐·줄기 접기·펴기", codes: [" "], when: (t) => Boolean(t.foldKey()), run: (t) => t.toggleLine() },
  { mode: "view", key: "m", label: "PR·머지", codes: ["m"], when: (t) => t.canMerge(), run: (t) => t.openPr(t.curCard()) },
  // 머지 예약: v 로 PR 카드를 여러 장 고르고 r 로 한 번에 예약한다. 고른 카드가 없으면 지금 카드다. 러너가 CI 초록 뒤 차례대로 머지한다.
  { mode: "view", key: "v", label: "머지 예약할 카드 고르기·풀기", codes: ["v"], when: (t) => t.canReserve(), run: (t) => t.toggleMark(t.curCard()) },
  { mode: "view", key: "r", label: "고른 카드 머지 예약 (없으면 지금 카드)", codes: ["r"], when: (t) => t.s.marks.size > 0 || t.canReserve(), run: (t) => t.askReserve() },
  { mode: "view", key: "x", label: "줄기 내보내기 (줄기 머리줄에서 PR 열기)", codes: ["x"], when: (t) => Boolean(t.exportStemLine()), run: (t) => t.exportStem() },
  // X: 내보내지 않을 줄기를 뺀다. y/N 뒤 q land --drop 을 부른다(agent-env/520).
  { mode: "view", key: "X", label: "줄기 빼기 (줄기 머리줄에서 y/N 뒤 q land --drop)", codes: ["X"], when: (t) => Boolean(t.exportStemLine()), run: (t) => t.askDropStem() },
  { mode: "view", key: "o", label: "끝으로", codes: ["o"], when: (t) => t.curItem()?.state === "inbox", run: (t) => t.askOk(t.curCard()) },
  { mode: "view", key: "O", label: "확인한 카드 바로 끝으로", codes: ["O"], when: (t) => t.curItem()?.state === "inbox", run: (t) => t.quickOk(t.curCard()) },
  { mode: "view", key: "c", label: "chief", codes: ["c"], when: card, run: (t) => t.toChief(t.curCard()) },
  { mode: "view", key: "b", label: "chief 창 (대화 보기·말하기)", codes: ["b"], run: (t) => t.openChief() },
  { mode: "view", key: "z", label: "모달 열기·닫기", codes: ["z"], run: (t) => t.toggleZoom() },
  { mode: "view", key: "gg/G", label: "처음·끝", codes: ["g", "G"], run: (t, k) => t.edge(k) },
  { mode: "view", key: "d", label: "끝 카드 보이기·숨기기", codes: ["d"], run: (t) => t.toggleDone() },
  // 질문 카드: 선택지를 입력줄에 채우고 쓰기 모드로 간다. 보내기는 Enter 다. 잘못 눌러 답이 나가지 않게 바로 보내지 않는다.
  { mode: "view", key: "A/B", label: "질문 선택지를 입력줄에 채우기", codes: (t, k) => /^[A-Z]$/.test(k) && t.canQuick(k), when: (t) => Boolean(t.quickQuestion()), run: (t, k) => t.quickPick(k) },
  { mode: "view", key: "Ctrl+R", label: "다시 보내기", codes: ["ctrl+r"], when: (t) => Boolean(t.failedSend()), run: (t) => t.resend() },
  { mode: "view", key: "Esc", label: "돌아가기", codes: ["esc"], when: (t) => t.s.zoom || Boolean(t.s.open) || Boolean(t.s.stickyWarn), run: (t) => t.back() },
  { mode: "view", key: "Ctrl+K", label: "명령", codes: ["ctrl+k"], run: (t) => t.openPalette() },
  { mode: "view", key: ":", label: "명령줄", codes: [":"], run: (t) => t.openCommand() },
  { mode: "view", key: "?", label: "키", codes: ["?"], run: (t) => t.openHelp() },
  { mode: "write", key: "A/B", label: "고르기", codes: (t, k) => /^[A-Z]$/.test(k) && t.canPick(k), when: (t) => Boolean(t.nextQuestion()), run: (t, k) => t.pick(k) },
  { mode: "write", key: "Tab", label: "질문 이동", codes: ["tab", "shift+tab"], when: (t) => t.multiQuestion(), run: (t, k) => t.stepQuestion(k === "shift+tab" ? -1 : 1) },
  { mode: "write", key: "Enter", label: "보내기", codes: ["enter"], run: (t) => t.submit() },
  { mode: "write", key: "Ctrl+J", label: "줄 바꿈", codes: ["ctrl+j", "shift+enter", "alt+enter"], run: (t) => t.type("\n") },
  { mode: "write", key: "Ctrl+U", label: "지우기", codes: ["ctrl+u"], run: (t) => t.clearInput() },
  { mode: "write", key: "Esc", label: "그만", codes: ["esc"], run: (t) => t.cancel() },
  { mode: "pr", key: "y", label: "실행", codes: ["y"], when: (t) => t.prCanRun(), run: (t) => t.prConfirm() },
  { mode: "pr", key: "t", label: "머지 방식 전환", codes: ["t"], when: (t) => t.s.pr?.state?.action === "merge" && !t.s.pr?.running, run: (t) => t.prToggleMethod() },
  { mode: "pr", key: "c", label: "chief", codes: ["c"], when: (t) => !t.s.pr?.running, run: (t) => t.prToChief() },
  { mode: "pr", key: "N/Esc", label: "그만", codes: (t, k) => !["y", "t", "c", "ctrl+c"].includes(k), run: (t) => t.prCancel() },
  // 줄기 내보내기 행선지 고르기(x 뒤). 질문이 맨 앞이고, 기본 브랜치는 「기본 · 배포」다. 맨 끝 「새 가지 이름…」은 입력줄에 이름을 쓴다.
  { mode: "dest", key: "j/k", label: "고르기", codes: ["j", "k", "down", "up"], run: (t, k) => t.destMove(k === "j" || k === "down" ? 1 : -1) },
  { mode: "dest", key: "Enter", label: "이 행선지로 내보내기", codes: ["enter"], run: (t) => t.destPick() },
  { mode: "dest", key: "Esc", label: "그만", codes: ["esc", "q"], run: (t) => t.destCancel() },
  { mode: "destname", key: "Enter", label: "새 가지를 만들고 내보내기", codes: ["enter"], run: (t) => t.destNameSubmit() },
  { mode: "destname", key: "Ctrl+U", label: "지우기", codes: ["ctrl+u"], run: (t) => t.clearInput() },
  { mode: "destname", key: "Esc", label: "그만", codes: ["esc"], run: (t) => t.destCancel() },
  { mode: "reserve", key: "y", label: "머지 예약", codes: ["y"], run: (t) => t.reserveYes() },
  { mode: "reserve", key: "N/Esc", label: "그만 (다른 키도)", codes: (t, k) => k !== "y" && k !== "ctrl+c", run: (t) => t.reserveNo() },
  { mode: "palette", key: "↑/↓", label: "고르기", codes: ["up", "down", "ctrl+p", "ctrl+n"], run: (t, k) => t.palMove(k === "up" || k === "ctrl+p" ? -1 : 1) },
  { mode: "palette", key: "Enter", label: "실행", codes: ["enter"], run: (t) => t.palRun() },
  { mode: "palette", key: "Esc", label: "닫기", codes: ["esc", "ctrl+k"], run: (t) => t.cancel() },
  { mode: "command", key: "Enter", label: "실행", codes: ["enter"], run: (t) => t.runCommand() },
  { mode: "command", key: "Esc", label: "그만", codes: ["esc"], run: (t) => t.cancel() },
  { mode: "confirm", key: "y/o", label: "끝으로 보내기", codes: ["y", "o"], run: (t) => t.confirmYes() },
  { mode: "confirm", key: "N/Esc", label: "그만 (다른 키도)", codes: (t, k) => k !== "y" && k !== "o" && k !== "ctrl+c", run: (t) => t.confirmNo() },
  { mode: "dropstem", key: "y", label: "줄기 빼기", codes: ["y"], run: (t) => t.dropStemYes() },
  { mode: "dropstem", key: "N/Esc", label: "그만 (다른 키도)", codes: (t, k) => k !== "y" && k !== "ctrl+c", run: (t) => t.dropStemNo() },
  { mode: "chief", key: "Enter", label: "chief 에게 보내기", codes: ["enter"], run: (t) => t.chiefSend() },
  { mode: "chief", key: "Ctrl+U", label: "지우기", codes: ["ctrl+u"], run: (t) => t.clearInput() },
  { mode: "chief", key: "Esc", label: "닫기", codes: ["esc"], run: (t) => t.closeChief() },
  { mode: "help", key: "j/k", label: "넘기기", codes: ["j", "k", "down", "up"], run: (t, k) => t.helpScroll(k === "j" || k === "down" ? 1 : -1) },
  { mode: "help", key: "?/Esc", label: "닫기", codes: ["?", "esc", "q"], run: (t) => t.cancel() },
  { mode: "*", key: "Ctrl+C", label: "끝", codes: ["ctrl+c"], run: (t) => t.quit() },
];
// 입력줄 키 안내. 보기 모드에서 KEYS 의 when 이 참인 키만 이 차례로 짧게 쓴다. 칸이 모자라면 뒤에서 빼되 「? 키」는 남긴다.
// key 는 KEYS 보기 모드의 key 다(시험이 본다). unless 가 참이면 그 키가 되어도 쓰지 않는다.
const asking = (t) => Boolean(t.quickQuestion());
export const HINTS = [
  { key: "j/k", text: "j/k 고르기", unless: (t) => !(t.s.zoom && !t.s.open && (t.curLine() || t.autoOn())) },
  // 자동 목록을 연 뒤에는 고른 한 일에 카드가 있으면 「Enter 번호 열기」, 없으면(q 체크아웃 pull) 쓰지 않는다.
  { key: "Enter", text: (t) => (!t.autoOn() || !t.s.zoom ? "Enter 열기" : t.autoPicked()?.queue ? `Enter ${t.autoPicked().id} 열기` : null) },
  { key: "A/B", text: "A·B 로 바로 고른다" },
  { key: "a", text: (t) => { const L = t.curLine(), c = L && t.lineTo(L).card; return L ? (c ? `a ${c.id} 에 말하기` : "a 말하기") : asking(t) ? "a 로 답을 쓴다" : "a 답"; } },
  { key: "m", text: "m 머지", unless: asking },
  { key: "x", text: "x 내보내기", unless: asking },
  { key: "o", text: "o 끝으로", unless: asking },
  { key: "v", text: (t) => (t.s.marks.has(keyOf(t.curCard())) ? "v 고름 풀기" : "v 예약 고르기"), unless: asking },
  { key: "r", text: (t) => (t.s.marks.size ? `r ${t.s.marks.size}장 예약` : "r 머지 예약"), unless: asking },
  { key: "c", text: "c chief" },
  { key: "e", text: (t) => (t.folded() ? "e 펼치기" : "e 접기") },
  { key: "i", text: (t) => `i 그림 ${t.cardImages().length}`, unless: (t) => !t.ctx.openFile },
  { key: "Space", text: (t) => (t.s.fold.has(t.foldKey()) ? "Space 펴기" : "Space 접기") },
  { key: "Esc", text: (t) => (t.s.open?.fromAuto ? "Esc 자동 목록" : "Esc 돌아가기"), unless: (t) => !t.s.zoom && !t.s.open },
  { key: "Ctrl+R", text: "Ctrl+R 다시 보내기" },
  { key: "d", text: (t) => (t.s.showDone ? "d 끝 숨기기" : "d 끝 보이기"), unless: (t) => !t.list().counts[5] },
  { key: "?", text: "? 키" },
];
// : 명령. 키와 같은 일을 한다. ? 목록에 함께 보인다.
export const COMMANDS = [
  { cmd: ":ok <번호>", label: "끝으로 보내기 · o 와 같다" },
  { cmd: ":pr <번호>", label: "PR 보기·머지 · m 과 같다" },
  { cmd: ":say <번호> [말]", label: "답하기 · 말이 있으면 바로 보낸다 · a 와 같다" },
  { cmd: ":chief <번호>", label: "chief 봇에 맡기기 · c 와 같다" },
  { cmd: ":open <번호>", label: "펼치기 · Enter 와 같다" },
  { cmd: ":img <번호>", label: "카드 그림 열기 · i 와 같다" },
];
const PHOTO_IN_TEXT = /(?:^|[\s"'`(\[])((?:~|\/)[^\s"'`()<>,\[\]]+\.(?:png|jpe?g|gif|webp))/gi;
const imagePathsIn = (text) => [...new Set([...String(text ?? "").matchAll(PHOTO_IN_TEXT)].map((m) => m[1]))];
const INPUT = new Set(["write", "palette", "command", "chief", "destname"]);
const matches = (t, e, k) => (typeof e.codes === "function" ? e.codes(t, k) : e.codes.includes(k));

// ---------- 관제판 ----------
const now = () => Date.now();
const firstLine = (s) => String(s ?? "").trim().split("\n")[0].replace(/^q: /, "").trim();
// q ok 가 결과의 「결정:」 줄을 ~/context/decisions/ 에 남기지 못했을 때 내는 「경고:」 줄. 카드는 끝으로 갔다. 없으면 null.
const decisionWarning = (out) => String(out ?? "").split("\n").map((l) => l.trim()).find((l) => /^경고\s*:/.test(l)) ?? null;
const refOf = (c) => `${c.queue}/${c.id}`;
// 받침이 있으면 앞 토씨, 없으면 뒤 토씨. 「머지는」, 「판정 기록은」.
const josa = (w, yes, no) => { const c = String(w).trim().at(-1)?.charCodeAt(0) ?? 0; return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? yes : no; };
const keyOf = (c) => `${c.machine}|${c.queue}|${c.id}`;
// 보낸 답을 읽었다고 보는 실행. q.mjs runsOf 의 why 다.
const READ_RUNS = new Set(["talk", "continue"]);
// 보낸 답이 아직 쌓인 말(say.json)에 있나. q say 는 말을 다듬어 쌓는다.
const queuedHas = (chat, e) => (chat.queued ?? []).some((x) => String(x.text ?? "").trim() === e.text.trim());
const LIGHT = { tl: "┌", tr: "┐", bl: "└", br: "┘", h: "─", v: "│" };
const HEAVY = { tl: "┏", tr: "┓", bl: "┗", br: "┛", h: "━", v: "┃" };
const STATE_LABEL = { todo: "할 일", inbox: "나에게", done: "끝" };
const DIM = 90;
// 대화 머리줄 「이름 · 시각」의 이름과 색. 질문은 노랑, 결과는 초록이다. 주인이 할 일이 생기는 말이라 색으로 가른다. 나머지는 흐리다.
const WHO = { answer: ["나", DIM], bot: ["봇", 35], result: ["결과", 32], question: ["질문", 33], say: ["일꾼", DIM] };
// 답과 쌓인 말의 이름은 보낸 이(q.mjs 의 from)다. 모르거나 옛 답이면 「나」다.
const FROM_NAME = { owner: "주인", chief: "chief", runner: "러너" };
const whoOf = (x) => (x.kind === "answer" || x.kind == null ? FROM_NAME[x.from] ?? WHO.answer[0] : (WHO[x.kind] ?? [x.kind])[0]);
// 대화에서 숨기는 항목. 실행 줄(일꾼 시작·도구 N번)이다. 「지금」은 머리에 있고, 끝난 때는 머리의 「끝 · 시각」이다.
const HIDDEN = new Set(["run", "tools", "done"]);
// 블록의 「라벨: 값」 줄. 라벨은 10칸까지이고 쌍점 뒤는 빈칸이거나 줄 끝이다(「09:46」·「https://」는 라벨이 아니다).
const LABEL = /^([^:：/\s][^:：/]*):(?:\s+(.*))?$/;
const labelOf = (s) => { if (/^(- |#)/.test(s)) return null; const m = s.match(LABEL); return m && cols(m[1]) <= 10 ? { lab: m[1].trimEnd(), val: (m[2] ?? "").trim() } : null; };
const CHECK = /^- \[[ xX]\] /, CHECKED = /^- \[[xX]\] /;
// blockLines 는 본문을 두 칸 들여 쓴다. 대화 칸은 머리줄 「이름 · 시각」 아래 본문을 들이지 않으므로 그 두 칸을 뗀다.
const unindent = (l) => l.replace(/^ {2}/, "");
const prOf = (url) => `PR #${(String(url).match(/\/pull\/(\d+)/) ?? [])[1] ?? "?"}`;

// ---------- 점검 카드 ----------
// chief 의 글자 카드(skills/queue/scripts/card.py)를 그대로 옮겼다. 같은 JSON 이면 같은 줄이 나온다(시험이 둘을 견준다).
// 모든 줄은 54칸(안 52칸)이고 한글은 2칸이다. 관제판은 결과 카드를 펼치면 카드 판 머리 아래에 「점검」·「판정」 칸으로 그린다(Board.checkLines).
// 판이 54칸보다 좁으면 카드 폭이 판 폭을 따른다. 40칸 창의 판 폭인 39칸까지다. 좁은 카드는 넘치는 글을 자르지 않고 다음 줄로 접는다.
export const CARD_W = 54, CARD_MIN = 39;
const CARD_INNER = CARD_W - 2, CARD_BAR = 7;
const cardClip = (s, n) => {
  s = String(s ?? "");
  if (cols(s) <= n) return s;
  let out = "";
  for (const ch of s) { if (cols(out + ch) > n - 1) break; out += ch; }
  return out + "…";
};
const cardPad = (s, n) => { s = cardClip(s, n); return s + " ".repeat(Math.max(0, n - cols(s))); };
const tagbar = (tag, l, r, line, n) => { const label = tag ? `${line} ${cardClip(tag, n - 4)} ` : ""; return l + label + line.repeat(Math.max(0, n - cols(label))) + r; };
const cardRow = (s = "", inner = CARD_INNER) => "┃ " + cardPad(s, inner - 1) + "┃";
// 글 한 줄의 카드 줄들. 54칸 카드는 card.py 처럼 한 줄로 자르고, 좁은 카드는 접는다. lead 는 이어진 줄 앞에 채울 칸 수다.
const cardRows = (s, inner, lead = 0) => (inner >= CARD_INNER ? [cardRow(s, inner)]
  : wrapText(s, inner - 1, inner - 1 - lead).map((l, i) => cardRow((i ? " ".repeat(lead) : "") + l, inner)));
function optionBox(o, inner) {
  const head = (o.key ?? "") + (o.rec ? "  ★ 추천" : "");
  return [tagbar(head, "┌", "┐", "─", inner), ...(o.lines ?? []).map((x) => "│" + cardPad(" " + x, inner) + "│"), "└" + "─".repeat(inner) + "┘"];
}
function cardOptions(opts, W = CARD_INNER) {
  if (opts.length === 2) {
    const inner = Math.floor((W - 1 - 2) / 2) - 2;
    let [a, b] = opts.map((o) => optionBox(o, inner));
    const h = Math.max(a.length, b.length);
    const blank = (box) => [...box.slice(0, -1), ...Array(h - box.length).fill("│" + " ".repeat(inner) + "│"), ...box.slice(-1)];
    a = blank(a); b = blank(b);
    return a.map((x, i) => cardRow(x + "  " + b[i], W));
  }
  return opts.flatMap((o) => optionBox(o, W - 3).map((x) => cardRow(x, W)));
}
const cardBar = (c) => {
  const full = "done" in c && c.total ? Math.round(CARD_BAR * c.done / c.total) : c.ok ? CARD_BAR : 0;
  return "▓".repeat(full) + "░".repeat(CARD_BAR - full);
};
// 막대 줄: 라벨 8칸 · 막대 · 값 7칸 · 덧말. 좁은 카드에서 접힌 덧말은 덧말 열에서 잇는다.
const checkRows = (c, inner) => {
  const head = cardPad(c.label, 8) + cardBar(c) + " " + cardPad(c.value || ("done" in c ? `${c.done}/${c.total}` : ""), 7);
  return cardRows(head + (c.note ?? ""), inner, cols(head));
};
// w 는 카드 폭이다. 주지 않으면 54칸이다.
export function chiefCard(c, w = CARD_W) {
  const inner = w - 2;
  const out = [tagbar(c.tag ?? "", "┏", "┓", "━", inner), ...cardRows(c.title ?? "", inner)];
  if (c.meta?.length) out.push(...cardRows("· " + c.meta.join(" · ") + " ·", inner));
  for (const b of c.blocks ?? []) {
    out.push(tagbar(b.name ?? "", "┣", "┫", "━", inner));
    out.push(...(b.lines ?? []).flatMap((x) => cardRows(x, inner)));
    if (b.options?.length) out.push(cardRow("", inner), ...cardOptions(b.options, inner));
    out.push(...(b.checks ?? []).flatMap((x) => checkRows(x, inner)));
  }
  if (c.actions?.length) out.push(cardRow("", inner), ...cardRows(c.actions.map((a) => (a.primary ? `▐ ${a.label} ▸ ▌` : `[ ${a.label} ]`)).join("   "), inner));
  out.push("┗" + "━".repeat(inner) + "┛");
  return out;
}
// 결과 카드의 점검 카드 JSON(card.py 꼴). 막대 넷: CI 통과/전체 · 바뀐 파일 수(범위 판정) · 증거 n/n · 주의 N. 판정 칸은 q check 판정과 다음 일이다.
// it 는 q ls 항목, x 는 placeCards 항목(act·none), t 는 지금 시각이다.
export function checkCardOf(it, x, t) {
  const ci = it.ci ?? null, ck = it.check ?? null, verdict = ck?.verdict ?? null;
  const ciRow = !ci ? { label: "CI", value: "-", ok: false, note: it.pr ? "아직 못 읽음 · 러너가 읽는다" : "PR 없음" }
    : !ci.total ? { label: "CI", value: "없음", ok: false, note: "시험 출력으로 대신" }
    : { label: "CI", done: Math.max(0, ci.done - (ci.failed?.length ?? 0)), total: ci.total,
      note: ci.state === "pending" && ciStale(ci, t) ? `오래 걸림 · ${ciStale(ci, t)}` : ci.state === "pending" ? `도는 중 ${ciTail(ci, t).replace(/^CI /, "")} · ${ci.pending[0] ?? "?"}${ci.pending.length > 1 ? ` 외 ${ci.pending.length - 1}` : ""}` : ci.state === "failure" ? `실패 ${ci.failed.join(", ")}` : "통과" };
  const files = { label: "파일", value: ci?.files != null ? String(ci.files) : "-", ok: verdict === "확인함",
    note: verdict === "확인함" ? "범위 안 · chief 확인" : verdict === "어긋남" ? "chief 판정 어긋남" : "범위 판정 전" };
  const ev = it.evidence_n ?? { ok: 0, total: 0 };
  const evid = { label: "증거", done: ev.ok, total: ev.total, ok: false, note: !ev.total ? "완료 조건 목록 없음" : ev.ok === ev.total ? "조건마다 있음" : `빈 조건 ${ev.total - ev.ok}` };
  const n = it.caution_n ?? (it.caution ? 1 : 0);
  const warn = { label: "주의", value: String(n), ok: n === 0, note: n ? `${it.caution ?? "주의"} · --ack 전 머지 못 함` : "없음" };
  const next = x?.act ?? (x?.none ? `할 일 없음 · ${x.ci ? "CI 끝나면 내 차례" : x.none}` : "Enter로 펼쳐 보기");
  const lines = [`»${verdict ?? "판정 없음"}«  ${next}`];
  if (ck?.memo) lines.push(ck.memo);
  const title = it.pr ? `${prOf(it.pr)}${ci?.head ? ` · head ${ci.head.slice(0, 7)}` : ""}` : "PR 없음";
  return { tag: `점검 · ${it.queue}/${it.id}`, title, blocks: [{ name: "점검", checks: [ciRow, files, evid, warn] }, { name: "판정", lines }] };
}

// ---------- 카드 나누기 ----------
// 카드 하나가 어느 칸(무리)에 가고 주인이 무엇을 하는지 정한다. 같은 카드는 한 칸에만 둔다. listRows 가 칸을 목록 점 색으로 바꾼다.
//   1 지금 볼 것(노랑, 큐 밖 에이전트 오류는 빨강): 주인이 할 일이 있는 카드다. 순서는 q brief 의 자리 순서(cards)다. act 는 「<키>로 <동사>」다.
//   2 일꾼(초록): 할 일 카드의 일꾼이 하는 중이거나, 주인의 답을 일꾼이 읽는 중(일꾼 차례)인 카드다.
//   3 멈춘 일꾼(오류면 빨강, exit 0 이면 회색): 할 일 카드의 일꾼이 결과·질문 없이 끝났다. 러너가 다시 띄우고 두 번 멈추면 질문으로 보낸다(q.mjs reap).
//   4 곧 할 것(회색): 위 칸에 없는 할 일 카드다(선행 기다림·빈 일꾼 자리 기다림).
// 「나에게」 카드에서 답하던 일꾼이 결과 없이 멈추면 러너가 한 번 잇는다(q.mjs resumeTalk). 대화로만 답하고 exit 0 이면 그 카드 머리 아래 흐린 줄이고,
// 아니면 1칸의 「a로 다시 시키기」다. 관제판은 판정 기록을 하지 않는다. 러너가 chief 봇에 맡기고, 확인함이면 주인이 m 으로 머지한다.
// m 은 q.mjs watchModel(…, { all: true }), items 는 「기기|큐|번호」 → ls 항목, full 은 나에게가 꽉 찬 「기기|큐」다.
const SOON = 48 * 3600e3;
// 카드에 일꾼이 떠 있는가. q.mjs workerUp 과 같다. 옛 q 기기는 live 를 모른다.
const upOf = (it) => ("live" in it ? Boolean(it.live) : Boolean(it.running || it.talking));
const codeOf = (ex) => (ex.code != null ? `exit ${ex.code}` : ex.signal != null ? `signal ${ex.signal}` : "종료 코드 모름");
// CI 기다림: 「나에게」 결과 카드 PR 의 검사가 하나라도 도는 중·대기다(q.mjs ciPoll 이 남긴 it.ci). 내 차례가 아니라 회색 기다림이다(dotagents/220).
// 오래된 도는 중 기록은 기다림이 아니다(ciStale). 그 카드는 내 차례로 돌아오고 「CI 오래 걸림」이 붙는다.
//   기록 묵음: 러너가 CI_STALE_MS(10분) 넘게 다시 읽지 못했다. gh 실패·러너 멈춤·Q_CI 끔이다.
//   오래 돎: 검사가 CI_LONG_MS(60분) 넘게 도는 중·대기다. 영영 QUEUED 인 검사다.
export const CI_STALE_MS = 10 * 60e3, CI_LONG_MS = 60 * 60e3;
export function ciStale(ci, t = Date.now()) {
  if (ci?.state !== "pending") return null;
  if (ci.stale) return ci.stale;
  if (!ci.at || t - ci.at > CI_STALE_MS) return `기록 ${ci.at ? Math.floor((t - ci.at) / 60000) : "?"}분 묵음`;
  if (ci.since && t - ci.since > CI_LONG_MS) return `${Math.floor((t - ci.since) / 60000)}분째 도는 중`;
  return null;
}
export const ciWaiting = (it, t = Date.now()) => Boolean(it) && it.state === "inbox" && it.ci?.state === "pending" && !ciStale(it.ci, t);
// 「CI 3분」: 도는 검사가 시작한 지 몇 분인가. 시각을 모르면 「CI」다.
export const ciTail = (ci, t) => (ci?.since ? `CI ${Math.max(0, Math.floor((t - ci.since) / 60000))}분` : "CI");
// 판정 중: 「나에게」 결과 카드의 최신 결과를 검토·러너·chief 봇이 아직 판정하는 중이다(q.mjs judgeRec 이 남긴 it.judge). 주인이 c 를 누르지 않는다.
//   검토가 도는 중이면 기다린다. 검토가 판정 없이 끝났거나, 검토가 안 뜬 채·러너가 정하지 않은 채·chief 가 판정하지 않은 채 JUDGE_MS(10분)가 지나면 late 다.
//   late 카드는 내 차례로 돌아오고 할 일은 「c로 chief 열기」다. 자동 판정이 꺼진 기기는 judge 를 내지 않는다(옛 동작).
export const JUDGE_MS = 10 * 60e3;
const JUDGE_LATE = { review: "검토 안 뜸", cruise: "러너 판정 없음", chief: "chief 판정 없음" };
// 「▶ 판정 중 · <누구>」와 목록 줄 꼬리 「검토 중 3분」·「러너 판정 중 1분」·「chief 판정 중 2분」.
export const JUDGE_WHO = { review: "검토 중", cruise: "러너", chief: "chief" };
export function judgeNow(it, t = Date.now()) {
  const j = it?.state === "inbox" && it.kind !== "question" ? it.judge ?? null : null;
  if (!j) return null;
  const mins = j.since != null ? Math.max(0, Math.floor((t - j.since) / 60000)) : null;
  const late = j.dead ? "검토 판정 없음" : !j.live && j.since != null && t - j.since >= JUDGE_MS ? `${JUDGE_LATE[j.stage] ?? "판정 없음"} ${JUDGE_MS / 60000}분` : null;
  const tail = `${j.stage === "review" ? "검토 중" : `${JUDGE_WHO[j.stage] ?? j.stage} 판정 중`}${mins != null ? ` ${mins}분` : ""}`;
  return { ...j, mins, late, tail };
}
// 판정 한 마디: 「chief 확인함 · <메모 앞부분>」·「러너 확인함 · 주의 없음 · 증거…」. 누가 했는지 모르는 옛 기록은 「판정 확인함」이다.
//   q check 는 by 에 Q_FROM(chief 봇이면 chief)을, 러너의 확인함은 by runner 를 남긴다. by 가 없어도 메모가 「러너:」로 시작하면 러너다.
const CHECK_BY = { chief: "chief", runner: "러너", owner: "주인" };
export function verdictText(ck) {
  if (!ck?.verdict) return null;
  const memo = String(ck.memo ?? "").replace(/^러너:\s*/, "").trim();
  const who = CHECK_BY[ck.by] ?? (/^러너:/.test(ck.memo ?? "") ? "러너" : "판정");
  return `${who} ${ck.verdict}${memo ? ` · ${fit(memo, 16)}` : ""}`;
}
// CI 한 줄 사정: 「검사 2/3 통과 · claude-review 도는 중」.
const ciFacts = (ci) => {
  const ok = Math.max(0, (ci.done ?? 0) - (ci.failed?.length ?? 0));
  return [`검사 ${ok}/${ci.total ?? 0} 통과`, ci.pending?.length ? `${ci.pending.join(", ")} 도는 중` : "", ci.failed?.length ? `${ci.failed.join(", ")} 실패` : ""].filter(Boolean).join(" · ");
};
export function placeCards(m, items, { full = new Set(), fmt } = {}) {
  const t = Date.parse(m.at), when = (ms) => (ms ? fmt.when(ms, t) : "?");
  const panes = [[], [], [], [], []], seen = new Set();
  // q brief 가 merge_ready 에 센 카드(머지만 남음). 5칸이다. 모델에 없으면(옛 판) 내 차례에 남는다.
  const ready = new Set((m.merge_ready_cards ?? []).map((c) => `${c.machine}|${c.queue}|${c.id}`));
  const put = (n, x) => { if (!seen.has(x.key)) { seen.add(x.key); panes[n - 1].push(x); } };
  const base = (it, info) => {
    const key = `${it.machine}|${it.queue}|${it.id}`;
    return { key, card: { machine: it.machine, queue: it.queue, id: it.id }, info: info ?? it, it, due: it.due ? Date.parse(it.due) : null, facts: [], note: null };
  };
  // 「나에게」 카드의 할 일. c 는 q brief 카드다(자리·확인 뒤 바뀜).
  const inboxOf = (c, it) => {
    const x = base(it, c), ex = it.exited, err = Boolean(ex) && ex.code !== 0;
    const result = it.kind !== "question" && (it.result_hash != null || it.kind === "result");
    const ck = it.check ?? null, pr = it.pr ? `PR #${(it.pr.match(/\/pull\/(\d+)/) ?? [])[1] ?? "?"}` : null, jd = judgeNow(it, t);
    if (it.kind === "question") {
      const qs = it.questions ?? [], q0 = qs.find((q) => q.options?.length);
      const opts = q0 ? q0.options.map((o) => `${o.key} ${String(o.label).split(" · ")[0]}${o.end ? "(끝)" : ""}`).join(" / ") : "";
      Object.assign(x, { act: `a로 답${opts ? ` · ${opts}` : ""}${qs.length > 1 ? ` · 질문 ${qs.length}개` : ""}`, tag: [33, "질문"], facts: [qs[0]?.prompt || it.summary || ""] });
    } else if (err) {
      Object.assign(x, { act: "a로 다시 시키기", tag: [31, "일꾼 오류"], facts: [`${when(ex.at)} 멈춤 · ${codeOf(ex)}`], note: [90, `> ${ex.last ?? "(화면 없음)"}`] });
    } else if (result) {
      // 배포 뒤에만 확인할 수 있는 주의뿐이다. m 이 주의를 넘기고 지금 head 로 확인함을 남긴 뒤 머지한다.
      if (it.pr && it.caution && it.caution_deploy && it.ci?.state !== "failure" && it.evidence !== "none") Object.assign(x, { act: "m으로 주의 넘기고 머지", tag: [33, "배포 뒤 확인"] });
      // 판정이 10분 넘게 안 났다(q brief 「chief 판정 없음 10분」 등). chief 와 이야기해 푼다.
      else if (jd?.late) Object.assign(x, { act: "c로 chief 열기", tag: [33, jd.late] });
      // 마감 자리라 내 차례에 남았지만 판정은 아직 자동으로 도는 중이다. 주인이 맡기지 않는다.
      else if (jd) Object.assign(x, { judge: jd, act: `판정 중 · ${jd.tail}`, tag: [36, "판정 중"] });
      // 줄기·배치 PR 카드는 판정하지 않는다. 주인이 그 가지로 통합 시험을 하고 m 으로 머지한다.
      // 행선지를 아는 카드는 「m 머지 → <행선지>」다. 기본 브랜치(배포)면 「(배포)」를 붙인다. 40칸에서 잘려도 동사가 남는다.
      else if (it.land && it.ci?.state !== "failure") Object.assign(x, { act: !it.pr ? "o로 끝내기" : it.land_to ? `m 머지 → ${it.land_to}${it.land_deploy ? "(배포)" : ""}` : "통합 시험 뒤 m으로 머지", tag: [36, "줄기 PR"] });
      else if (c.changed) Object.assign(x, { act: "c로 chief에 다시 판정 맡기기", tag: [33, "확인 뒤 바뀜"], facts: ck ? [`판정 ${ck.verdict}`] : [] });
      else if (it.ci?.state === "failure") Object.assign(x, { act: "a로 CI 고치라고 답", tag: [31, "CI 실패"], facts: [ciFacts(it.ci)] });
      else if (it.evidence === "none") Object.assign(x, { act: "a로 증거 달라고 답", tag: [33, "증거 없음"] });
      else if (ck?.verdict === "확인함") Object.assign(x, { act: it.pr ? "m으로 머지" : "o로 끝내기", tag: [32, "확인함"] });
      else if (ck?.verdict === "어긋남") Object.assign(x, { act: "a로 고칠 것 답", tag: [31, "어긋남"] });
      else if (ck?.verdict === "미검증") Object.assign(x, { act: "Enter로 펼쳐 직접 확인", tag: [33, "미검증"] });
      else if (it.chief_asked) Object.assign(x, { act: "chief 판정 기다림 · c로 다시 맡기기", tag: [36, "chief 판정 중"] });
      else Object.assign(x, { act: "c로 chief에 판정 맡기기", tag: [36, it.pr ? "PR" : "결과"] });
      // 최신 결과에 남은 검토 주의. --ack 로 넘기기 전에는 확인함·머지가 거절된다.
      if (it.caution) x.facts.unshift(it.caution);
      // 마감 자리라 내 차례에 남은 CI 기다림 카드.
      if (ciWaiting(it, t)) x.facts.push(`CI 도는 중 · ${ciFacts(it.ci)}`);
      else if (it.ci?.state === "pending") x.facts.push(`CI 오래 걸림 · ${ciStale(it.ci, t)} · ${ciFacts(it.ci)}`);
      if (pr) x.facts.push(pr);
    } else Object.assign(x, { act: "Enter로 일꾼 말 읽기", tag: [36, "나에게"] });
    if (ex && !err) x.note = [90, `일꾼 ${when(ex.at)} 대화로만 답하고 끝남 · exit 0`];
    if (full.has(`${it.machine}|${it.queue}`)) x.facts.push("나에게 꽉 참 · 새 일 멈춤");
    return x;
  };
  // 마감이 지난 할 일 카드. 마감을 몰래 넘기지 않게 chief 와 다시 정한다.
  const overdueOf = (c, it) => {
    const ex = it.exited;
    const state = upOf(it) ? "일꾼이 하는 중" : ex ? `일꾼 ${when(ex.at)} ${ex.code === 0 ? "끝남" : "멈춤"} · ${codeOf(ex)} · 러너가 다시 띄운다`
      : it.waiting_on?.length ? `선행 ${it.waiting_on.join(", ")} 기다림` : "아직 시작 전";
    return { ...base(it, c), act: "c로 chief와 마감 다시 정하기", tag: [31, "마감 지남"], facts: [state] };
  };
  const workerOf = (it, none) => ({ ...base(it), none, turn: it.state === "inbox" });
  for (const c of m.cards ?? m.top ?? []) {
    if (c.address) {
      put(1, { key: `agent|${c.address}`, card: null, info: c, it: null, due: null, head: `${c.name ?? c.address} (${c.status})`,
        act: c.status === "error" ? "그 칸 열어 오류 보기" : "그 칸에 가서 답하기", tag: [c.status === "error" ? 31 : 33, c.reason], facts: [`term read ${c.address}`, c.cwd ?? "-"], note: null });
      continue;
    }
    // 꽉 찬 큐 줄(자리 6)은 그 카드들로 편다. 그 카드들은 확인 뒤 바뀜·일꾼 차례가 아니다(그랬으면 위 자리다).
    for (const id of c.slot === 6 ? c.ids ?? [] : [c.id]) {
      const it = items.get(`${c.machine}|${c.queue}|${id}`);
      if (!it) continue;
      const one = c.slot === 6 ? { ...c, id, ids: undefined, changed: false } : c;
      if (it.state === "todo") put(1, overdueOf(one, it));
      else put(1, inboxOf(one, it));
    }
  }
  // q brief 카드에 없는 카드: 일꾼 차례인 「나에게」, 마감이 지나지 않은 할 일·하는 중.
  for (const it of items.values()) {
    if (it.state === "done") continue;
    if (it.state === "inbox") {
      if (upOf(it)) put(2, workerOf(it, "내 답을 일꾼이 읽는 중"));
      // q brief 가 ci_wait 에만 센 카드. 회색 기다림이고 할 일이 없다. 검사가 끝나면 다음 갱신에서 내 차례로 돌아온다.
      else if (ciWaiting(it, t)) put(4, { ...base(it), ci: true, none: `CI 기다림 · ${ciTail(it.ci, t).replace(/^CI /, "")} · ${ciFacts(it.ci)}` });
      // q brief 가 judging 에만 센 카드(판정 중). 회색 기다림이다. 판정이 나면 머지·내 차례로, 10분 넘게 안 나면 내 차례로 돌아온다.
      else if (judgeNow(it, t) && !judgeNow(it, t).late) { const jd = judgeNow(it, t); put(4, { ...base(it), judge: jd, none: `판정 중 · ${jd.tail}` }); }
      // 머지 예약한 카드. 주인이 할 일이 끝났다. 회색 기다림이고 줄에 「예약」이 붙는다(rowLine).
      else if (it.reserve) put(4, { ...base(it), none: "머지 예약 · 러너가 CI 초록 뒤 머지한다" });
      else if (ready.has(`${it.machine}|${it.queue}|${it.id}`)) put(5, inboxOf({ slot: 5 }, it));
      else put(1, inboxOf({ slot: 7 }, it));
      continue;
    }
    if (upOf(it)) put(2, workerOf(it, "일꾼이 하는 중"));
    else if (it.exited) put(3, { ...base(it), ex: it.exited, err: it.exited.code !== 0, none: "러너가 다시 띄운다 · 두 번 멈추면 질문으로 온다" });
    else put(4, { ...base(it), none: it.waiting_on?.length ? `선행 ${it.waiting_on.join(", ")} 기다림` : "빈 일꾼 자리 기다림" });
  }
  return panes;
}


// ---------- 왼쪽 목록 ----------
// 무리마다 점 색과 이름. 이름은 범례와, 색이 없을 때 점 자리에 쓰는 글자다.
//   0 오류(빨강): 큐 밖 에이전트 오류, 할 일 카드의 일꾼이 오류로 멈춤. 주인이 열어 볼 것이다.
//   1 내 차례(노랑): 주인이 생각해야 끝나는 카드(placeCards 1칸), 주인 답을 기다리는 큐 밖 에이전트(blocked, 「에이전트 질문」).
//   2 머지(청록): 판단은 끝났고 머지만 남은 카드(5칸, q brief 의 merge_ready). m 으로 머지하거나 v·r 로 예약한다.
//   3 일꾼(초록): 일꾼이 하는 중이거나 주인의 답을 읽는 중(2칸).
//   4 기다림(회색): exit 0 으로 멈춰 러너가 다시 띄울 카드(3칸), 선행·빈 자리를 기다리는 할 일, PR 검사가 도는 결과 카드(CI 기다림)와 머지 예약한 카드(4칸).
//   5 끝(회색): 끝난 지 1시간 안인 카드. 맨 아래다. 관제판은 d 를 눌렀을 때만 이 무리 줄을 보인다(Board.list).
//     숨기면 줄기 묶음에서도 빠지고, 그 카드가 열린 카드의 위 카드면 줄기 그림에 흐린 「NNN 끝」으로 남는다(lineagesOf).
export const GROUPS = [
  { name: "오류", color: 31 },
  { name: "내 차례", color: 33 },
  { name: "머지", color: 36 },
  { name: "일꾼", color: 32 },
  { name: "기다림", color: DIM },
  { name: "끝", color: DIM },
];
const RECENT = 3600e3;
// 자동 줄의 key. 카드 key(기기|큐|번호)·줄기 key(line|…)와 겹치지 않는다.
const AUTO_KEY = "auto";
// 색이 없을 때 점 자리 폭. 가장 긴 무리 이름(「내 차례」)이다.
const MARK_W = Math.max(...GROUPS.map((g) => cols(g.name)));
// 목록 줄. 순서는 무리 번호(빨강 → 노랑 → 청록 머지 → 초록 → 회색 기다림 → 회색 끝)이고 같은 무리 안은 placeCards 순서, 끝은 새 것이 먼저다.
// 줄마다 key·card·info·it 와 group, x(placeCards 항목)다. 큐 밖 에이전트는 오류·질문(blocked)만 줄이 된다(q brief 의 자리 2 카드).
export function listRows(m, items, { full = new Set(), fmt } = {}) {
  const t = Date.parse(m.at);
  const [c1, c2, c3, c4, c5] = placeCards(m, items, { full, fmt });
  const rows = [];
  const add = (group, x) => rows.push({ group, x, key: x.key, card: x.card, info: x.info, it: x.it });
  for (const x of c1) add(x.it || x.info?.status === "blocked" ? 1 : 0, x);
  for (const x of c5) add(2, x);
  for (const x of c3) add(x.err ? 0 : 4, x);
  for (const x of c2) add(3, x);
  for (const x of c4) add(4, x);
  // 끝난 때는 카드 파일 시각이다. q ok 가 끝으로 옮길 때 시각을 새로 찍는다.
  const done = [...items.values()].filter((it) => it.state === "done" && t - it.mtime <= RECENT).sort((a, b) => b.mtime - a.mtime);
  for (const it of done) add(5, { key: keyOf(it), card: { machine: it.machine, queue: it.queue, id: it.id }, info: it, it, due: null, facts: [], note: null });
  return rows.sort((a, b) => a.group - b.group);
}
// ---------- 줄기 ----------
// 같은 기기·같은 큐 카드를 `선행:`·`찾은 곳:` 줄로만 잇는다(q ls --json 의 prereq·from). 같은 파일을 고치는 카드는 잇지 않는다.
// 옛 q 기기는 두 값을 내지 않아 묶지 않는다. 줄기는 목록 줄(listRows)에 있는 카드가 2장 이상일 때만이다.
// 열린 카드(끝이 아닌 카드)의 위 카드가 목록에 없으면(끝난 지 오래됐다) 그림에만 흐린 「끝」 카드(ends)로 둔다. 그 카드를 거쳐 이어진 카드도 한 줄기다.
// 줄기 이름은 줄기에서 더 위가 없는 카드 번호를 작은 순으로 「·」로 잇는다(「줄기 100·140」).
// 스펙에 「줄기: <토픽>」 줄(q ls --json 의 topic)이 있는 카드는 선행·찾은 곳과 상관없이 같은 토픽 카드끼리 묶는다(2장 이상일 때만).
//   토픽 카드는 선으로 다른 묶음에 끌려가지 않는다. 묶음 안 선행은 줄의 「NNN 기다림」과 └ 들여쓰기(memberOrder)로만 보인다.
// 줄기마다: key, machine, queue, name, topic(머리줄 이름), byTopic, roots, members(목록 줄, 목록 순서), ends(목록 밖 끝 카드 번호), ids(그림의 모든 번호),
//   up(번호 → Map(위 번호 → 선행이면 true, 찾은 곳만이면 false)).
//   토픽이 없는 묶음의 topic 은 맨 위 카드(목록 카드 중 위 카드가 목록에 없는 가장 작은 번호)의 짧은 이름이다.
const id3 = (n) => String(Number(n)).padStart(3, "0");
const byNum = (a, b) => Number(a) - Number(b);
const topicOfIt = (it) => String(it?.topic ?? "").trim();
// 줄기 가지(batch/·stem/). 그 가지 카드는 한 줄기다. 카드가 1장이어도 머리줄을 두어 주인이 그 줄에서 내보낸다(dotagents/100).
const branchOfIt = (it) => { const b = String(it?.base ?? ""); return /^(?:batch|stem)\//.test(b) ? b : null; };
export function lineagesOf(rows) {
  const qs = new Map();
  for (const r of rows) {
    if (!r.card || !r.it) continue;
    const k = `${r.card.machine}\u0000${r.card.queue}`;
    if (!qs.has(k)) qs.set(k, new Map());
    qs.get(k).set(id3(r.card.id), r);
  }
  const out = [];
  for (const [k, listed] of qs) {
    const [machine, queue] = k.split("\u0000");
    const up = new Map(), node = (id) => { if (!up.has(id)) up.set(id, new Map()); return up.get(id); };
    // 줄기 가지 묶음: 「기준 브랜치:」가 batch/·stem/ 인 카드는 그 가지가 한 줄기다. 그 카드는 토픽·선 묶음에 들지 않는다.
    // 카드가 1장이어도 머리줄을 둔다. 주인이 그 머리줄에서 x 로 줄기 PR 을 내보낸다.
    const branches = new Map();
    for (const [id, r] of listed) { const b = branchOfIt(r.it); if (b) { if (!branches.has(b)) branches.set(b, []); branches.get(b).push(id); } }
    for (const [branch, bids] of branches) {
      const ids = [...bids].sort(byNum), sub = new Map(ids.map((id) => [id, new Map()]));
      for (const id of ids) {
        const it = listed.get(id).it;
        for (const [raw, heavy] of [...(Array.isArray(it.from) ? it.from : []).map((p) => [p, false]), ...(Array.isArray(it.prereq) ? it.prereq : []).map((p) => [p, true])]) {
          const p = id3(raw);
          if (p !== id && sub.has(p)) sub.get(id).set(p, Boolean(sub.get(id).get(p)) || heavy);
        }
      }
      const members = rows.filter((r) => r.card && r.it && `${r.card.machine}\u0000${r.card.queue}` === k && ids.includes(id3(r.card.id)));
      const roots = ids.filter((id) => !sub.get(id).size);
      if (!roots.length) roots.push(ids[0]);
      const top = ids.find((id) => listed.has(id)) ?? ids[0];
      const topic = ids.map((id) => topicOfIt(listed.get(id)?.it)).find(Boolean) ?? shortName(listed.get(top).it);
      out.push({ key: `line|${machine}|${queue}|branch:${branch}`, machine, queue, name: roots.join("·"), topic, byTopic: true, branch, roots, members, ends: [], ids, up: sub });
    }
    // 토픽 묶음: 같은 토픽 카드가 2장 이상이면 한 묶음이다. 그 카드들은 선 묶음에 들지 않는다. 줄기 가지 카드는 위에서 묶었다.
    const topics = new Map();
    for (const [id, r] of listed) { const t = topicOfIt(r.it); if (t && !branchOfIt(r.it)) { if (!topics.has(t)) topics.set(t, []); topics.get(t).push(id); } }
    for (const [topic, tids] of topics) {
      if (tids.length < 2) continue;
      const ids = [...tids].sort(byNum), sub = new Map(ids.map((id) => [id, new Map()]));
      for (const id of ids) {
        const it = listed.get(id).it;
        for (const [raw, heavy] of [...(Array.isArray(it.from) ? it.from : []).map((p) => [p, false]), ...(Array.isArray(it.prereq) ? it.prereq : []).map((p) => [p, true])]) {
          const p = id3(raw);
          if (p !== id && sub.has(p)) sub.get(id).set(p, Boolean(sub.get(id).get(p)) || heavy);
        }
      }
      const members = rows.filter((r) => r.card && r.it && `${r.card.machine}\u0000${r.card.queue}` === k && ids.includes(id3(r.card.id)));
      const roots = ids.filter((id) => !sub.get(id).size);
      if (!roots.length) roots.push(ids[0]);
      out.push({ key: `line|${machine}|${queue}|topic:${topic}`, machine, queue, name: roots.join("·"), topic, byTopic: true, roots, members, ends: [], ids, up: sub });
    }
    const grouped = (id) => { const it = listed.get(id)?.it; if (branchOfIt(it)) return true; const t = topicOfIt(it); return Boolean(t) && topics.get(t).length >= 2; };
    for (const [id, r] of listed) {
      if (grouped(id)) continue;
      const mine = node(id);
      const pre = Array.isArray(r.it.prereq) ? r.it.prereq : [], from = Array.isArray(r.it.from) ? r.it.from : [];
      for (const [raw, heavy] of [...from.map((p) => [p, false]), ...pre.map((p) => [p, true])]) {
        const p = id3(raw);
        if (p === id || (!listed.has(p) && r.it.state === "done") || grouped(p)) continue;
        node(p);
        mine.set(p, Boolean(mine.get(p)) || heavy);
      }
    }
    // 이어진 묶음: 위·아래를 가리지 않고 선으로 닿는 번호들.
    const near = new Map([...up.keys()].map((id) => [id, new Set()]));
    for (const [id, ps] of up) for (const p of ps.keys()) { near.get(id).add(p); near.get(p).add(id); }
    const seen = new Set();
    for (const start of [...up.keys()].sort(byNum)) {
      if (seen.has(start)) continue;
      const ids = [], stack = [start];
      seen.add(start);
      while (stack.length) { const id = stack.pop(); ids.push(id); for (const n of near.get(id)) if (!seen.has(n)) { seen.add(n); stack.push(n); } }
      const members = rows.filter((r) => r.card && r.it && `${r.card.machine}\u0000${r.card.queue}` === k && ids.includes(id3(r.card.id)));
      if (members.length < 2) continue;
      ids.sort(byNum);
      const sub = new Map(ids.map((id) => [id, up.get(id)]));
      const roots = ids.filter((id) => !sub.get(id).size);
      if (!roots.length) roots.push(ids[0]);
      const name = roots.join("·");
      const top = ids.filter((id) => listed.has(id) && ![...sub.get(id).keys()].some((p) => listed.has(p)))[0] ?? id3(members[0].card.id);
      out.push({ key: `line|${machine}|${queue}|${name}`, machine, queue, name, topic: shortName(listed.get(top).it), byTopic: false, roots, members, ends: ids.filter((id) => !listed.has(id)), ids, up: sub });
    }
  }
  return out;
}
// 줄기의 정할 것(내 차례 카드)과 그림·대화에 나오는 카드(묶음 카드와 목록 밖 끝 카드).
export const decisionsOf = (L) => L.members.filter((m) => m.group === 1);
const lineCards = (L) => [...L.members.map((m) => m.card), ...L.ends.map((id) => ({ machine: L.machine, queue: L.queue, id }))];
// 목록 줄을 큐 묶음으로 세운다(주인 결정 2026-12-06). 큐 밖 에이전트 줄은 맨 위에 그대로 둔다.
//   큐 묶음: 같은 기기·같은 큐 카드. 머리줄은 qhead 이고 「▾ <큐> · M장 · 오류 E · 내 차례 N · 하는 중 K」다(다른 기기면 「<큐> · <기기>」).
//   큐 묶음끼리는 목록(무리) 순서에서 처음 나오는 자리 순서다. 급한 카드가 있는 큐가 위다.
//   큐 묶음 안은 번호 오름차순이다. 줄기 묶음(lines)은 큐 묶음 안의 작은 묶음이고 그 안 가장 작은 번호 자리에 들어간다.
//   같은 자리(큐 묶음 바로 아래나 줄기 묶음 안)의 선행을 기다리는 카드는 그 선행 카드 바로 아래 └ 로 둔다(번호순보다 앞선다).
// 줄마다: qhead(큐 머리줄, queue: 큐 묶음), head(줄기 머리줄, line), 카드 줄은 inner 와 level(앞 「│ 」 수), depth(└ 깊이)다.
// 큐 묶음의 마지막 줄은 qlast 다. fold 에 있는 큐·줄기 key 는 머리줄만 남는다.
// stems 는 내보낼 수 있는 줄기다(q brief·watchModel 의 stems). 카드 줄이 하나도 없어도(끝 카드를 숨겨도)
// 그 줄기 머리줄을 큐 묶음 안에 두어, 주인이 그 줄에서 x 로 PR 을 열 수 있게 한다.
export function treeRows(rows, { fold = new Set(), lines = lineagesOf(rows), stems = [] } = {}) {
  const out = rows.filter((r) => !r.card);
  const qs = new Map();
  for (const r of rows) {
    if (!r.card) continue;
    const k = `${r.card.machine}\u0000${r.card.queue}`;
    if (!qs.has(k)) qs.set(k, []);
    qs.get(k).push(r);
  }
  // 막힌 줄기(리포 보관됨·원격 가지 없음)도 까닭과 함께 머리줄을 둔다. 주인이 X 로 뺀다(agent-env/520).
  const shownStem = (x) => (x.exportable || x.blocked) && !x.dropped;
  for (const st of stems.filter(shownStem)) { const k = `${st.machine}\u0000${st.queue}`; if (!qs.has(k)) qs.set(k, []); }
  for (const [k, members] of qs) {
    const [machine, queue] = k.split("\u0000");
    const qStems = stems.filter((x) => x.machine === machine && x.queue === queue && shownStem(x));
    // 카드 줄이 하나도 없고 내보낼 줄기만 보이면, 큐 머리줄 수는 그 줄기들의 카드 수다(「0장」으로 보이지 않게).
    const onlyStems = members.length ? {} : { count: qStems.reduce((n, x) => n + (x.count ?? 0), 0) };
    const Q = { key: `queue|${machine}|${queue}`, machine, queue, members, ...queueCounts(members), ...onlyStems };
    const folded = fold.has(Q.key);
    const at = out.length;
    out.push({ qhead: true, key: Q.key, queue: Q, folded, group: members.length ? Math.min(...members.map((m) => m.group)) : 4, card: null, info: null, it: null, x: null });
    if (folded) continue;
    const mine = lines.filter((L) => L.machine === machine && L.queue === queue);
    const inLine = new Set(mine.flatMap((L) => L.members.map((m) => m.key)));
    const units = [...mine.map((L) => ({ L, num: Math.min(...L.members.map((m) => Number(m.card.id))) })),
      ...nest(members.filter((m) => !inLine.has(m.key))).filter((x) => x.depth === 0).map((x) => ({ root: x.r, num: Number(x.r.card.id) }))];
    const loose = nest(members.filter((m) => !inLine.has(m.key)));
    units.sort((a, b) => a.num - b.num);
    for (const u of units) {
      if (u.L) {
        const lf = fold.has(u.L.key);
        out.push({ head: true, key: u.L.key, line: u.L, folded: lf, level: 1, group: Math.min(...u.L.members.map((m) => m.group)), card: null, info: null, it: null, x: null });
        if (!lf) for (const { r, depth } of nest(u.L.members)) out.push({ ...r, inner: true, line: u.L, level: 2, depth });
        continue;
      }
      // 큐 묶음 바로 아래 카드: 그 카드와 그 아래 └ 카드들.
      const i = loose.findIndex((x) => x.r === u.root);
      out.push({ ...u.root, inner: true, level: 1, depth: 0 });
      for (let j = i + 1; j < loose.length && loose[j].depth > 0; j++) out.push({ ...loose[j].r, inner: true, level: 1, depth: loose[j].depth });
    }
    // 목록에 카드 줄이 없어 아직 머리줄이 없는 내보낼 줄기. 머리줄 하나만 둔다.
    // stems 에는 모든 줄기 가지가 온다. 내보낼 수 없는 줄기(머지했거나 PR 을 열어 둔 줄기, 줄기가 아닌 기준 브랜치)는 카드가 다 숨으면 머리줄도 없다.
    const shown = new Set(lines.filter((L) => L.stem).map((L) => L.stem.branch));
    for (const st of qStems.filter((x) => !shown.has(x.branch))) {
      const key = `stem|${machine}|${queue}|${st.branch}`;
      out.push({ head: true, stem: true, key, folded: fold.has(key), level: 1, group: 4, card: null, info: null, it: null, x: null,
        line: { key, machine, queue, name: st.branch, topic: st.topic, byTopic: true, roots: [], members: [], ends: [], ids: [], up: new Map(), stem: st } });
    }
    if (out.length - 1 > at) out[out.length - 1] = { ...out[out.length - 1], qlast: true };
  }
  return out;
}
// 큐 머리줄 수. count 장수, errors 오류(빨강), mine 내 차례(노랑), merge 머지(청록), working 일꾼이 하는 중인 할 일.
export const queueCounts = (members) => ({ count: members.length, errors: members.filter((m) => m.group === 0).length, mine: members.filter((m) => m.group === 1).length,
  merge: members.filter((m) => m.group === 2).length, working: members.filter((m) => isWorking(m.it)).length, ci: members.filter((m) => m.group === 4 && m.x?.ci).length });
// 큐 머리줄 글 조각: [큐 이름, 뒤쪽 조각들([색, 글])]. 0인 칸은 쓰지 않는다. where 는 다른 기기 이름 꼬리다.
export function queueHeadParts(Q, where = "") {
  const bits = [[DIM, ` · ${Q.count}장`]];
  if (Q.errors) bits.push([DIM, " · "], [31, `오류 ${Q.errors}`]);
  if (Q.mine) bits.push([DIM, " · "], [33, `내 차례 ${Q.mine}`]);
  if (Q.merge) bits.push([DIM, " · "], [36, `머지 ${Q.merge}`]);
  if (Q.working) bits.push([DIM, " · "], [32, `하는 중 ${Q.working}`]);
  if (Q.ci) bits.push([DIM, " · "], [DIM, `CI ${Q.ci}`]);
  return [`${Q.queue}${where}`, bits];
}
// 카드 몇 장을 번호 오름차순으로 세우고, 그 안의 선행을 기다리는 카드는 그 선행 카드 바로 아래에 depth 하나 더 들여 둔다.
// 기다리는 선행이 여럿이면 가장 작은 번호 아래다. 돌고 도는 선행은 끊고 번호 자리에 둔다. 돌려주는 것은 [{ r, depth }]다.
export function nest(members) {
  const sorted = [...members].sort((a, b) => Number(a.card.id) - Number(b.card.id));
  const ids = new Map(sorted.map((m) => [id3(m.card.id), m]));
  const parent = new Map();
  for (const m of sorted) {
    const w = (m.it?.waiting_on ?? []).map(id3).filter((p) => p !== id3(m.card.id) && ids.has(p)).sort(byNum)[0];
    if (w) parent.set(m.key, ids.get(w).key);
  }
  for (const m of sorted) {
    const seen = new Set([m.key]);
    for (let k = parent.get(m.key); k; k = parent.get(k)) { if (seen.has(k)) { parent.delete(m.key); break; } seen.add(k); }
  }
  const out = [], done = new Set();
  const visit = (m, depth) => {
    if (done.has(m.key)) return;
    done.add(m.key); out.push({ r: m, depth });
    for (const c of sorted) if (parent.get(c.key) === m.key) visit(c, depth + 1);
  };
  for (const m of sorted) if (!parent.has(m.key)) visit(m, 0);
  for (const m of sorted) visit(m, 0);
  return out;
}
export const memberOrder = (L) => nest(L.members);
// 목록 카드 줄에서 꼬리보다 먼저 지키는 이름 칸(한글 네 글자). 기다림 꼬리가 빠져도 └ 가 선행 카드 아래임을 보인다.
const NAME_MIN = 8;
// 좁은 칸의 짧은 꼬리: 「하는 중 12분」 → 「12분」, 「030·040 기다림」 → 「↑030·040」.
export const shortTail = (t) => String(t).replace(/^하는 중 ?/, "").replace(/^(.+) 기다림$/, "↑$1") || "…";
// 카드 줄 번호 뒤 꼬리. 일꾼이 하는 중인 할 일은 「하는 중 N분」, 선행을 기다리는 할 일은 「NNN 기다림」이다. 없으면 null.
// t 는 지금 시각(ms)이다. color 는 하는 중은 초록, 기다림은 흐림이다.
export const isWorking = (it) => Boolean(it) && it.state === "todo" && upOf(it);
export function rowTail(it, t) {
  if (ciWaiting(it, t)) return { text: ciTail(it.ci, t), color: DIM };
  const jd = judgeNow(it, t);
  if (jd && !jd.late) return { text: jd.tail, color: DIM };
  if (!it || it.state !== "todo") return null;
  if (upOf(it)) return { text: it.since ? `하는 중 ${Math.max(0, Math.floor((t - it.since) / 60000))}분` : "하는 중", color: 32 };
  if (it.waiting_on?.length) return { text: `${it.waiting_on.map(id3).join("·")} 기다림`, color: DIM };
  return null;
}
// 머리줄 수. count 장수, decide 정할 것(내 차례 카드), working 하는 중 카드.
// count 는 카드 장수다. 내보낼 줄기 머리줄(stem)은 목록에 카드 줄이 없어도 그 줄기 카드 수를 쓴다.
export const lineCounts = (L) => ({ count: L.stem ? L.stem.count ?? L.members.length : L.members.length, decide: decisionsOf(L).length, working: L.members.filter((m) => isWorking(m.it)).length });
// 글 관제판(q watch --once)과 --json 의 묶음. 목록·대화 관제판의 처음 목록(끝 카드 숨김)과 같은 묶음이다.
// m 은 cards 가 있는 watchModel, items 는 「기기|큐|번호」 → ls 항목(machine·queue 포함)이다.
export function groupsOf(m, items, { full = new Set(), fmt } = {}) {
  const t = Date.parse(m.at);
  const rows = listRows(m, items, { full, fmt }).filter((r) => r.group !== 5);
  return lineagesOf(rows).map((L) => ({
    machine: L.machine, queue: L.queue, topic: L.topic, by: L.byTopic ? "topic" : "lineage", name: L.name, ...lineCounts(L),
    cards: memberOrder(L).map(({ r, depth }) => ({ id: id3(r.card.id), short: shortName(r.it), group: GROUPS[r.group].name, depth, tail: rowTail(r.it, t)?.text ?? null,
      waiting_on: (r.it.waiting_on ?? []).map(id3), since: isWorking(r.it) ? r.it.since ?? null : null })),
  }));
}
// 글 관제판(q watch --once)과 --json 의 큐 묶음. 목록·대화 관제판의 처음 목록(끝 카드 숨김·모두 펼침)과 같은 줄이다(treeRows).
// 큐마다 machine·queue·count·errors·mine·working 과 rows: 줄기 묶음 줄({ type: "group", topic, by, … })과 카드 줄({ type: "card", id, level, depth, tail, … })이다.
export function queuesOf(m, items, { full = new Set(), fmt } = {}) {
  const t = Date.parse(m.at);
  const rows = listRows(m, items, { full, fmt }).filter((r) => r.group !== 5);
  const out = [];
  for (const r of treeRows(rows)) {
    if (r.qhead) { const Q = r.queue; out.push({ machine: Q.machine, queue: Q.queue, count: Q.count, errors: Q.errors, mine: Q.mine, ...(Q.merge ? { merge: Q.merge } : {}), working: Q.working, ...(Q.ci ? { ci: Q.ci } : {}), rows: [] }); continue; }
    if (!out.length) continue;
    if (r.head) { const L = r.line; out.at(-1).rows.push({ type: "group", topic: L.topic, by: L.byTopic ? "topic" : "lineage", name: L.name, ...lineCounts(L) }); continue; }
    if (!r.card) continue;
    out.at(-1).rows.push({ type: "card", id: id3(r.card.id), short: shortName(r.it), group: GROUPS[r.group].name, level: r.level, depth: r.depth, tail: rowTail(r.it, t)?.text ?? null,
      topic: r.line?.byTopic ? r.line.topic : null });
  }
  return out;
}
// 글 관제판의 큐 묶음 줄. 큐마다 머리줄 「▾ <큐> · M장 · 내 차례 N · 하는 중 K」, 줄기 묶음은 「│ ▾ <토픽> · …」,
// 카드 줄은 「│ ● <짧은 이름>  <번호>  <꼬리>」(줄기 안이면 「│ │ ●」)다. 번호·꼬리 칸은 모든 줄이 맞춘다.
// width 칸을 넘지 않게 이름을 먼저 줄인다. width 가 0 이면 줄이지 않는다. self 가 아닌 기기 큐는 「<큐> · <기기>」다.
export function queueLines(qs, { width = 0, color = false, self = null } = {}) {
  const p = (c, s) => (color && c ? `\x1b[${c}m${s}\x1b[0m` : s);
  const join = (bits) => bits.map(([c, s]) => p(c, s)).join("");
  const head = (lead, name, bits) => { const tail = join(bits); return `${lead}${p(1, `▾ ${width > 0 ? fit(name, Math.max(1, width - cols(lead) - 2 - cols(tail))) : name}`)}${tail}`; };
  const cards = qs.flatMap((q) => q.rows.filter((r) => r.type === "card"));
  const idW = Math.max(0, ...cards.map((c) => cols(c.id))), tailW = Math.max(0, ...cards.map((c) => cols(c.tail ?? "")));
  const right = 2 + idW + (tailW ? 2 + tailW : 0);
  const left = (c) => `${"│ ".repeat(c.level)}● ${c.depth ? `${" ".repeat(2 * c.depth - 1)}└ ` : ""}${c.short}`;
  const leftW = Math.max(1, Math.min(Math.max(0, ...cards.map((c) => cols(left(c)))), width > 0 ? width - right : Infinity));
  const out = [];
  for (const q of qs) {
    const where = self && q.machine !== self ? ` · ${q.machine}` : "";
    out.push(head("", q.queue + where, queueHeadParts(q).slice(1)[0]));
    for (const r of q.rows) {
      if (r.type === "group") {
        out.push(head(p(DIM, "│ "), r.topic, [[DIM, ` · ${r.count}장`], ...(r.decide ? [[DIM, " · "], [33, `정할 것 ${r.decide}`]] : []), ...(r.working ? [[DIM, " · "], [32, `하는 중 ${r.working}`]] : [])]));
        continue;
      }
      const g = GROUPS.find((x) => x.name === r.group) ?? GROUPS[4], tl = r.tail ? (r.tail.startsWith("하는 중") ? 32 : DIM) : 0;
      const tree = r.depth ? `${" ".repeat(2 * r.depth - 1)}└ ` : "";
      const nameW = Math.max(1, leftW - cols(`${"│ ".repeat(r.level)}● ${tree}`));
      const name = pad(r.short, nameW);
      const line = `${p(DIM, "│ ".repeat(r.level))}${p(g.color, "●")} ${tree ? p(DIM, tree) : ""}${name}  ${p(DIM, r.id.padEnd(idW))}${r.tail ? `  ${p(tl, r.tail)}` : ""}`;
      out.push(width > 0 ? fit(line, width) : line);
    }
  }
  return out;
}
// 묶음 머리줄 글 조각: [토픽, 뒤쪽 조각들([색, 글])]. 토픽은 폭에 맞춰 먼저 줄인다.
//   「<토픽> · 7장 · 정할 것 2 · 하는 중 6」. 정할 것·하는 중은 0이면 쓰지 않는다. where 는 다른 기기 이름 꼬리다.
export function lineHeadParts(L, where = "") {
  const { count, decide, working } = lineCounts(L);
  // 내보낼 수 있는 줄기: 카드가 모두 끝났고 줄기 PR 을 아직 열지 않았다. 주인이 x 로 내보낸다(dotagents/100).
  // 막힌 줄기는 까닭(빨강), 지난 내보내기가 실패한 줄기는 「내보내기 실패」를 붙인다(agent-env/520).
  const exportable = L.stem?.exportable ? [[DIM, " · "], [33, "내보낼 수 있음"], ...(L.stem.failed ? [[DIM, " · "], [31, "내보내기 실패"]] : [])]
    : L.stem?.blocked && !L.stem.dropped ? [[DIM, " · "], [31, `${L.stem.blocked} · X 빼기`]] : [];
  return [L.topic, [[DIM, ` · ${count}장`], ...exportable, ...(decide ? [[DIM, " · "], [33, `정할 것 ${decide}`]] : []), ...(working ? [[DIM, " · "], [32, `하는 중 ${working}`]] : []), ...(where ? [[DIM, where]] : [])]];
}

// 목록에 쓰는 짧은 이름. 요약 일꾼이 스펙마다 한 번 지은 이름(short) → 계획 제목 → 제목 앞 20칸 순서다.
export const shortName = (it) => String(it.short ?? "").trim() || String(it.plan?.title ?? "").trim() || fit(String(it.title ?? ""), 20).replace(/\s+…$/, "…");
// 고른 줄 바탕. 기본은 반전(7)이라 어두운·밝은 테마 모두 읽힌다.
// Q_WATCH_SELECT 로 덮는다: 숫자면 256색 바탕(254 → 48;5;254, 238 → 48;5;238), 7 은 반전, 「;」가 든 글은 그대로 SGR 이다.
export const selectCode = (v = process.env.Q_WATCH_SELECT) => {
  const s = String(v ?? "").trim();
  return !s || s === "7" ? "7" : /^\d{1,3}$/.test(s) ? `48;5;${s}` : /^[\d;]+$/.test(s) ? s : "7";
};

export class Board {
  // ctx: q.mjs 가 주는 읽기·부르기 함수. opts: every 초, color, focus 리포, select(고른 줄 바탕 SGR).
  constructor(ctx, { every = 60, color = true, focus = [], select = null, links = false, chatDebounceMs = 0 } = {}) {
    this.ctx = ctx; this.every = every; this.color = color; this.focusRepos = focus;
    this.selectCode = select ?? selectCode();
    this.links = Boolean(links);
    this.chatDebounceMs = Number(chatDebounceMs) || 0;
    this.s = { mode: "view", sel: 0, selKey: null, scroll: 0, zoom: false, autoZoom: false,
      chatScroll: 0, open: null, pendingG: false, input: "", cursor: 0, botPrefilled: false, target: null, pal: 0, confirm: null, pr: null, notice: null, stickyWarn: null, help: 0,
      // e 로 본문·대화를 펼친 카드 key. 여기 없는 카드는 첫 화면이다.
      unfolded: new Set(),
      // 줄기: 접은 줄기 key, 줄기마다 고른 정할 것(카드 key), 줄기에서 쓰는 중이면 그 줄기 key.
      fold: new Set(), picks: new Map(), lineTo: null,
      // 끝 무리 줄을 목록에 보이는가. 처음은 숨긴다. d 로 바꾼다.
      showDone: false,
      // 자동 줄에서 고른 한 일(자동 목록 자리).
      autoPick: 0,
      // 머지 예약: v 로 고른 카드 key 와 r 의 확인 자리.
      marks: new Set(), reserve: null };
    this.d = { local: null, localAt: 0, localErr: null, remote: new Map(), machines: [], machinesErr: null, agents: [], termMachines: [], agentsErr: null,
      model: null, items: new Map(), heads: new Map() };
    this.chats = new Map();
    this.sends = [];
    this.sendN = 0;
    this.prSeq = 0;
    this.chatTimer = null;
    this.layout = null;
    this.height = 30;
    this.rows = null;
    this.headBusy = new Set();
    this.headAt = new Map();
    this.ver = 0;
    this.bodyCache = null;
    this.draw = () => {};
    this.quit = () => {};
  }
  dirty() { this.ver++; }
  link(url, text) { return this.links && url ? `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\` : text; }

  // ----- 읽기 -----
  readLocal() {
    try { this.d.local = this.ctx.localSnap(); this.d.localErr = null; } catch (e) { this.d.localErr = firstLine(e.message ?? e); }
    this.d.localAt = now();
    this.rebuild();
  }
  // 다른 기기와 큐 밖 에이전트. 다 읽기 전에도 기기마다 읽는 대로 다시 그린다.
  async readRemote() {
    if (this.reading) return this.reading;
    this.reading = (async () => {
      const [ms, ag] = await Promise.all([this.ctx.machines(), this.ctx.agents()]);
      this.d.machinesErr = ms.error ?? null;
      if (!ms.error) this.d.machines = ms.machines ?? [];
      this.d.agentsErr = ag.error ?? null;
      if (!ag.error) { this.d.agents = ag.terminals ?? []; this.d.termMachines = ag.machines ?? []; }
      const names = this.d.machines.filter((m) => m.state === "connected" && m.name !== this.ctx.self).map((m) => m.name);
      // 연결이 끊긴 기기는 마지막 스냅샷을 그대로 둔다. 수가 오르내리지 않게 한다. term machines 에서 사라진 기기만 뺀다.
      const listed = new Set(this.d.machines.filter((m) => m.name !== this.ctx.self).map((m) => m.name));
      for (const k of [...this.d.remote.keys()]) if (!listed.has(k)) this.d.remote.delete(k);
      for (const n of names) if (!this.d.remote.has(n)) this.d.remote.set(n, { reading: true });
      this.rebuild(); this.draw();
      await Promise.all(names.map((n) => this.readMachine(n)));
    })().finally(() => { this.reading = null; });
    return this.reading;
  }
  // 못 닿으면 머리 줄은 「못 닿음」이고, 목록에는 마지막에 읽은 카드를 둔다. 고른 카드와 안 보낸 답이 사라지지 않게 한다.
  async readMachine(name) {
    const r = await this.ctx.readMachine(name), old = this.d.remote.get(name);
    this.d.remote.set(name, r.snap ? { snap: r.snap, at: now() } : { snap: old?.snap ?? null, at: old?.at ?? null, error: r.error ?? "알 수 없음" });
    this.rebuild();
    if (this.chatCards().some((c) => c.machine === name)) this.loadChat(true);
    this.draw();
  }
  rebuild() {
    const self = this.ctx.self;
    const read = [{ machine: self, snap: this.d.local ?? { queues: [] } }], failed = [];
    if (this.d.localErr) failed.push({ machine: self, why: this.d.localErr });
    for (const [name, r] of this.d.remote) {
      if (r.snap) read.push({ machine: name, snap: r.snap });
      if (r.error) failed.push({ machine: name, why: r.error });
    }
    if (this.d.machinesErr) failed.push({ machine: "term machines", why: this.d.machinesErr });
    if (this.d.agentsErr) failed.push({ machine: "term ls", why: this.d.agentsErr });
    const g = { read, failed, agents: this.d.agents, termMachines: this.d.termMachines };
    try {
      const b = this.ctx.brief(g, { focus: this.focusRepos, heads: this.d.heads });
      this.d.model = this.ctx.model(g, b);
      this.d.modelErr = null;
    } catch (e) { this.d.modelErr = firstLine(e.message ?? e); }
    const items = new Map(), full = new Set();
    for (const { machine, snap } of read) for (const q of snap.queues ?? []) {
      // 나에게가 꽉 찬 큐. q brief 자리 6 과 같은 셈이다(기기의 cap, 없으면 3).
      if ((q.inbox ?? 0) >= (snap.cap ?? 3)) full.add(`${machine}|${q.name}`);
      for (const it of q.items ?? []) items.set(`${machine}|${q.name}|${it.id}`, { ...it, machine, queue: q.name });
    }
    this.d.items = items;
    this.d.full = full;
    this.rows = null;
    this.dirty();
    // 고른 줄은 카드로 기억한다. 다시 읽어 순서가 바뀌어도 같은 카드에 머문다.
    const rows = this.list().rows, k = this.s.selKey;
    const at = k ? rows.findIndex((x) => x.key === k) : -1;
    // 처음(고른 줄 없음)에는 큐 머리줄을 건너뛰고 첫 카드 줄을 고른다.
    const first = k ? -1 : rows.findIndex((r) => !r.qhead);
    this.s.sel = this.notAuto(at >= 0 ? at : first >= 0 ? first : Math.max(0, Math.min(this.s.sel, rows.length - 1)), k);
    this.s.selKey = rows[this.s.sel]?.key ?? null;
    this.refreshHeads(false);
  }
  refreshHeads(force = false) {
    if (!this.ctx.prHead) return;
    const t = now();
    const urls = [...new Set([...this.d.items.values()].filter((it) => it.state === "inbox" && it.check && it.pr).map((it) => it.pr))];
    const due = urls.filter((u) => !this.headBusy.has(u) && (force ? t - (this.headAt.get(u) ?? 0) >= 5000 : !this.d.heads.has(u)));
    if (!due.length) return;
    for (const u of due) this.headBusy.add(u);
    Promise.all(due.map(async (u) => {
      try {
        const r = await this.ctx.prHead(u);
        const next = r && !r.error ? (r.head ?? null) : (this.d.heads.get(u) ?? null);
        const changed = !this.d.heads.has(u) || this.d.heads.get(u) !== next;
        this.d.heads.set(u, next);
        this.headAt.set(u, now());
        return changed;
      } finally {
        this.headBusy.delete(u);
      }
    })).then((res) => {
      if (res.some(Boolean)) { this.rebuild(); this.draw(); }
    });
  }
  // 자동 줄은 주인이 고를 때만 고른다. 카드가 빠지거나 숨어 고른 자리가 자동 줄로 밀리면 그 위 카드 줄, 카드가 없으면 고른 줄 없음(-1)이다.
  notAuto(i, key) {
    const rows = this.list().rows;
    return rows[i]?.auto && key !== AUTO_KEY ? (rows.length > 1 ? rows.length - 2 : -1) : i;
  }
  localChanged() {
    this.readLocal();
    // 이 기기 카드의 대화는 파일이 바뀌면 모두 옛 것이다. 고른 카드는 바로 다시 읽고 나머지는 고를 때 읽는다.
    for (const k of [...this.chats.keys()]) if (k.startsWith(`${this.ctx.self}|`)) this.chats.delete(k);
    if (this.chatCards().some((c) => c.machine === this.ctx.self)) this.loadChat(true);
  }

  // ----- 목록 -----
  paint(code, s) { return this.color && code ? `\x1b[${code}m${s}\x1b[0m` : s; }
  // 목록 줄과 무리별 수. 다시 읽을 때(rebuild)만 새로 센다.
  list() {
    if (this.rows) return this.rows;
    const m = this.d.model;
    if (!m) return { rows: [], counts: GROUPS.map(() => 0), empty: this.d.modelErr ? `읽지 못했다: ${this.d.modelErr}` : "읽는 중…" };
    const all = listRows(m, this.d.items, { full: this.d.full ?? new Set(), fmt: this.ctx.fmt });
    const base = this.s.showDone ? all : all.filter((r) => r.group !== 5);
    const lines = lineagesOf(base);
    // 이 줄기가 내보낼 수 있는 줄기인가. 줄기 머리줄에 「내보낼 수 있음」을 붙이고 x 로 PR 을 연다.
    const stems = m.stems ?? [];
    for (const L of lines) {
      const branch = L.branch ?? L.members.map((r) => branchOfIt(r.it)).find(Boolean);
      const st = stems.find((x) => x.machine === L.machine && x.queue === L.queue && x.branch === branch);
      if (st) L.stem = st;
    }
    const rows = treeRows(base, { fold: this.s.fold, lines, stems });
    // 범례 수는 카드 줄이다. 줄기 머리줄은 세지 않고, 접은 줄기의 카드는 세다. 숨긴 끝 카드도 센다.
    const counts = GROUPS.map((_, i) => all.filter((r) => r.group === i).length);
    const empty = rows.length ? null : "카드 없음";
    // 자동 줄은 목록 맨 아래다. 자동 기록이 없으면 줄이 없다. 범례 수에 들지 않는다.
    if (m.auto_rows?.length) rows.push({ auto: true, key: AUTO_KEY, group: null, card: null, info: null, it: null, x: null });
    // 번호 뒤 꼬리 폭. 접은 묶음 카드는 줄이 없어 세지 않는다.
    const t = Date.parse(m.at);
    const tailW = Math.max(0, ...rows.filter((r) => r.it).map((r) => cols(rowTail(r.it, t)?.text ?? "")));
    this.rows = { rows, counts, lines, empty, tailW };
    return this.rows;
  }
  // d: 끝 무리 줄을 보이거나 숨긴다. 고른 줄이 숨으면 숨기기 전 목록에서 가장 가까운 남은 줄로 옮긴다. 거리가 같으면 위 줄이다.
  toggleDone() {
    const old = this.list().rows, k = this.s.selKey;
    this.s.showDone = !this.s.showDone;
    this.rows = null;
    const rows = this.list().rows, at = (key) => rows.findIndex((r) => r.key === key);
    let i = k ? at(k) : -1;
    const from = old.findIndex((r) => r.key === k);
    for (let d = 1; i < 0 && from >= 0 && d < old.length; d++) for (const j of [from - d, from + d]) if (i < 0 && old[j] && !old[j].auto) i = at(old[j].key);
    if (i < 0) i = this.notAuto(Math.max(0, Math.min(this.s.sel, rows.length - 1)), k);
    if (rows[i]?.key === k || this.s.open) { this.s.sel = i; this.s.selKey = rows[i]?.key ?? null; return; }
    this.select(i);
  }
  cur() {
    if (this.s.open) return this.s.open;
    return this.list().rows[this.s.sel] ?? null;
  }
  curCard() { return this.cur()?.card ?? null; }
  // 자동 줄을 고르고 그 목록을 보는 중인가(자동 목록에서 연 카드는 아니다).
  autoOn() { return Boolean(this.cur()?.auto); }
  autoList() { return this.d.model?.auto_rows ?? []; }
  autoPicked() { const a = this.autoList(); return a[Math.max(0, Math.min(this.s.autoPick, a.length - 1))] ?? null; }
  // 고른 줄이 줄기 머리줄이면 그 줄기.
  curLine() { const c = this.cur(); return c?.head ? c.line : null; }
  // 고른 줄이 큐 머리줄이면 그 큐 묶음.
  curQueue() { const c = this.cur(); return c?.qhead ? c.queue : null; }
  // Space 로 접고 펴는 key: 고른 큐 머리줄이나 줄기 머리줄.
  foldKey() { return this.s.open ? null : this.curQueue()?.key ?? this.curLine()?.key ?? null; }
  // 줄기의 고른 정할 것 자리. 정할 것이 없으면 -1, 고른 적이 없거나 그 카드가 빠졌으면 첫 줄이다.
  linePick(L) {
    const ds = decisionsOf(L);
    if (!ds.length) return -1;
    const i = ds.findIndex((d) => d.key === this.s.picks.get(L.key));
    return i >= 0 ? i : 0;
  }
  // 줄기에서 보낼 카드. 말 앞에 「NNN:」이 있으면 그 번호의 줄기 카드(묶음 카드·그림의 끝 카드)고 접두는 떼다. 줄기 밖 번호면 card 없이 bad 다.
  // 접두가 없으면 고른 정할 것 줄의 카드다. 「13:50 에」처럼 쌍점 뒤가 숫자면 접두가 아니다. 받는 카드는 사람이 정한다.
  lineTo(L, text = "") {
    const m = text.match(/^\s*(\d+)\s*[:：](?!\d)\s*/);
    if (m) {
      const c = lineCards(L).find((x) => Number(x.id) === Number(m[1]));
      return c ? { card: c, text: text.slice(m[0].length) } : { card: null, bad: m[1], text };
    }
    return { card: decisionsOf(L)[this.linePick(L)]?.card ?? null, text };
  }
  lineByKey(k) { return this.list().lines?.find((L) => L.key === k) ?? null; }
  // 고른 줄의 대화를 읽는 카드. 줄기 머리줄이면 묶음 카드와 그림의 끝 카드다.
  chatCards() {
    const L = this.curLine();
    if (L) return lineCards(L);
    const c = this.curCard();
    return c ? [c] : [];
  }
  item(card) { return card ? this.d.items.get(keyOf(card)) ?? null : null; }
  curItem() { return this.item(this.curCard()); }

  // ----- 움직임 -----
  select(i) {
    const rows = this.list().rows;
    // 다른 줄에서 자동 줄로 들어오면 맨 위(최신) 한 일을 고른다.
    if (rows[i]?.auto && this.s.selKey !== AUTO_KEY) this.s.autoPick = 0;
    this.s.sel = i;
    this.s.selKey = rows[i]?.key ?? null;
    this.s.open = null;
    this.s.chatScroll = 0;
    this.loadChatDeferred();
  }
  scrollChat(d) { this.s.chatScroll = Math.max(0, this.s.chatScroll + d); }
  // 목록에서는 j/k 가 목록 줄을 고른다. 모달 안에서는 자동 목록이면 한 일, 줄기 머리줄이면 정할 것을 고르고 끝에서 멈춘다.
  // 그 밖의 모달에서는 대화를 넘긴다.
  move(d) {
    if (this.s.zoom) {
      const L = this.s.open ? null : this.curLine();
      if (this.autoOn()) this.s.autoPick = Math.max(0, Math.min(this.autoList().length - 1, this.s.autoPick + d));
      else if (L) {
        const ds = decisionsOf(L), i = this.linePick(L);
        if (i + d >= 0 && i + d < ds.length) { this.s.picks.set(L.key, ds[i + d].key); this.s.chatScroll = 0; }
      } else this.s.chatScroll = Math.max(0, this.s.chatScroll - d);
      return;
    }
    const n = this.list().rows.length;
    if (n) this.select(Math.max(0, Math.min(n - 1, this.s.sel + d)));
  }
  // Space: 줄기 머리줄에서 묶음을 접거나 편다. 머리줄은 고른 채로 남는다.
  toggleLine() {
    const k = this.foldKey();
    if (!k) return;
    if (!this.s.fold.delete(k)) this.s.fold.add(k);
    this.rows = null;
    const i = this.list().rows.findIndex((r) => r.key === k);
    if (i >= 0) { this.s.sel = i; this.s.selKey = k; }
  }
  edge(k) {
    if (k === "g" && !this.s.pendingG) { this.s.pendingG = true; return; }
    this.s.pendingG = false;
    if (this.s.zoom) { this.s.chatScroll = k === "G" ? 0 : Infinity; return; }
    const n = this.list().rows.length;
    if (n) this.select(k === "G" ? n - 1 : 0);
  }
  toggleZoom() { this.s.zoom = !this.s.zoom; this.s.autoZoom = false; this.s.chatScroll = 0; this.loadChat(); }
  // 자동 목록에서 연 카드면 자동 목록으로 돌아간다. 고른 줄과 고른 한 일은 그대로다.
  back() {
    if (!this.s.zoom && !this.s.open && this.s.stickyWarn) { this.s.stickyWarn = null; return; }
    const f = this.s.open?.fromAuto;
    this.s.zoom = f ? f.zoom : false; this.s.autoZoom = false; this.s.open = null; this.s.chatScroll = 0; this.loadChat();
  }
  openCur() {
    if (!this.cur()) return;
    if (this.autoOn() && this.s.zoom) return this.openAuto();
    this.s.zoom = true; this.s.chatScroll = 0; this.loadChat();
  }
  // 자동 목록의 Enter: 고른 한 일의 카드를 :open 처럼 크게 연다. 끝 카드도 연다. 목록에서 고른 줄은 자동 줄에 남는다.
  // 카드가 없는 일(q 체크아웃 pull)은 열지 않고 알림 줄에 까닭을 쓴다.
  openAuto() {
    const a = this.autoPicked();
    if (!a) return;
    if (!a.queue) { this.note("카드 없는 일이다 · q 체크아웃 pull 은 카드가 없다"); return; }
    const card = { machine: a.machine, queue: a.queue, id: a.id }, it = this.item(card);
    this.s.open = { key: keyOf(card), card, info: it, it, fromAuto: { zoom: this.s.zoom, did: a.did, scrolled: false } };
    this.s.zoom = true;
    this.s.chatScroll = 0;
    this.loadChat();
  }
  // e: 고른 카드의 본문·대화를 펼치거나 접는다. 카드마다 기억한다. 처음은 접혀 있고 첫 화면(briefLines)만 보인다.
  folded(cur = this.cur()) { return Boolean(cur?.card) && !this.s.unfolded.has(keyOf(cur.card)); }
  toggleFold() {
    const c = this.curCard();
    if (!c) return;
    const k = keyOf(c);
    if (!this.s.unfolded.delete(k)) this.s.unfolded.add(k);
    this.s.chatScroll = 0;
  }
  // 카드를 고른다. 목록에 있으면 그 줄로 가고, 없으면(1시간 지난 끝 카드) 목록 밖 카드로 잡는다. 모달은 openCur 가 연다.
  openCard(c) {
    const k = keyOf(c), i = this.list().rows.findIndex((x) => x.key === k);
    if (i >= 0) { this.select(i); return; }
    this.s.open = { key: k, card: { machine: c.machine, queue: c.queue, id: c.id }, info: this.item(c), it: this.item(c) };
    this.s.chatScroll = 0;
    this.loadChat();
  }

  // ----- 대화 -----
  loadChatDeferred() {
    if (!(this.chatDebounceMs > 0)) return this.loadChat();
    const cs = this.chatCards();
    if (cs.every((c) => this.chats.has(keyOf(c)))) return this.loadChat();
    clearTimeout(this.chatTimer);
    this.chatTimer = setTimeout(() => { this.chatTimer = null; this.loadChat(); this.draw(); }, this.chatDebounceMs);
  }
  loadChat(force = false) { clearTimeout(this.chatTimer); this.chatTimer = null; for (const c of this.chatCards()) this.loadChatOf(c, force); }
  loadChatOf(c, force = false) {
    const k = keyOf(c), old = this.chats.get(k);
    if (c.machine === this.ctx.self) {
      if (old && !force && now() - old.at < 10000) return;
      try { this.chats.set(k, { chat: this.ctx.chatLocal(c.queue, c.id), at: now() }); }
      catch (e) { this.chats.set(k, { error: firstLine(e.message ?? e), at: now() }); }
      this.markQueued(k);
      this.dirty();
      return;
    }
    if (old && (old.loading || (!force && now() - old.at < this.every * 1000))) return;
    this.chats.set(k, { ...(old ?? {}), loading: true, at: old?.at ?? 0 });
    this.dirty();
    this.ctx.chatRemote(c.machine, refOf(c)).then((r) => {
      this.chats.set(k, { chat: r.chat ?? old?.chat ?? null, error: r.error ?? null, at: now() });
      this.markQueued(k);
      this.dirty();
      this.draw();
    });
  }
  // 고른 카드의 머리. 1줄 「큐/번호 제목 전체」(길면 접는다), 아래 줄에 할 일·꼬리표·마감·PR·판정·진행 막대, 일꾼이 하는 중이면 「지금」 줄이다.
  //   내 차례: 「할 일: <키>로 <동사>」 줄과 꼬리표·마감·PR·판정·막대 줄. 질문 카드는 선택지가 대화에 있어 꼬리표뿐이면 그 줄을 뺀다.
  //   일꾼: 「할 일 없음 · 일꾼이 하는 중 N분 · 마감 · 막대」 줄과 「지금 HH:MM …」 줄.
  //   멈춤·기다림·끝: 「할 일 없음 · …」이나 「끝 · 시각」 줄. 멈춘 일꾼은 멈춘 때·종료 코드·화면 끝 줄을 더한다.
  headLines(cur, w) {
    if (!cur) return [];
    if (cur.head) return this.lineHead(cur.line, w);
    if (cur.qhead) return this.queueHead(cur.queue, w);
    const p = (c, s) => this.paint(c, s), f = this.ctx.fmt, dot = p(DIM, " · ");
    const m = this.d.model, t = m ? Date.parse(m.at) : now();
    const home = os.homedir();
    const line = (parts) => clip(parts.filter(Boolean).join(dot), w);
    const dueBits = (d) => (d == null ? [] : [p(d < t ? 31 : d - t <= SOON ? 33 : DIM, d >= t ? `${f.when(d, t)}까지 ${f.span(d - t)}` : `${f.when(d, t)} · ${f.span(t - d)} 지남`)]);
    const todo = (x) => `${p("1;33", "할 일:")} ${p(1, x.act)}`;
    const x = cur.x ?? null;
    if (!cur.card) {
      const c = cur.info ?? {};
      const out = [clip(`${p(DIM, c.address ?? "")} ${p(1, c.name ?? c.address ?? "")}`, w)];
      if (x?.act) out.push(clip(todo(x), w));
      out.push(line([p(x?.tag?.[0] ?? 31, x?.tag?.[1] ?? c.reason ?? c.status ?? ""), p(DIM, c.machine ?? "")]));
      return out;
    }
    const it = cur.it ?? this.item(cur.card) ?? {};
    const out = this.titleLines(cur, it, w);
    const plan = it.plan?.nodes?.length ? f.planLine(it.plan, (c, s) => this.paint(c, s)) : null;
    const due = x?.due ?? (it.due ? Date.parse(it.due) : null);
    const verdict = it.check?.verdict ?? null;
    const prText = it.pr ? prOf(it.pr) : null;
    const fmtFact = (s) => { const t = String(s).replace(home, "~"); return prText && t === prText ? p(DIM, this.link(it.pr, t)) : p(DIM, t); };
    if (x?.act) {
      out.push(clip(todo(x), w));
      const tag = x.tag ? [p(x.tag[0], x.tag[1])] : [];
      const facts = it.kind === "question" ? [...tag, ...dueBits(due)] : [...tag, ...dueBits(due), ...x.facts.filter(Boolean).map(fmtFact)];
      if (verdict && !facts.some((s) => strip(s).includes(verdict))) facts.push(p(DIM, `판정 ${verdict}`));
      if (plan) facts.push(plan);
      if (!(it.kind === "question" && facts.length <= 1)) out.push(line(facts));
      if (x.note) out.push(clip(p(x.note[0], x.note[1]), w));
      return out;
    }
    if (cur.group === 3) {
      const mins = it.since ? ` ${Math.max(0, Math.floor((t - it.since) / 60000))}분` : "";
      out.push(line([p(32, `할 일 없음 · ${x.none}${mins}`), ...dueBits(due), plan]));
      out.push(p(DIM, clip(it.now ? `지금 ${f.hm(it.now.at)} ${it.now.text ?? ""}` : "live" in it ? "지금 -" : "지금 모름 (그 기기 q 가 옛 판)", w)));
      return out;
    }
    if (x?.none) {
      out.push(line([p(DIM, `할 일 없음 · ${x.none}`), ...dueBits(due), plan]));
      if (x.ex) out.push(clip(`${p(x.err ? 31 : DIM, `${x.ex.at ? f.when(x.ex.at, t) : "?"} ${x.err ? "멈춤" : "끝남"} · ${codeOf(x.ex)}`)}${p(DIM, ` · > ${x.ex.last ?? "(화면 없음)"}`)}`, w));
      return out;
    }
    // 끝 카드와 목록 밖 카드(:open 으로 연 1시간 지난 끝 카드).
    const state = it.state === "done" ? `끝${it.mtime ? ` · ${f.when(it.mtime, t)}` : ""}` : STATE_LABEL[it.state] ?? it.state ?? "?";
    out.push(line([p(DIM, state), ...(it.state === "done" ? [] : dueBits(due)), prText ? p(DIM, this.link(it.pr, prText)) : null, verdict ? p(DIM, `판정 ${verdict}`) : null]));
    return out;
  }
  // 카드 판 제목 줄: 흐린 「큐/번호」와 굵은 제목 전체. 길면 접는다.
  titleLines(cur, it, w) {
    const p = (c, s) => this.paint(c, s);
    const ref = refOf(cur.card) + (cur.card.machine !== this.ctx.self ? ` · ${cur.card.machine}` : "");
    const tw = wrapText(it.title ?? "", Math.max(1, w - cols(ref) - 1), w);
    return [`${p(DIM, ref)} ${p(1, tw[0])}`, ...tw.slice(1).map((l) => p(1, l))];
  }
  // 카드 첫 화면(주인 결정 2026-12-10). 폰 한 화면(40칸)에 들게 다섯 가지만 쓴다. 줄은 w 칸에서 접고 자르지 않는다.
  //   제목 줄 · 결과의 첫 세 줄(요약) · 「▶」 주인이 할 일 하나 · CI·검토 한 줄 · 「e 본문·대화 펼치기」
  // 나머지(결과 본문·대화·「## 자동」 블록·점검 칸)는 e 로 펼친다.
  briefLines(cur, w) {
    const p = (c, s) => this.paint(c, s);
    const it = cur.it ?? this.item(cur.card) ?? {};
    return [...this.titleLines(cur, it, w), ...this.summaryLines(cur, it, w), ...this.actionLines(cur, it, w),
      ...wrapText(this.ciLine(it) ?? "", w).filter(Boolean).map((l) => p(DIM, l)), p(DIM, "e 본문·대화 펼치기")];
  }
  // 요약: 최신 결과의 첫 세 줄(q done 규칙)이다. 첫 줄은 굵다. 대화를 아직 못 읽은 결과 카드는 q ls 의 요약이다.
  // 결과가 없으면 스펙 「목적」을 세 줄까지 쓴다(넘치면 「…」). 그것도 없으면 제목 줄뿐이다.
  summaryLines(cur, it, w) {
    const p = (c, s) => this.paint(c, s);
    const three = (s) => String(s ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("|") && !l.startsWith("```")).slice(0, 3);
    const chat = this.chats.get(keyOf(cur.card))?.chat;
    const last = chat?.items?.findLast((x) => x.kind === "result");
    const sum = last ? three(last.text) : it.kind === "result" && it.summary ? [it.summary] : [];
    if (sum.length) return sum.flatMap((l, i) => wrapText(l, w).map((x) => (i ? x : p(1, x))));
    const ls = wrapText(three(chat?.purpose).join(" "), w).filter(Boolean);
    return ls.length > 3 ? [...ls.slice(0, 2), fit(`${ls[2]} ${ls.slice(3).join(" ")}`, w)] : ls;
  }
  // 주인이 할 일 하나. 질문 카드는 A·B 로 고를 질문(없으면 첫 질문)과 그 선택지, 예약한 카드는 「머지 예약됨 · PR · head7」,
  // 머지할 카드는 「m 머지 · PR #N」, 그 밖은 placeCards 의 할 일(act)이다. 할 일이 없으면 흐린 「할 일 없음 · …」이다.
  actionLines(cur, it, w) {
    const p = (c, s) => this.paint(c, s), x = cur.x ?? null, pr = it.pr ? prOf(it.pr) : null;
    const put = (text, code = "1;33") => wrapText(text, w - 2).map((l, i) => `${i ? "  " : p(code, "▶ ")}${p(1, l)}`);
    const qs = it.state === "inbox" && it.kind === "question" ? it.questions ?? [] : [];
    const q = qs.find((q) => q.options?.length) ?? qs[0];
    if (q) {
      const opt = (o) => `${o.key} ${[o.label, o.desc].filter(Boolean).join(" · ")}${o.rec ? " (추천)" : ""}${o.end ? " (끝)" : ""}`;
      return [...put(`질문: ${q.prompt || q.label || it.summary || ""}${qs.length > 1 ? ` · 질문 ${qs.length}개` : ""}`),
        ...(q.options?.length ? q.options.flatMap((o) => wrapText(opt(o), w - 2, w - 4).map((l, i) => `${i ? "    " : "  "}${l}`)) : [p(DIM, "  a로 답을 쓴다")])];
    }
    if (it.reserve) return put(`머지 예약됨 · ${pr ?? "PR ?"} · head ${String(it.reserve.head ?? "?").slice(0, 7)}`, "1;32");
    // 판정 중: 검토·러너·chief 봇이 판정한다. 주인이 할 일이 아니다.
    if (x?.judge) return put(`판정 중 · ${JUDGE_WHO[x.judge.stage] ?? x.judge.stage}${x.judge.mins != null ? ` ${x.judge.mins}분` : ""}`, "1;36");
    if (x?.act) {
      const act = /^m으로 /.test(x.act) ? `m ${x.act.slice(4)}${pr ? ` · ${pr}` : ""}` : x.act.replace(/^Enter로 (?:펼쳐 )?/, "e로 펼쳐 ");
      return put(`할 일: ${act}`);
    }
    const t = this.d.model ? Date.parse(this.d.model.at) : now(), f = this.ctx.fmt;
    if (x?.none) {
      const mins = cur.group === 3 && it.since ? ` ${Math.max(0, Math.floor((t - it.since) / 60000))}분` : "";
      return wrapText(`할 일 없음 · ${x.none}${mins}`, w).map((l) => p(cur.group === 3 ? 32 : DIM, l));
    }
    // 끝 카드와 목록 밖 카드(:open·자동 목록에서 연 카드).
    const state = it.state === "done" ? `끝${it.mtime ? ` · ${f.when(it.mtime, t)}` : ""}` : STATE_LABEL[it.state] ?? it.state ?? "";
    return wrapText([state, pr].filter(Boolean).join(" · "), w).filter(Boolean).map((l) => p(DIM, l));
  }
  // CI·검토 한 줄: 「CI 초록 · 검토 주의 0」·「CI 도는 중 3분」·「CI 실패 · 검토 주의 2」. PR 도 결과도 없는 카드는 null 이다.
  // 검토 칸은 검토가 돈 카드만 쓴다. 판정이 있으면 판정한 이와 메모 앞부분(「chief 확인함 · 증거 있음…」), 예약한 카드는 판정 대신 「예약」이다.
  ciLine(it) {
    const result = it.kind !== "question" && (it.result_hash != null || it.kind === "result");
    if (!it.pr && !result) return null;
    const t = this.d.model ? Date.parse(this.d.model.at) : now(), ci = it.ci ?? null;
    const state = !it.pr ? "PR 없음" : !ci ? "CI 아직 못 읽음" : !ci.total ? "CI 없음"
      : ci.state === "pending" ? (ciStale(ci, t) ? "CI 오래 걸림" : `CI 도는 중${ciTail(ci, t).replace(/^CI/, "")}`) : ci.state === "failure" ? "CI 실패" : "CI 초록";
    const review = it.caution ? (/^검토/.test(it.caution) ? it.caution : `검토 ${it.caution}`) : it.review != null ? "검토 주의 0" : null;
    return [state, review, it.reserve ? "예약" : verdictText(it.check)].filter(Boolean).join(" · ");
  }
  // 점검 카드: 고른 줄이 「나에게」 결과 카드이고 판이 39칸(40칸 창) 이상이면 chief 카드 꼴의 점검·판정 칸 줄이다. 아니면 빈 배열이다.
  // 카드 폭은 판 폭을 따르고 54칸을 넘지 않는다.
  checkLines(cur, w) {
    if (!cur?.card || cur.head || cur.qhead || w < CARD_MIN) return [];
    const it = cur.it ?? this.item(cur.card);
    if (!it || it.state !== "inbox" || it.kind === "question" || it.result_hash == null) return [];
    const t = this.d.model ? Date.parse(this.d.model.at) : now();
    return chiefCard(checkCardOf(it, cur.x ?? null, t), Math.min(CARD_W, w));
  }
  // 대화 줄. body 는 대화(위로 넘긴다), pin 은 입력줄 위에 붙는 「보낼 말」 묶음이다. pin 은 [묶음 머리], [말 머리줄, 본문…] 덩이들이다.
  // 항목마다 머리줄 「이름 · 시각」(질문 노랑, 결과 초록, 나머지 흐림)과 들이지 않은 본문이고, 항목 사이는 빈 줄이다.
  // 실행 줄(일꾼 시작·도구 N번)은 숨긴다. 일어난 일(PR 올림)은 흐린 한 줄이다.
  // 대화가 아직 없는 카드는 스펙 「목적」(chat.purpose)을 첫 「나」 말로 보인다. 일꾼이 받은 일이 무엇인지 그것으로 안다.
  // 이 줄들은 e 로 펼친 카드에만 쓴다(rightPane). 결과는 다 쓰고, 지난 결과는 머리줄에 「지난 결과」가 붙는다.
  chatLines(cur, w) {
    const p = (c, s) => this.paint(c, s);
    const words = (ls) => ({ body: ls.flatMap((l) => wrapText(l, w)), pin: [] });
    if (!cur) return words(["고른 카드 없음"]);
    if (cur.qhead) return words([]);
    if (!cur.card) {
      const c = cur.info ?? {};
      if (c.address) return words([`term read ${c.address}`, `cwd ${String(c.cwd ?? "-").replace(os.homedir(), "~")}`, ...(c.parent ? [`부모 ${c.parent}`] : [])]);
      return words([`${c.queue ?? ""} ${c.title ?? ""}`]);
    }
    const got = this.chats.get(keyOf(cur.card));
    if (!got || (!got.chat && got.loading)) return words(["대화를 읽는 중…"]);
    if (!got.chat) return words([`대화를 읽지 못했다 · ${got.error ?? "카드 없음"}`]);
    const c = got.chat, hm = this.ctx.fmt.hm;
    const last = c.items.findLastIndex((x) => x.kind === "result");
    const body = (text, opts) => this.blockLines(text, w, opts);
    const blocks = [];
    const hasMsg = c.items.some((x) => !HIDDEN.has(x.kind) && x.kind !== "event");
    const specImgs = this.resolveImages("", cur.card.machine, c.spec_images ?? []);
    if (!hasMsg && c.purpose) {
      const b = [this.chatHead("스펙 「목적」", "나", DIM, {}), ...wrapText(c.purpose, w)];
      if (c.spec_diagram) b.push("", ...body(c.spec_diagram).lines.map(unindent));
      if (specImgs.length) b.push(this.imageRow(specImgs, w));
      blocks.push(b);
    } else if (c.spec_diagram || specImgs.length) {
      const b = [this.chatHead("TO-BE", "스펙", DIM, {})];
      if (c.spec_diagram) b.push(...body(c.spec_diagram).lines.map(unindent));
      if (specImgs.length) b.push(this.imageRow(specImgs, w));
      blocks.push(b);
    }
    // 자동 목록에서 연 카드는 「## 자동」 블록을 한 일·까닭·보낸 말로 펼친다. 고른 한 일과 같은 블록(없으면 마지막 블록)이 보이게 넘긴다(rightPane).
    const fromAuto = cur === this.s.open ? this.s.open?.fromAuto : null;
    const autos = fromAuto ? c.items.filter((x) => x.kind === "event" && x.auto) : [];
    const aim = autos.findLast((x) => x.auto.did === fromAuto?.did) ?? autos.at(-1);
    let aimAt = null;
    // 이 관제판이 보낸 답이 대화에 나오면 그 말 머리줄에 받음·읽음을 붙이고, 입력줄 위 보낸 답 줄에서는 뺀다(rightPane 의 inChat).
    // 같은 답은 보낸 시각 1분 전 이후의 첫 답 항목이다. 쌓였다 넘긴 말은 같은 사람 말끼리 빈 줄로 이어 한 답이 된다.
    const sentOf = new Map(), shown = new Set();
    const said = (x) => { const t = String(x.text ?? "").trim(); return [t, ...t.split(/\n\s*\n/).map((s) => s.trim())]; };
    const answers = c.items.filter((x) => x.kind === "answer" && !x.direct);
    for (const e of this.sends) {
      if (e.key !== keyOf(cur.card) || e.status !== "got" || queuedHas(c, e)) continue;
      const hit = (x) => x.at >= e.at - 60000 && said(x).includes(e.text.trim());
      const x = answers.find((x) => !sentOf.has(x) && hit(x)) ?? answers.find(hit);
      if (x) { sentOf.set(x, e); shown.add(e); }
    }
    c.items.forEach((x, i) => {
      if (HIDDEN.has(x.kind)) return;
      if (x.kind === "event" && fromAuto && x.auto) {
        if (x === aim) aimAt = blocks.length;
        const row = (lab, val) => (val ? wrapText(val, w - 8).map((l, k) => (k ? " ".repeat(8) : p(DIM, pad(lab, 8))) + l) : []);
        blocks.push([clip(`${p("1;36", "⟳ 자동")}${p(DIM, ` · ${hm(x.at)} · 러너가 묻지 않고 했다 · 관제판 자동 목록에서 왔다`)}`, w),
          ...row("한 일", x.auto.did), ...row("까닭", x.auto.because), ...row("보낸 말", x.auto.said)]);
        return;
      }
      if (x.kind === "event") { blocks.push([p(DIM, clip(`┄ ${x.text} · ${hm(x.at)}`, w))]); return; }
      const name = whoOf(x), code = (WHO[x.kind] ?? [x.kind, DIM])[1];
      const imgs = ["question", "result", "bot", "say"].includes(x.kind) ? this.resolveImages(x.text, cur.card.machine, x.images ?? []) : [];
      if (x.kind !== "result") {
        const e = sentOf.get(x), tail = e ? this.receipt(e) : null;
        blocks.push([this.chatHead(hm(x.at), name, code, { tail: tail && [tail.text, tail.color] }), ...body(x.text).lines.map(unindent), ...(imgs.length ? [this.imageRow(imgs, w)] : [])]);
        return;
      }
      const past = i !== last ? [["지난 결과", DIM]] : [];
      blocks.push([this.chatHead(hm(x.at), name, code, { extra: past }), ...body(x.text, { strong: true }).lines.map(unindent), ...(imgs.length ? [this.imageRow(imgs, w)] : [])]);
    });
    if (got.error) blocks.push(wrapText(`(다시 읽지 못했다 · ${got.error})`, w));
    const out = [];
    let autoLine = null;
    blocks.forEach((b, k) => { if (k) out.push(""); if (k === aimAt) autoLine = out.length; out.push(...b); });
    // 보낼 말: 일꾼이 도는 중에 보낸 말은 쌓였다가 그 실행이 끝난 뒤 tick 이 넘긴다(readAt 주석). 넘기면 답 항목으로 시각 자리에 간다.
    const queued = c.queued ?? [], pin = [];
    if (queued.length) {
      const lab = `┄ 보낼 말 ${queued.length} · 일꾼이 지금 실행을 마치면 넘긴다 `;
      pin.push([p(33, clip(lab + "┄".repeat(Math.max(0, w - cols(lab))), w))]);
      for (const s of queued) pin.push([this.chatHead(hm(s.at), whoOf(s), WHO.answer[1], { extra: [["대기", 33]] }), ...body(s.text).lines.map(unindent)]);
    }
    return { body: out, pin, autoLine, inChat: shown };
  }
  // ----- 줄기 판 -----
  // 줄기 머리 3줄: 토픽(「<토픽> · 큐 카드 N장 · 묶은 까늭」), 「할 일: 정할 것 N」, 무리별 수와 열린 카드의 PR.
  lineHead(L, w) {
    const p = (c, s) => this.paint(c, s), ds = decisionsOf(L);
    const where = L.machine !== this.ctx.self ? ` · ${L.machine}` : "";
    const groups = GROUPS.map((g, i) => [g, L.members.filter((m) => m.group === i).length]).filter(([, n]) => n).map(([g, n]) => p(g.color, `${g.name} ${n}`));
    const prs = [...new Set(L.members.filter((m) => m.it?.state !== "done" && m.it?.pr).map((m) => prOf(m.it.pr)))].map((s) => p(DIM, s));
    return [
      clip(`${p(1, L.topic)}${p(DIM, ` · ${L.queue} 카드 ${lineCounts(L).count}장${where} · ${L.byTopic ? "같은 「줄기:」 줄로 묶었다" : `줄기 ${L.name} · 선행·찾은 곳 줄로 이었다`}`)}`, w),
      clip(`${p("1;33", "할 일:")} ${p(1, `정할 것 ${ds.length}`)}`, w),
      clip([...groups, ...prs].join(p(DIM, " · ")), w),
    ];
  }
  // 줄기 그림. 카드마다 한 줄이고 깊이만큼 들여 쓴다. 위 카드와는 선으로 잇는다: 선행은 굵은 선 ━, 찾은 곳은 가는 선 ─ 다.
  // 더 위가 없는 카드부터 번호 순으로 내려가고, 먼저 닿은 위 카드 아래에 둔다. 위 카드가 둘 이상이면 나머지 번호를 줄 끝에 「← 150·160」으로 적는다.
  // 점 색은 목록과 같다. 내 차례 카드는 뒤에 꼬리표(결과·질문…), 나머지는 무리 이름이다. 목록 밖 끝 카드는 흐린 「● 100 끝」이다.
  lineGraph(L, w) {
    const p = (c, s) => this.paint(c, s);
    const rowOf = new Map(L.members.map((m) => [id3(m.card.id), m]));
    const kids = (id) => L.ids.filter((c) => L.up.get(c).has(id));
    const parent = new Map(), seen = new Set(), tops = [];
    const visit = (id) => { seen.add(id); for (const c of kids(id)) if (!seen.has(c)) { parent.set(c, id); visit(c); } };
    for (const id of [...L.roots, ...L.ids]) if (!seen.has(id)) { tops.push(id); visit(id); }
    const label = (id) => {
      const r = rowOf.get(id);
      if (!r) return p(DIM, `● ${id} 끝`);
      const g = GROUPS[r.group], tag = (r.group === 1 || r.group === 2) && r.x?.tag ? r.x.tag : [g.color, g.name];
      return `${p(g.color, "●")} ${p(r.group === 5 ? DIM : 1, id)} ${p(tag[0], tag[1])}`;
    };
    const out = [];
    const draw = (id, lead, last, depth) => {
      const heavy = depth > 0 && L.up.get(id).get(parent.get(id));
      const elbow = depth === 0 ? "" : heavy ? p(0, last ? "┕━━ " : "┝━━ ") : p(DIM, last ? "└── " : "├── ");
      const more = [...L.up.get(id).keys()].filter((x) => x !== parent.get(id)).sort(byNum);
      out.push(clip(`${p(DIM, lead)}${elbow}${label(id)}${more.length ? p(DIM, `  ← ${more.join("·")}`) : ""}`, w));
      const ks = kids(id).filter((c) => parent.get(c) === id);
      ks.forEach((c, i) => draw(c, depth ? lead + (last ? "    " : "│   ") : "", i === ks.length - 1, depth + 1));
    };
    for (const id of tops) draw(id, "", true, 0);
    out.push(p(DIM, clip("━ 선행 · 끝나야 시작한다   ─ 찾은 곳 · 이 카드에서 나온 제안", w)));
    return out;
  }
  // 정할 것 표. 내 차례 카드마다 「번호  위 카드 → 이 카드  할 일」 한 줄과 그 아래 흐린 꼬리표·facts 줄이다. 고른 줄은 「▸」다.
  lineTable(L, w) {
    const p = (c, s) => this.paint(c, s), ds = decisionsOf(L), pick = this.linePick(L), home = os.homedir();
    if (!ds.length) return [p(DIM, "정할 것 없음")];
    const out = [p("1;33", `정할 것 ${ds.length}`)];
    ds.forEach((r, i) => {
      const id = id3(r.card.id), ups = [...L.up.get(id).keys()].sort(byNum), on = i === pick;
      out.push(clip(`${on ? p("1;33", "▸") : " "}${on ? p(1, String(i + 1)) : i + 1}  ${ups.length ? `${ups.join("·")} → ${id}` : id}  ${p(1, r.x?.act ?? "")}`, w));
      const facts = [r.x?.tag?.[1], ...(r.x?.facts ?? [])].filter(Boolean).map((s) => String(s).replace(home, "~"));
      if (facts.length) out.push(p(DIM, clip(`    ${facts.join(" · ")}`, w)));
    });
    return out;
  }
  // 기다리는 것 한 줄: 묶음의 일꾼·기다림 카드 번호와 지금 상태 글(placeCards 의 none).
  lineWaits(L, w) {
    const p = (c, s) => this.paint(c, s), ws = L.members.filter((m) => m.group === 3 || m.group === 4);
    if (!ws.length) return clip(p(DIM, "기다리는 것 없음"), w);
    return clip(`${p(DIM, "기다리는 것")}  ${ws.map((m) => `${p(GROUPS[m.group].color, "●")} ${m.card.id} ${m.x?.none ?? ""}`).join("  ")}`, w);
  }
  // 줄기 대화에서 펼칠 카드: 고른 정할 것의 카드와 그 위 카드.
  lineFocus(L) {
    const r = decisionsOf(L)[this.linePick(L)];
    if (!r) return [];
    const id = id3(r.card.id);
    return [...L.up.get(id).keys(), id].sort(byNum);
  }
  // 줄기 머리줄을 골랐을 때 대화 위에 놓는 줄: 머리 3줄, 그림, 정할 것, 기다리는 것, 줄기 대화 구분선.
  lineTop(L, w) {
    const p = (c, s) => this.paint(c, s), focus = this.lineFocus(L);
    const lab = ` 줄기 대화 · ${lineCards(L).length}장의 말을 시각 순서로${focus.length ? ` · ${focus.join("·")} 펼침` : ""} `;
    return [...this.lineHead(L, w), "", ...this.lineGraph(L, w), "", ...this.lineTable(L, w), "", this.lineWaits(L, w), "",
      p(DIM, clip(`──${lab}${"─".repeat(Math.max(0, w - 2 - cols(lab)))}`, w))];
  }
  // 줄기 대화: 묶음 카드와 그림의 끝 카드의 q chat 항목을 시각 순서로 섞는다. 실행 줄(run·tools·done)은 숨긴다.
  // 줄 머리는 「HH:MM 번호 누구」다. 펼칠 카드(lineFocus)의 말은 3줄까지, 나머지는 흐린 한 줄이다.
  lineChat(L, w) {
    const p = (c, s) => this.paint(c, s), hm = this.ctx.fmt.hm, focus = new Set(this.lineFocus(L)), cards = lineCards(L);
    const all = [], bad = [];
    let loading = false;
    // 선택지만 고른 답은 말이 비어 있다. 그 앞 질문에서 고른 것(「진행: A」)을 말로 쓴다.
    for (const c of cards) {
      const got = this.chats.get(keyOf(c)), id = id3(c.id);
      if (!got?.chat) { if (!got || got.loading) loading = true; else bad.push(`${id} 대화를 읽지 못했다 · ${got.error ?? "카드 없음"}`); continue; }
      let picks = null;
      for (const x of got.chat.items ?? []) {
        if (x.kind === "question") picks = x.picks;
        if (HIDDEN.has(x.kind)) continue;
        const said = x.kind === "answer" && !String(x.text ?? "").trim() && picks ? Object.entries(picks).map(([k, v]) => `${k}: ${v}`).join(", ") : null;
        all.push({ id, x: said ? { ...x, text: said } : x });
      }
    }
    all.sort((a, b) => a.x.at - b.x.at || byNum(a.id, b.id));
    const iw = Math.max(3, ...cards.map((c) => cols(id3(c.id)))), hw = 5 + 1 + iw + 1 + 4 + 1;
    const one = (s) => String(s ?? "").split("\n").map((l) => l.trim().replace(/^#+\s+/, "")).filter(Boolean).join(" ");
    const out = bad.map((s) => p(DIM, clip(`(${s})`, w)));
    for (const { id, x } of all) {
      const [who, code] = x.kind === "event" ? ["기록", DIM] : [whoOf(x), (WHO[x.kind] ?? [x.kind, DIM])[1]];
      const text = one(x.text);
      if (!focus.has(id)) { out.push(p(DIM, clip(`${hm(x.at)} ${pad(id, iw)} ${pad(who, 4)} ${text}`, w))); continue; }
      const ls = wrapText(text, Math.max(1, w - hw));
      const body = ls.length > 3 ? [...ls.slice(0, 2), fit(`${ls[2]} ${ls.slice(3).join(" ")}`, Math.max(1, w - hw))] : ls;
      body.forEach((l, i) => out.push(clip(i ? `${" ".repeat(hw)}${l}` : `${p(DIM, hm(x.at))} ${p(1, pad(id, iw))} ${p(code, pad(who, 4))} ${l}`, w)));
    }
    if (!all.length) out.push(p(DIM, loading ? "대화를 읽는 중…" : "대화 없음"));
    return out;
  }
  // 항목 머리줄: 색 이름, 흐린 「· 시각」, 받음·읽음 표시, 「 · 덧말」.
  chatHead(hm, name, code, { extra = [], tail = null }) {
    const p = (c, s) => this.paint(c, s);
    return `${p(code, name)} ${p(DIM, `· ${hm}`)}${tail ? ` ${p(tail[1], tail[0])}` : ""}${extra.map(([t, c]) => `${p(DIM, " · ")}${p(c, t)}`).join("")}`;
  }
  // 블록 글을 판 줄로 바꾼다. 본문은 두 칸 들여 쓴다(대화 칸은 unindent 로 뗀다).
  // 「라벨: 값」은 값 열을 맞추고(라벨은 굵게), 「1) … 2) …」는 번호마다 줄을 나눈다. 「- [x]」는 초록 ✓, 「- [ ]」는 빨간 □ 다.
  // 이어진 줄은 값 열·목록 머리·번호 머리만큼 들여 쓴다. strong 이면 첫 줄이 굵다(결과 요약).
  resolveImages(text, machine, pre = []) {
    const seen = new Set(), out = [];
    const add = (raw) => {
      const p0 = typeof raw === "string" ? raw : raw?.path;
      if (!p0) return;
      const abs = String(p0).replace(/^~(?=\/)/, os.homedir());
      if (seen.has(abs)) return;
      const isLocal = machine === this.ctx.self;
      if (isLocal && !fs.existsSync(abs)) return;
      seen.add(abs);
      out.push({ path: abs, raw: p0, name: path.basename(abs), remote: !isLocal });
    };
    for (const x of pre) add(x);
    for (const p0 of imagePathsIn(text)) add(p0);
    return out;
  }
  imageRow(imgs, w) {
    const p = (c, s) => this.paint(c, s);
    const names = imgs.map((im) => (im.remote ? im.name : this.link(`file://${encodeURI(im.path)}`, im.name)));
    const hint = imgs.some((im) => !im.remote) ? " · i 열기" : " · 다른 기기 경로";
    return clip(`${p(36, "그림")}  ${names.join(p(DIM, " · "))}${p(DIM, hint)}`, w);
  }
  cardImages(cur = this.cur()) {
    if (!cur?.card) return [];
    const got = this.chats.get(keyOf(cur.card))?.chat;
    if (!got) return [];
    const machine = cur.card.machine, seen = new Set(), out = [];
    const pushAll = (arr) => { for (const im of arr) if (!seen.has(im.path)) { seen.add(im.path); out.push(im); } };
    pushAll(this.resolveImages("", machine, got.spec_images ?? []));
    for (const x of got.items ?? []) {
      if (!["question", "result", "bot", "say"].includes(x.kind)) continue;
      pushAll(this.resolveImages(x.text, machine, x.images ?? []));
    }
    return out;
  }
  async openImages(c = this.curCard()) {
    if (!c) return;
    if (c.machine === this.ctx.self && !this.chats.get(keyOf(c))?.chat) this.loadChatOf(c, true);
    const cur = this.curCard() && keyOf(c) === keyOf(this.curCard()) ? this.cur() : { card: c };
    const imgs = this.cardImages(cur);
    if (!imgs.length) { this.note(`${refOf(c)} 열 그림이 없다`, "error"); return; }
    const local = imgs.filter((x) => !x.remote).map((x) => x.path);
    if (!local.length) {
      this.note(`다른 기기 그림 · ${c.machine}: ${imgs.map((x) => x.raw).join(", ")}`);
      return;
    }
    if (!this.ctx.openFile) { this.note(local.join(" · ")); return; }
    const r = await this.ctx.openFile(local);
    if (r?.code === 0) this.note(`그림 ${local.length}장 열었다 · ${local.map((p0) => path.basename(p0)).join(", ")}`);
    else this.note(`그림을 못 열었다 · ${firstLine(r?.err) || local[0]}`, "error");
    this.draw();
  }
  blockLines(text, w, { strong = false } = {}) {
    const p = (c, s) => this.paint(c, s), out = [];
    // indent 칸 들여 head(칠한 머리) 뒤에 글을 쓰고, 이어진 줄은 hang 칸에서 시작한다.
    const put = (indent, hang, s, code = 0, head = "") => wrapText(s, w - indent - cols(head), w - hang)
      .forEach((l, i) => out.push(i ? " ".repeat(hang) + p(code, l) : " ".repeat(indent) + head + p(code, l)));
    // 줄마다 속한 라벨(under)과 코드 펜스(```·~~~) 상태를 함께 읽는다. 펜스 안 줄은 공백·선 정렬을 보존한다.
    let under = null, fence = null;
    const rows = [];
    for (const raw of String(text ?? "").split("\n")) {
      const fm = raw.match(/^\s*(`{3,}|~{3,})/);
      if (fm && (!fence || fm[1][0] === fence)) { fence = fence ? null : fm[1][0]; continue; }
      if (fence) { rows.push({ raw, code: true, s: "", lead: 0, lab: null, under, check: false }); continue; }
      if (!raw.trim()) continue;
      const s = raw.trimStart(), lead = raw.length - s.length, lab = lead ? null : labelOf(s);
      if (lab) under = lab.lab;
      else if (!lead && !/^(- |\d+\) )/.test(s)) under = null;
      rows.push({ s, lead, lab, under: lab ? null : under, check: CHECK.test(s), code: false });
    }
    // 완료 조건 수: 「완료 조건:」 라벨이 있으면 그 아래 「- [x]」만, 없으면 모든 「- [x]」를 센다.
    const hasDone = rows.some((r) => r.lab?.lab === "완료 조건");
    const checks = rows.filter((r) => r.check && (!hasDone || r.under === "완료 조건"));
    const done = checks.filter((r) => CHECKED.test(r.s)).length, total = checks.length;
    const lw = Math.max(0, ...rows.map((r) => cols(r.lab?.lab ?? "")));
    const vc = 2 + lw + 2, narrow = w - vc < 16;
    const pre = (lab) => `  ${p(1, lab)}${" ".repeat(narrow ? 1 : Math.max(2, lw - cols(lab) + 2))}`;
    const count = () => pre("완료 조건") + p(done === total ? 32 : 33, `✓ ${done}/${total}`);
    rows.forEach((r, i) => {
      const { s, lead, lab, check, code } = r;
      if (code) { out.push(`  ${clip(r.raw.replace(/\t/g, "  "), Math.max(1, w - 2))}`); return; }
      const base = r.under === "완료 조건" ? 4 : 2;
      const num = s.match(/^\d+\) /)?.[0].length ?? 0;
      if (check) {
        const ok = CHECKED.test(s);
        put(base + lead, base + lead + 2, s.slice(6), 0, p(ok ? 32 : 31, ok ? "✓ " : "□ "));
      } else if (s.startsWith("- ")) put(base + lead, base + lead + 2, s.slice(2), 0, p(DIM, "- "));
      else if (/^#{1,6} /.test(s)) put(base + lead, base + lead, s.replace(/^#+ /, ""), 1);
      else if (lab && lab.lab === "완료 조건" && !lab.val && total) out.push(count());
      else if (lab && narrow) put(0, 4, lab.val, 0, pre(lab.lab));
      else if (lab) {
        const items = /^\d+\) /.test(lab.val) ? lab.val.split(/ (?=\d+\) )/) : [lab.val];
        items.forEach((it, k) => put(k ? vc : 0, vc + (it.match(/^\d+\) /)?.[0].length ?? 0), it, 0, k ? "" : pre(lab.lab)));
      } else put(base + lead, base + lead + num, s, i === 0 && strong ? 1 : 0);
    });
    return { lines: out };
  }

  // ----- 답 -----
  questionsOf(c) { const it = this.item(c); return it?.state === "inbox" && it.kind === "question" ? it.questions ?? [] : []; }
  qname(qs, j) { return qs[j].label || (qs.length === 1 ? "답" : `질문 ${j + 1}`); }
  targetForWrite() {
    if (this.s.lineTo) { const L = this.lineByKey(this.s.lineTo); return L ? this.lineTo(L, this.s.input).card : null; }
    return this.s.target;
  }
  multiQuestion() { return this.s.mode === "write" && this.questionsOf(this.targetForWrite()).length > 1; }
  nextQuestion() {
    if (this.s.mode !== "write") return null;
    const c = this.targetForWrite();
    if (!c) return null;
    const qs = this.questionsOf(c);
    const lines = this.s.input.split("\n");
    const j = qs.findIndex((_, k) => qs[k].options.length && !lines.some((l) => l.startsWith(`- ${this.qname(qs, k)}:`)));
    return j < 0 ? null : { j, q: qs[j], name: this.qname(qs, j) };
  }
  canPick(k) {
    const n = this.nextQuestion();
    return Boolean(n && (this.s.input === "" || this.s.input.endsWith("\n")) && n.q.options.some((o) => o.key === k));
  }
  pick(k) {
    const n = this.nextQuestion(), o = n.q.options.find((x) => x.key === k);
    this.s.input += `- ${n.name}: ${o.key} · ${o.label}`;
    if (!o.end && this.nextQuestion()) this.s.input += "\n";
    this.s.cursor = [...this.s.input].length;
  }
  stepQuestion(dir) {
    const c = this.targetForWrite();
    const qs = this.questionsOf(c);
    if (qs.length < 2) return;
    const lines = this.s.input.split("\n");
    // 현재 커서가 놓인 줄 번호와 질문별 줄 위치
    const chs = [...this.s.input], at = Math.max(0, Math.min(chs.length, this.s.cursor ?? chs.length));
    let curLine = 0;
    for (let i = 0; i < at; i++) if (chs[i] === "\n") curLine++;
    const lineEnds = [];
    let acc = 0;
    for (const l of lines) { lineEnds.push(acc + [...l].length); acc += [...l].length + 1; }
    const stops = qs.map((_, k) => {
      const idx = lines.findIndex((l) => l.startsWith(`- ${this.qname(qs, k)}:`));
      return idx >= 0 ? lineEnds[idx] : null;
    });
    let curStop = stops.findIndex((_, k) => lines[curLine]?.startsWith(`- ${this.qname(qs, k)}:`));
    if (curStop < 0) {
      const unans = stops.findIndex((s) => s == null);
      curStop = unans >= 0 ? unans : (dir > 0 ? -1 : qs.length);
    }
    const next = (curStop + dir + qs.length) % qs.length;
    if (stops[next] != null) { this.s.cursor = stops[next]; return; }
    if (this.s.input && !this.s.input.endsWith("\n")) this.s.input += "\n";
    this.s.cursor = [...this.s.input].length;
  }
  // 보기 모드의 A·B: 고른 질문 카드의 첫 질문 선택지다. 누르면 쓰기 모드로 가서 입력줄에 「- 이름: A · 선택지」를 채운다. 보내기는 Enter 다.
  quickQuestion() {
    const c = this.curCard();
    return (c ? this.questionsOf(c) : []).find((q) => q.options?.length) ?? null;
  }
  canQuick(k) { return Boolean(this.quickQuestion()?.options.some((o) => o.key === k)); }
  quickPick(k) {
    this.answer(this.curCard(), { prefill: false });
    if (this.canPick(k)) this.pick(k);
  }
  setInput(text, cursor = null) {
    const chs = [...String(text ?? "")];
    this.s.input = chs.join("");
    this.s.cursor = cursor == null ? chs.length : Math.max(0, Math.min(chs.length, cursor));
  }
  answer(c, { prefill = true } = {}) {
    if (!c) return;
    clearTimeout(this.chatTimer); this.chatTimer = null;
    this.s.target = c;
    this.s.lineTo = null;
    this.s.botPrefilled = false;
    let init = "";
    if (prefill) {
      const picks = this.item(c)?.note?.picks;
      const qs = this.questionsOf(c);
      if (picks && qs.length) {
        const lines = [];
        qs.forEach((q, k) => {
          const want = picks[q.label] ?? (qs.length === 1 ? picks[""] : null);
          const o = want ? q.options.find((x) => x.key === want && !x.end) : null;
          if (o) lines.push(`- ${this.qname(qs, k)}: ${o.key} · ${o.label}`);
        });
        if (lines.length) {
          init = lines.join("\n") + (lines.length < qs.length ? "\n" : "");
          this.s.botPrefilled = true;
        }
      }
    }
    this.setInput(init);
    this.s.mode = "write";
    if (!this.s.zoom) { this.s.zoom = true; this.s.autoZoom = true; }
    this.loadChat();
  }
  // 줄기 머리줄의 a. 받는 카드는 보낼 때 lineTo 가 정한다(고른 정할 것의 카드, 말 앞 「NNN:」이면 그 카드).
  answerLine() {
    const L = this.curLine();
    if (!L) return;
    clearTimeout(this.chatTimer); this.chatTimer = null;
    this.s.target = null;
    this.s.lineTo = L.key;
    this.s.botPrefilled = false;
    this.setInput("");
    this.s.mode = "write";
    if (!this.s.zoom) { this.s.zoom = true; this.s.autoZoom = true; }
    this.loadChat();
  }
  type(text) {
    if (this.s.mode === "palette") this.s.pal = 0;
    const chs = [...this.s.input], add = [...String(text ?? "")];
    const at = Math.max(0, Math.min(chs.length, this.s.cursor ?? chs.length));
    chs.splice(at, 0, ...add);
    this.s.input = chs.join("");
    this.s.cursor = at + add.length;
  }
  clearInput() { this.setInput(""); this.s.botPrefilled = false; if (this.s.mode === "palette") this.s.pal = 0; }
  editKey(name) {
    const chs = [...this.s.input];
    let at = Math.max(0, Math.min(chs.length, this.s.cursor ?? chs.length));
    const bumpPal = () => { if (this.s.mode === "palette") this.s.pal = 0; };
    if (name === "backspace") {
      if (!at) return;
      chs.splice(at - 1, 1);
      this.s.input = chs.join(""); this.s.cursor = at - 1; bumpPal();
    } else if (name === "delete") {
      if (at >= chs.length) return;
      chs.splice(at, 1);
      this.s.input = chs.join(""); bumpPal();
    } else if (name === "left") { this.s.cursor = Math.max(0, at - 1); }
    else if (name === "right") { this.s.cursor = Math.min(chs.length, at + 1); }
    else if (name === "home" || name === "ctrl+a") {
      this.s.cursor = chs.lastIndexOf("\n", at - 1) + 1;
    } else if (name === "end" || name === "ctrl+e") {
      const nl = chs.indexOf("\n", at);
      this.s.cursor = nl < 0 ? chs.length : nl;
    } else if (name === "ctrl+left") {
      while (at > 0 && /\s/.test(chs[at - 1])) at--;
      while (at > 0 && /\S/.test(chs[at - 1])) at--;
      this.s.cursor = at;
    } else if (name === "ctrl+right") {
      while (at < chs.length && /\s/.test(chs[at])) at++;
      while (at < chs.length && /\S/.test(chs[at])) at++;
      this.s.cursor = at;
    } else if (name === "ctrl+w") {
      let from = at;
      while (from > 0 && chs[from - 1] !== "\n" && /\s/.test(chs[from - 1])) from--;
      while (from > 0 && chs[from - 1] !== "\n" && /\S/.test(chs[from - 1])) from--;
      if (from === at && at > 0 && chs[at - 1] === "\n") from--;
      chs.splice(from, at - from);
      this.s.input = chs.join(""); this.s.cursor = from; bumpPal();
    } else if (name === "ctrl+k") {
      const nl = chs.indexOf("\n", at), to = nl < 0 ? chs.length : nl;
      if (to > at) { chs.splice(at, to - at); this.s.input = chs.join(""); bumpPal(); }
    }
  }
  // 고른 선택지에 「(끝)」이 있으면 q ok 로 보낸다. 쓴 글은 바꾸지 않는다.
  endPicked(c, text) {
    if (!c) return false;
    const qs = this.questionsOf(c);
    return String(text ?? "").split("\n").some((l) => qs.some((q, k) => {
      const head = `- ${this.qname(qs, k)}: `;
      return l.startsWith(head) && q.options.some((o) => o.end && new RegExp(`^${o.key}\\b`).test(l.slice(head.length)));
    }));
  }
  // 줄기에서 보내기: 받는 카드 하나에 q say 한 번이다. 줄기 밖 번호면 보내지 않고 쓴 글을 둔 채 알림 줄에 까닭을 쓴다.
  submitLine() {
    const L = this.lineByKey(this.s.lineTo);
    if (!L) { this.note("줄기가 바뀌었다 · 보내지 않았다 · Esc 로 그만두고 다시 고른다", "error"); return; }
    const to = this.lineTo(L, this.s.input);
    if (to.bad) { this.note(`${to.bad} 은 줄기 ${L.name} 카드가 아니다 · 보내지 않았다`, "error"); return; }
    if (!to.card) { this.note("받는 카드가 없다 · 말 앞에 「번호:」를 쓴다", "error"); return; }
    if (!to.text.trim()) { this.note("쓴 글이 없다. Esc 로 그만둔다", "error"); return; }
    const how = this.endPicked(to.card, to.text) ? "ok" : "say";
    this.s.mode = "view";
    this.setInput("");
    this.s.botPrefilled = false;
    this.s.lineTo = null;
    this.send(to.card, to.text, how);
  }
  submit() {
    if (this.s.lineTo) return this.submitLine();
    const c = this.s.target, text = this.s.input;
    if (!text.trim()) { this.note("쓴 글이 없다. Esc 로 그만둔다", "error"); return; }
    this.s.mode = "view";
    this.setInput("");
    this.s.botPrefilled = false;
    this.s.target = null;
    this.send(c, text, this.endPicked(c, text) ? "ok" : "say");
  }
  send(c, text, how) {
    const e = { n: ++this.sendN, key: keyOf(c), card: c, text, how, at: now(), status: "sending", why: null };
    this.sends.push(e);
    return this.deliver(e);
  }
  // term 이 connected 로 보지 않는 다른 기기. 그 기기 카드에는 보내지 않는다(남겨 둔 마지막 스냅샷의 카드다).
  // connected 인데 읽기만 실패한 기기는 보내 보고 실제 까닭을 쓴다. 되살아나면 Ctrl+R 이 바로 닿는다.
  unreachable(machine) {
    if (machine === this.ctx.self) return false;
    const m = this.d.machines.find((x) => x.name === machine);
    return !m || m.state !== "connected";
  }
  async deliver(e) {
    if (this.unreachable(e.card.machine)) {
      e.status = "failed"; e.why = `${e.card.machine} 못 닿음`;
      this.note(`${refOf(e.card)} 안 보냄 · ${e.why} · Ctrl+R 다시`, "error");
      this.draw();
      return;
    }
    e.status = "sending"; e.why = null; e.at = now();
    this.note(`${refOf(e.card)} 보내는 중`);
    this.draw();
    const remote = e.card.machine !== this.ctx.self ? e.card.machine : null;
    const r = await this.ctx.q([e.how, refOf(e.card), e.text], remote);
    if (r.code === 0) { e.status = "got"; if (e.how === "ok") this.okNote(e.card, r.out); else this.note(`${refOf(e.card)} 받음 · ${e.card.machine}`); }
    else { e.status = "failed"; e.why = firstLine(r.err) || firstLine(r.out) || `종료 코드 ${r.code}`; this.note(`${refOf(e.card)} 안 보냄 · ${e.why} · Ctrl+R 다시`, "error"); }
    this.afterWrite(e.card);
  }
  afterWrite(c) {
    if (c.machine === this.ctx.self) this.localChanged();
    else this.readMachine(c.machine);
    this.loadChat(true);
    this.draw();
  }
  // 보낸 답을 일꾼이 읽은 때. 보낸 뒤 그 카드 세션에 큐가 띄운 첫 talk·continue 실행의 시작이다.
  // 기록을 따로 두지 않고 q chat 의 실행 줄(kind run)에서 센다. 대화 칸은 실행 줄을 숨기지만 읽음은 그것으로 센다. 주인이 세션 탭에 친 말은 실행 줄이 아니다.
  // start·resume 실행만 떴으면 받음에 머문다.
  // 일꾼이 도는 중에 보낸 말은 쌓였다가 그 실행이 끝난 뒤 tick 이 넘기고 새 실행을 띄운다. 그때까지는 받음이다.
  // 두 기기 시계는 NTP 로 맞는다고 본다. 실행은 보낸 뒤 pi 가 뜨는 데만 초 단위가 걸려 작은 어긋남은 더할 것이 없다.
  readAt(e) {
    if (e.status !== "got" || e.how !== "say") return null;
    const chat = this.chats.get(e.key)?.chat;
    if (!chat || queuedHas(chat, e)) return null;
    return chat.items.find((x) => x.kind === "run" && READ_RUNS.has(x.why) && x.at >= Math.max(e.at, e.after ?? 0))?.at ?? null;
  }
  // 보낸 답의 상태 표시와 색. 입력줄 위 보낸 답 줄과 대화 머리줄이 같이 쓴다.
  receipt(e) {
    const read = this.readAt(e);
    const text = e.status === "sending" ? "◌ 보내는 중" : read != null ? `✓✓ 일꾼 읽음 ${this.ctx.fmt.hm(read)}`
      : e.status === "got" ? `✓ ${e.card.machine} 받음` : `× 안 보냄 · ${e.why} · Ctrl+R 다시`;
    return { text, color: e.status === "failed" ? 31 : e.status === "got" ? 32 : 33 };
  }
  // 대화를 읽을 때 보낸 답이 아직 쌓여 있으면, 그때 세션에 있던 실행은 그 답을 읽은 실행이 아니다.
  // 앞 답의 talk 가 세션에 시작 줄을 쓰기 전에 보낸 답은 쌓이고, 그 시작 줄은 보낸 뒤에 찍힌다. 그 talk 를 읽음으로 세지 않게 한다.
  // 비교는 그 기기 세션의 시각끼리다.
  markQueued(k) {
    const chat = this.chats.get(k)?.chat;
    if (!chat) return;
    const last = Math.max(0, ...chat.items.filter((x) => x.kind === "run").map((x) => x.at + 1));
    for (const e of this.sends) if (e.key === k && e.status === "got" && e.how === "say" && queuedHas(chat, e)) e.after = Math.max(e.after ?? 0, last);
  }
  // 받았지만 아직 안 읽은 답이 있는 고른 카드는 대화를 자주 다시 읽는다. 읽음은 세션 파일에만 남아 카드 파일을 살펴서는 모른다.
  // 이 기기는 2초, 다른 기기는 5초마다다. 보낸 지 10분이 지나면 every 초마다 읽는 데 맡긴다.
  // 줄기 머리줄이면 묶음 카드마다 본다.
  pollReads() {
    const t = now();
    let did = false;
    for (const c of this.chatCards()) {
      const k = keyOf(c);
      if (!this.sends.some((e) => e.key === k && e.status === "got" && e.how === "say" && t - e.at < 600000 && this.readAt(e) == null)) continue;
      const old = this.chats.get(k);
      if (old?.loading || t - (old?.at ?? 0) < (c.machine === this.ctx.self ? 2000 : 5000)) continue;
      this.loadChatOf(c, true);
      did = true;
    }
    return did;
  }
  failedSend() {
    const keys = new Set(this.chatCards().map(keyOf));
    return this.sends.filter((e) => keys.has(e.key) && e.status === "failed").at(-1) ?? null;
  }
  resend() { const e = this.failedSend(); if (e) this.deliver(e); }

  clearOpenAfterFinish(c) {
    if (!this.s.open || keyOf(this.s.open.card) !== keyOf(c)) return;
    const f = this.s.open.fromAuto;
    this.s.zoom = f ? f.zoom : false;
    this.s.open = null;
  }

  // ----- 끝으로 -----
  askOk(c, memo = "") {
    if (!c) return;
    const it = this.item(c);
    if (it?.state !== "inbox") { this.note(`${refOf(c)} 는 나에게 카드가 아니다 · 끝으로는 나에게 카드만 보낸다`, "error"); return; }
    if (this.unreachable(c.machine)) { this.note(`${refOf(c)} 끝으로 못 보냄 · ${c.machine} 못 닿음`, "error"); return; }
    if (it.talking) { this.note(`${refOf(c)} 일꾼이 답하는 중이다 · 끝난 뒤 보낸다`, "error"); return; }
    this.s.confirm = { card: c, verdict: it.check?.verdict ?? null, pr: it.pr ?? null, memo: String(memo ?? "").trim() };
    this.s.mode = "confirm";
  }
  quickOk(c) {
    if (!c) return;
    const it = this.item(c);
    if (it?.state === "inbox" && !it.talking && !it.pr && it.check?.verdict === "확인함") return this.doOk(c, "");
    return this.askOk(c);
  }
  confirmYes() {
    const { card: c, memo } = this.s.confirm;
    this.s.mode = "view"; this.s.confirm = null;
    return this.doOk(c, memo);
  }
  async doOk(c, memo = "") {
    if (this.unreachable(c.machine)) { this.note(`${refOf(c)} 끝으로 못 보냄 · ${c.machine} 못 닿음`, "error"); this.draw(); return; }
    this.note(`${refOf(c)} 끝으로 보내는 중`);
    this.draw();
    const args = ["ok", refOf(c), ...(memo ? [memo] : [])];
    const r = await this.ctx.q(args, c.machine !== this.ctx.self ? c.machine : null);
    if (r.code === 0) { this.okNote(c, r.out); this.clearOpenAfterFinish(c); }
    else this.note(`${refOf(c)} 끝으로 못 보냄 · ${firstLine(r.err) || `종료 코드 ${r.code}`}`, "error");
    this.afterWrite(c);
  }
  // 끝으로 보낸 뒤 알림 줄. 결정을 남기지 못했으면 q 의 경고를 노랗게 보이고 stickyWarn 으로 남긴다.
  okNote(c, out) {
    const w = decisionWarning(out);
    if (w) { const msg = `${refOf(c)} 끝으로 보냄 · ${w}`; this.s.stickyWarn = msg; this.note(msg, "warn"); }
    else this.note(`${refOf(c)} 끝으로 보냄 · ${c.machine}`);
  }
  confirmNo() { const c = this.s.confirm?.card; this.s.mode = "view"; this.s.confirm = null; this.note(`${c ? refOf(c) : ""} 그만뒀다 · 바꾼 것 없음`); }

  // ----- 줄기 내보내기 -----
  // 고른 줄이 줄기 머리줄이면 그 줄기. 아니면 null. 내보낼 수 없는 줄기(남은 카드·이미 연 PR)도 눌러 볼 수 있고,
  // q land 가 열지 않고 남은 카드 번호나 까닭을 알려 준다(dotagents/100).
  exportStemLine() {
    const L = this.curLine();
    return L?.stem ? L : null;
  }
  // x: 줄기 PR 을 연다(q land, 주인 몫). 카드는 늘 그 기기의 큐에 있다.
  // 남은 카드가 있으면 q land 가 PR 을 열지 않고 번호를 알려 주고, 그 까닭을 알림 줄에 그대로 쓴다(dotagents/100).
  // 내보낼 수 있는 줄기면 먼저 행선지를 고른다(destOpen). 내보낼 수 없는 줄기는 지금처럼 q land 가 까닭을 알려 준다.
  async exportStem() {
    const L = this.exportStemLine();
    if (!L) { this.note("줄기 머리줄에서 누른다 · 카드가 모두 끝나면 「내보낼 수 있음」이 보인다", "error"); this.draw(); return; }
    if (L.stem.exportable) return this.destOpen(L);
    // 막힌 줄기는 PR 을 열려 하지 않는다. 까닭과 빼는 키를 알린다(agent-env/520).
    if (L.stem.blocked) { this.note(`${L.topic} 줄기는 ${L.stem.blocked} · PR 을 열지 않는다 · X 로 뺀다`, "error"); this.draw(); return; }
    return this.runLand(L, []);
  }
  // ----- 줄기 빼기 (agent-env/520) -----
  // X: y/N 을 묻고 q land <큐> <가지> --drop "<까닭>" 을 부른다. 까닭은 막힌 까닭 → 지난 실패 → 「주인이 뺌」 순서다.
  askDropStem() {
    const L = this.exportStemLine();
    if (!L) { this.note("줄기 머리줄에서 누른다", "error"); this.draw(); return; }
    const why = L.stem.blocked ?? (L.stem.failed ? "내보내기 실패" : "주인이 뺌");
    this.s.dropstem = { line: L, why };
    this.s.mode = "dropstem";
    this.dirty(); this.draw();
  }
  dropStemNo() { const d = this.s.dropstem; this.s.mode = "view"; this.s.dropstem = null; this.note(`${d ? `${d.line.topic} ` : ""}줄기 빼기 그만뒀다 · 바꾼 것 없음`); }
  async dropStemYes() {
    const { line: L, why } = this.s.dropstem;
    this.s.mode = "view"; this.s.dropstem = null;
    const remote = L.machine !== this.ctx.self ? L.machine : null;
    this.note(`${L.topic} 줄기를 빼는 중 · ${L.stem.branch}`);
    this.draw();
    const r = await this.ctx.q(["land", L.queue, L.stem.branch, "--drop", why], remote);
    if (r.code === 0) this.note(`${L.topic} 줄기를 뺐다 · ${why} · 다시 뜨지 않는다`);
    else this.note(`${L.topic} 줄기를 빼지 못했다 · ${firstLine(r.err || r.out) || `종료 코드 ${r.code}`}`, "error");
    if (remote) await this.readMachine(remote);
    else this.localChanged();
    this.draw();
  }
  // ----- 행선지 고르기 -----
  // 가지 목록은 그 기기의 q land --dests 로 읽는다(다른 기기 줄기는 그 기기 q). 관제판을 띄운 동안 줄기마다 한 번만 읽는다.
  // 못 읽으면 기본 브랜치(--to 없이)와 새 가지 이름만 고를 수 있다.
  destOpen(L) {
    const remote = L.machine !== this.ctx.self ? L.machine : null, ck = `${L.machine}\u0000${L.queue}\u0000${L.stem.branch}`;
    this.destCache ??= new Map();
    const seq = ++this.prSeq;
    this.s.mode = "dest";
    this.s.dest = { line: L, loading: true, error: null, items: [], idx: 0, seq };
    this.dirty(); this.draw();
    const fill = (v) => {
      const d = this.s.dest;
      if (this.s.mode !== "dest" || d?.seq !== seq) return;
      d.loading = false;
      if (v.error) { d.error = v.error; d.items = [{ name: null, def: true }]; }
      else d.items = [{ name: v.default, def: true }, ...(v.branches ?? []).map((n) => ({ name: n }))];
      d.items.push({ fresh: true });
      this.dirty(); this.draw();
    };
    if (this.destCache.has(ck)) return fill(this.destCache.get(ck));
    this.ctx.q(["land", L.queue, L.stem.branch, "--dests", "--json"], remote).then((r) => {
      let v = null;
      try { v = JSON.parse(r.out); } catch {}
      const got = r.code === 0 && v && !v.error ? v : { error: v?.error || firstLine(r.err) || firstLine(r.out) || `종료 코드 ${r.code}` };
      if (!got.error) this.destCache.set(ck, got);
      fill(got);
    });
  }
  destMove(d) { const st = this.s.dest; if (st?.items.length) st.idx = Math.max(0, Math.min(st.items.length - 1, st.idx + d)); }
  destCancel() { this.s.mode = "view"; this.s.dest = null; this.setInput(""); this.note("내보내기 그만뒀다 · 바꾼 것 없음"); }
  destPick() {
    const st = this.s.dest, it = st?.items[st.idx];
    if (!st || st.loading || !it) return;
    if (it.fresh) { this.s.mode = "destname"; this.setInput(""); return; }
    this.s.mode = "view"; this.s.dest = null;
    return this.runLand(st.line, it.name ? ["--to", it.name] : []);
  }
  destNameSubmit() {
    const st = this.s.dest, name = this.s.input.trim();
    if (!st) return;
    if (!name || /\s/.test(name)) { this.note("가지 이름을 빈칸 없이 쓴다 · Esc 그만", "error"); return; }
    this.s.mode = "view"; this.s.dest = null; this.setInput("");
    return this.runLand(st.line, ["--to", name, "--new"]);
  }
  // 행선지 고르기 줄: 질문이 맨 앞이다. 고른 줄은 「›」, 기본 브랜치는 「기본 · 배포」다.
  destRows(w, prompt) {
    const p = (c, s) => this.paint(c, s), st = this.s.dest;
    if (this.s.mode === "destname") {
      const before = `❯ ${[...this.s.input].slice(0, this.s.cursor ?? this.s.input.length).join("")}`;
      return { rows: [clip(p("1;33", "새 가지 이름? Enter · Esc"), w), clip(`${prompt} ${this.s.input}`, w)], cursor: { at: 1, col: Math.min(cols(before), w - 1) } };
    }
    if (st.loading) return { rows: [clip(`${prompt} ${p(DIM, "행선지 읽는 중… · Esc 그만")}`, w)] };
    const rows = [clip(`${prompt} ${p("1;33", "어디에 넣을까?")} ${p(DIM, "j/k Enter · Esc")}`, w)];
    st.items.forEach((it, k) => {
      const name = it.fresh ? "새 가지 이름…" : it.name ?? "기본 브랜치";
      const text = `${k === st.idx ? "›" : " "} ${name}${it.def ? " · 기본 · 배포" : ""}`;
      rows.push(clip(k === st.idx ? p(1, text) : it.def ? p(33, text) : text, w));
    });
    return { rows };
  }
  async runLand(L, extra) {
    const remote = L.machine !== this.ctx.self ? L.machine : null;
    const to = extra[extra.indexOf("--to") + 1];
    this.note(`${L.queue}/${L.topic} 줄기를 내보내는 중 · ${L.stem.branch}${extra.includes("--to") ? ` → ${to}` : ""}`);
    this.draw();
    const r = await this.ctx.q(["land", L.queue, L.stem.branch, ...extra], remote);
    // 리포가 여럿인 줄기는 리포마다 PR 하나다. 첫 주소와 PR 수를 보인다.
    const urls = [...new Set(String(r.out ?? "").match(/https?:\/\/\S+\/pull\/\d+/g) ?? [])], url = urls[0] ?? (String(r.out ?? "").match(/https?:\/\/\S+/) ?? [])[0] ?? null;
    if (r.code === 0 && url) this.note(`${L.topic} 줄기 PR ${urls.length > 1 ? `${urls.length}개를` : "을"} 열었다 · ${url}${urls.length > 1 ? ` 외 ${urls.length - 1}` : ""} · 배치 PR 카드가 「나에게」에 온다`);
    else this.note(`${L.topic} 줄기를 내보내지 못했다 · ${firstLine(r.err || r.out) || `종료 코드 ${r.code}`}`, "error");
    if (remote) await this.readMachine(remote);
    else this.localChanged();
    this.loadChat(true);
    this.draw();
  }

  // ----- PR·머지 -----
  canMerge(c = this.curCard()) {
    const it = this.item(c);
    return Boolean(it && (it.state === "inbox" || it.state === "done") && !it.talking && it.pr);
  }
  openPr(c) {
    if (!c) return;
    const it = this.item(c);
    if (!it?.pr) { this.note(`${refOf(c)} 는 PR 이 없다`, "error"); return; }
    if (it.talking) { this.note(`${refOf(c)} 일꾼이 답하는 중이다 · 끝난 뒤 머지한다`, "error"); return; }
    clearTimeout(this.chatTimer); this.chatTimer = null;
    const seq = ++this.prSeq;
    this.s.mode = "pr";
    this.s.pr = { card: c, loading: true, state: null, error: null, method: null, running: false, seq };
    this.dirty();
    const remote = c.machine !== this.ctx.self ? c.machine : null;
    this.ctx.q(["pr", refOf(c), "--json"], remote).then((r) => {
      if (this.s.mode !== "pr" || this.s.pr?.seq !== seq) return;
      this.s.pr.loading = false;
      let data = null;
      try { data = JSON.parse(r.out); } catch {}
      if (r.code !== 0 || !data || data.ok === false) {
        this.s.pr.error = data?.error || firstLine(r.err) || firstLine(r.out) || `종료 코드 ${r.code}`;
      } else {
        this.s.pr.state = data;
        this.s.pr.method = data.method ?? null;
      }
      this.dirty();
      this.draw();
    });
  }
  prBlockedReason() {
    const p = this.s.pr, st = p?.state;
    if (!st) return null;
    const it = this.item(p.card);
    if (st.action === "merge") {
      if (st.caution && !st.caution.deploy) return `검토 주의 ${st.caution.lines.length}개 · a로 일꾼에게 답`;
      // 배포 뒤 확인 주의뿐이면 머지할 때 지금 head 로 확인함을 새로 남긴다. 앞 판정의 head 는 보지 않는다.
      if (!st.caution && it?.check && (!it.check.head || st.pr?.head !== it.check.head)) return "확인 뒤 PR 이 바뀌었다 · chief 에서 다시 확인";
      if (!p.method) return st.method_error || "머지 방식을 못 정함";
    }
    if (st.action === "view" || st.action === "none") return st.hint || "할 일 없음";
    return null;
  }
  prCanRun() { const p = this.s.pr; return Boolean(p && !p.loading && !p.running && !p.error && p.state && !this.prBlockedReason()); }
  prToggleMethod() { const p = this.s.pr; if (p && !p.running && p.state?.action === "merge") p.method = p.method === "squash" ? "merge" : "squash"; }
  prCancel() { const c = this.s.pr?.card; this.s.mode = "view"; this.s.pr = null; this.note(`${c ? refOf(c) : ""} 그만뒀다 · 바꾼 것 없음`); }
  prToChief() { const c = this.s.pr?.card; this.s.mode = "view"; this.s.pr = null; if (c) return this.toChief(c); }
  // 줄기 PR 이 리포 기본 브랜치로 가면(deploy) 첫 y 뒤에 「<base> 에 머지 = 배포 · y/N」을 한 번 더 묻는다.
  async prConfirm() {
    if (!this.prCanRun()) return;
    if (this.s.pr.state.action === "merge" && this.s.pr.state.deploy && !this.s.pr.deployAsk) { this.s.pr.deployAsk = true; this.dirty(); this.draw(); return; }
    const { card: c, state: st, method } = this.s.pr;
    this.s.pr.running = true;
    this.dirty(); this.draw();
    const args = ["pr", refOf(c), "--run", "--json"];
    if (st.action === "merge" && method) args.push("--method", method);
    if (st.action === "merge" && st.pr?.head) args.push("--head", st.pr.head);
    if (st.action === "merge" && st.caution?.deploy) args.push("--ack", "배포 뒤 주인이 직접 확인한다 · 관제판 m 으로 넘김");
    const remote = c.machine !== this.ctx.self ? c.machine : null;
    const r = await this.ctx.q(args, remote);
    this.s.mode = "view"; this.s.pr = null;
    let out = null;
    try { out = JSON.parse(r.out); } catch {}
    if (r.code === 0 && out?.ok !== false) {
      const act = out?.action ?? st.action;
      const did = { ready: "PR 올림", commit_push_pr: "PR 올림", push_pr: "PR 올림", merge: `머지함 (${out?.method ?? method ?? ""})`, finish: "끝으로 보냄" }[act] ?? "완료";
      const warns = [];
      if (out?.worktree?.startsWith("남김:")) warns.push(`워크트리 ${out.worktree}`);
      if (out?.decisions?.warning) warns.push(out.decisions.warning);
      if (warns.length) {
        const msg = `${refOf(c)} ${did} · ${warns.join(" · ")}`;
        this.s.stickyWarn = msg;
        this.note(msg, "warn");
      } else {
        this.note(`${refOf(c)} ${did}${out?.worktree === "지움" ? " · 워크트리 지움" : ""}`);
      }
      if (act === "finish" || act === "merge") this.clearOpenAfterFinish(c);
      this.afterWrite(c);
    } else {
      const err = out?.error || firstLine(r.err) || firstLine(r.out) || `종료 코드 ${r.code}`;
      this.note(`${refOf(c)} PR 실행 실패 · ${err}`, "error");
      this.draw();
    }
  }

  // ----- 머지 예약 -----
  // PR 이 있는 나에게 결과 카드만 예약한다. v 로 고르고 r 로 「N장 예약 · 번호 head7 … · 머지? y/N」을 묻는다.
  // y 면 기기마다 q reserve <큐/번호>@<본 head>... 를 한 번 부른다. 검토 주의가 남은 카드는 예약하지 않고 까닭을 보인다.
  reservable(it) { return Boolean(it && it.state === "inbox" && it.kind !== "question" && it.result_hash != null && it.pr && !it.talking); }
  canReserve(c = this.curCard()) { return this.reservable(this.item(c)); }
  toggleMark(c) {
    if (!c || !this.canReserve(c)) { this.note(`${c ? refOf(c) : ""} 는 예약할 수 없다 · PR 이 있는 나에게 결과 카드만 예약한다`, "error"); return; }
    const k = keyOf(c);
    if (this.s.marks.has(k)) this.s.marks.delete(k); else this.s.marks.add(k);
  }
  askReserve() {
    const keys = this.s.marks.size ? [...this.s.marks] : this.curCard() ? [keyOf(this.curCard())] : [];
    const its = keys.map((k) => this.d.items.get(k)).filter(Boolean);
    if (!its.length) { this.note("예약할 카드가 없다", "error"); return; }
    const no = its.filter((it) => !this.reservable(it));
    if (no.length) { this.note(`${no.map(refOf).join(", ")} 는 예약할 수 없다 · PR 이 있는 나에게 결과 카드만 예약한다`, "error"); return; }
    const caution = its.filter((it) => it.caution);
    if (caution.length) { this.note(`${caution.map(refOf).join(", ")} 검토 주의가 남았다 · 주의에 답한 뒤 예약한다 (q reserve <카드> --ack \"<주의마다 한 일>\")`, "error"); return; }
    clearTimeout(this.chatTimer); this.chatTimer = null;
    const seq = ++this.prSeq;
    this.s.mode = "reserve";
    this.s.reserve = { cards: its.map((it) => ({ machine: it.machine, queue: it.queue, id: it.id, pr: it.pr })), heads: null, loading: true, error: null, running: false, seq };
    this.dirty();
    Promise.all(its.map((it) => this.ctx.prHead(it.pr))).then((rs) => {
      if (this.s.mode !== "reserve" || this.s.reserve?.seq !== seq) return;
      const bad = rs.findIndex((r) => r.error || !r.head);
      this.s.reserve.loading = false;
      if (bad >= 0) this.s.reserve.error = `${refOf(its[bad])} PR head 를 읽지 못했다 · ${firstLine(rs[bad].error) || "head 없음"}`;
      else this.s.reserve.heads = rs.map((r) => r.head);
      this.dirty(); this.draw();
    });
  }
  // 확인 줄: 「머지 예약? y/N · N장 · 010 020 …」. 질문이 맨 앞이라 좁아도 잘리지 않는다.
  // 번호마다 head 일곱 글자는 room 칸에 다 들어갈 때만 붙인다. 예약은 그때 읽은 head 로 한다(reserveYes).
  reserveText(room = Infinity) {
    const rv = this.s.reserve, lead = `머지 예약? y/N · ${rv.cards.length}장 · `;
    const long = `${lead}${rv.cards.map((c, i) => `${c.id} ${String(rv.heads[i]).slice(0, 7)}`).join(" ")}`;
    return cols(long) <= room ? long : `${lead}${rv.cards.map((c) => c.id).join(" ")}`;
  }
  reserveNo() { this.s.mode = "view"; this.s.reserve = null; this.note("예약 그만뒀다 · 바꾼 것 없음"); }
  async reserveYes() {
    const rv = this.s.reserve;
    if (!rv || rv.loading || rv.error || rv.running || !rv.heads) return;
    rv.running = true;
    this.dirty(); this.draw();
    const by = new Map();
    rv.cards.forEach((c, i) => { if (!by.has(c.machine)) by.set(c.machine, []); by.get(c.machine).push(`${refOf(c)}@${rv.heads[i]}`); });
    const fails = [];
    for (const [machine, refs] of by) {
      const r = await this.ctx.q(["reserve", ...refs], machine !== this.ctx.self ? machine : null);
      if (r.code !== 0) fails.push(String(r.err || r.out).trim().split("\n").map((l) => l.replace(/^q: /, "").trim()).filter(Boolean).slice(0, 2).join(" · ") || `종료 코드 ${r.code}`);
    }
    this.s.mode = "view"; this.s.reserve = null; this.s.marks.clear();
    if (fails.length) this.note(`예약 못 함 · ${fails.join(" · ")}`, "error");
    else this.note(`${rv.cards.length}장 머지 예약함 · 러너가 CI 초록 뒤 차례대로 머지한다`);
    for (const machine of by.keys()) this.afterWrite({ machine });
  }

  // ----- chief 봇 -----
  // chief 는 늘 켜진 기기의 봇 하나다. c 는 그 봇에게 카드를 귓속말(bot dm)로 맡긴다. 봇이 꺼져 있으면 bot 이 켜고, 일하는 중이면 끝난 뒤에 전한다.
  async toChief(c) {
    if (!c) return;
    const ref = refOf(c);
    this.note(`chief 봇에 ${ref} 맡기는 중`);
    this.draw();
    const r = await this.ctx.chiefDm(`${ref} 카드를 맡는다. 관제판에서 주인이 넘겼다.${c.machine ? ` 카드는 ${c.machine} 기기에 있다.` : ""}`);
    let sent = true;
    try { sent = JSON.parse(r.out).sent !== false; } catch {}
    if (r.code === 0) this.note(`chief 봇에 ${ref} 를 맡겼다${sent ? "" : " · 봇이 일하는 중이라 끝나면 전한다"}`);
    else this.note(`chief 봇에 못 맡겼다 · ${firstLine(r.err) || firstLine(r.out) || `종료 코드 ${r.code}`}`, "error");
    this.draw();
  }

  // ----- 명령판·명령줄 -----
  openPalette() { this.s.mode = "palette"; this.setInput(""); this.s.pal = 0; }
  openCommand() { this.s.mode = "command"; this.setInput(""); }
  openHelp() { this.s.mode = "help"; this.s.help = 0; }
  // ----- chief 창 -----
  // chief 봇의 대화를 읽고 입력줄로 말한다. 말은 q chief-dm(주인 이름의 귓속말)으로 간다. 열어 둔 동안 3초마다 다시 읽는다.
  openChief() {
    this.s.mode = "chief"; this.setInput("");
    this.s.chief = { items: this.s.chief?.items ?? null, error: null, sending: false };
    this.loadChief();
    clearInterval(this.chiefTimer);
    this.chiefTimer = setInterval(() => (this.s.mode === "chief" ? this.loadChief() : clearInterval(this.chiefTimer)), 3000);
    this.chiefTimer.unref?.();
  }
  closeChief() { clearInterval(this.chiefTimer); this.chiefTimer = null; this.s.mode = "view"; this.setInput(""); }
  async loadChief() {
    const r = await this.ctx.chiefChat();
    if (this.s.mode !== "chief" || !this.s.chief) return;
    let v = null;
    try { v = JSON.parse(r.out); } catch {}
    if (r.code === 0 && v) Object.assign(this.s.chief, { items: v.items ?? [], error: null });
    else this.s.chief.error = /봇이 없다/.test(r.err + r.out) ? "chief 봇이 아직 없다 · 말을 보내면 만든다" : firstLine(r.err) || firstLine(r.out) || `종료 코드 ${r.code}`;
    this.dirty(); this.draw();
  }
  async chiefSend() {
    const text = this.s.input.trim(), ch = this.s.chief;
    if (!text || !ch || ch.sending) return;
    ch.sending = true; this.dirty(); this.draw();
    const r = await this.ctx.chiefDm(text);
    ch.sending = false;
    let sent = true;
    try { sent = JSON.parse(r.out).sent !== false; } catch {}
    if (r.code === 0) { this.setInput(""); this.note(sent ? "chief 에게 보냈다" : "chief 가 일하는 중이라 끝나면 전한다"); }
    else this.note(`chief 에게 못 보냈다 · ${firstLine(r.err) || firstLine(r.out) || `종료 코드 ${r.code}`}`, "error");
    if (this.s.mode === "chief") this.loadChief();
    else this.draw();
  }
  // chief 창 줄: 대화 끝에서 h-2 줄, 맨 아래는 입력줄이다.
  chiefView(W, h) {
    const p = (c, s) => this.paint(c, s), ch = this.s.chief ?? {}, iw = Math.max(10, W - 1 - 4);
    const lines = [];
    for (const x of ch.items ?? []) {
      if (x.kind === "user") lines.push("", ...wrap(`주인 ▸ ${x.text.replace(/\s+/g, " ")}`, iw).map((l) => p(33, l)));
      else if (x.kind === "text") lines.push("", ...x.text.split("\n").flatMap((l) => wrap(l, iw)));
      else if (x.kind === "tool" || x.kind === "tools") lines.push(p(DIM, clip(`  · ${x.kind === "tools" ? x.list.join(" | ") : x.name}`, iw)));
    }
    if (ch.items && !ch.items.length) lines.push(p(DIM, "아직 대화가 없다 · 말을 보내면 chief 가 깨어난다"));
    if (!ch.items && !ch.error) lines.push(p(DIM, "읽는 중…"));
    if (ch.error) lines.push(p(31, ch.error));
    const n = this.s.notice;
    const status = ch.sending ? p(33, "보내는 중…") : n ? p(n.kind === "error" ? 31 : 36, n.text) : p(DIM, "Enter 보내기 · Ctrl+U 지우기 · Esc 닫기");
    const ih = Math.max(1, h - 2 - 2);
    const input = `❯ ${this.s.input}`;
    const body = [...lines.slice(-ih), ...Array(Math.max(0, ih - lines.length)).fill(""), status, p(1, clip(input, iw))];
    const boxed = this.box("chief · 이 기기의 chief 봇", body, W - 1, h, { focus: true });
    const before = `❯ ${[...this.s.input].slice(0, this.s.cursor ?? this.s.input.length).join("")}`;
    return { lines: boxed, cursor: { row: h - 2, col: 2 + Math.min(cols(before), iw - 1) } };
  }
  helpScroll(d) { this.s.help = Math.max(0, this.s.help + d); }
  cancel() {
    if (this.s.mode === "write" && this.s.autoZoom) { this.s.zoom = false; this.s.autoZoom = false; }
    this.s.mode = "view"; this.setInput(""); this.s.botPrefilled = false; this.s.target = null; this.s.lineTo = null;
  }
  // 알려진 카드: 지금 카드, 목록 순서, 그 밖에 읽은 카드(끝 제외).
  knownCards() {
    const seen = new Set(), out = [];
    const add = (c) => { if (!c) return; const k = keyOf(c); if (seen.has(k) || !this.d.items.has(k)) return; seen.add(k); out.push(c); };
    add(this.curCard());
    for (const x of this.list().rows) add(x.card);
    for (const it of this.d.items.values()) if (it.state !== "done") add({ machine: it.machine, queue: it.queue, id: it.id });
    return out;
  }
  entries() {
    const cards = this.knownCards();
    const count = new Map();
    for (const c of cards) count.set(Number(c.id), (count.get(Number(c.id)) ?? 0) + 1);
    const out = [];
    for (const c of cards) {
      const it = this.item(c), r = count.get(Number(c.id)) > 1 ? refOf(c) : c.id;
      const base = { card: c, id: r, title: it?.title ?? "" };
      if (it?.state === "inbox") out.push({ ...base, label: "끝으로 보내기", key: "o", cmd: `:ok ${r}`, note: `판정 ${it.check?.verdict ?? "없음"}`, act: "ok" });
      out.push({ ...base, label: "일꾼에게 답하기", key: "a", cmd: `:say ${r}`, note: c.machine, act: "say" });
      out.push({ ...base, label: "chief에게 넘기기", key: "c", cmd: `:chief ${r}`, note: "", act: "chief" });
      out.push({ ...base, label: "펼치기", key: "Enter", cmd: `:open ${r}`, note: "", act: "open" });
      if (it?.pr) out.push({ ...base, label: "머지", key: "m", cmd: `:pr ${r}`, note: it.talking ? "일꾼 답하는 중" : prOf(it.pr), act: "pr", ...(it.talking ? { off: true } : {}) });
      const imgs = this.cardImages({ card: c });
      if (imgs.length) out.push({ ...base, label: "그림 열기", key: "i", cmd: `:img ${r}`, note: `${imgs.length}장`, act: "img" });
      if (it?.state === "inbox" && it.kind !== "question") out.push({ ...base, label: "판정 기록", key: "·", cmd: "—", note: "관제판에서 하지 않음 · chief가 q check", off: true });
    }
    const words = this.s.input.toLowerCase().split(/\s+/).filter(Boolean);
    return out.filter((e) => {
      const hay = `${refOf(e.card)} ${Number(e.card.id)} ${e.id} ${e.title} ${e.label} ${e.cmd} ${e.key} ${e.card.machine}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }
  palMove(d) { const n = this.entries().length; this.s.pal = n ? (this.s.pal + d + n) % n : 0; }
  palRun() {
    const e = this.entries()[this.s.pal];
    if (!e) return;
    if (e.off) { this.note(`${e.id} ${e.label}${josa(e.label, "은", "는")} 하지 않는다 · ${e.note}`, "error"); return; }
    this.s.mode = "view"; this.setInput("");
    this.act(e.act, e.card);
  }
  act(what, c, text = "") {
    this.openCard(c);
    if (what === "ok") this.askOk(c, text);
    else if (what === "pr") this.openPr(c);
    else if (what === "img") this.openImages(c);
    else if (what === "say") { if (text.trim()) this.send(c, text, "say"); else this.answer(c); }
    else if (what === "chief") this.toChief(c);
    else if (what === "open") this.openCur();
  }
  resolve(ref) {
    if (!ref) { this.note("번호를 준다. 예: :ok 130", "error"); return null; }
    const [q, id] = ref.includes("/") ? ref.split("/") : [null, ref];
    if (!/^\d+$/.test(id ?? "")) { this.note(`${ref} 에 번호가 없다. 예: :ok 130 또는 :ok 큐/130`, "error"); return null; }
    const all = [...this.d.items.values()].filter((it) => Number(it.id) === Number(id) && (!q || it.queue === q));
    const live = all.filter((it) => it.state !== "done");
    const hits = live.length ? live : all;
    if (!hits.length) { this.note(`${ref} 카드를 찾지 못했다`, "error"); return null; }
    if (hits.length > 1) { this.note(`${ref} 가 여러 곳에 있다: ${hits.map((h) => `${h.queue}/${h.id} (${h.machine})`).join(", ")} · 큐/번호로 준다`, "error"); return null; }
    return { machine: hits[0].machine, queue: hits[0].queue, id: hits[0].id };
  }
  runCommand() {
    const line = this.s.input.trim();
    this.s.mode = "view"; this.setInput("");
    const m = line.match(/^:?\s*(\S+)(?:\s+(\S+))?(?:\s+([\s\S]*))?$/);
    if (!m) return;
    const what = { ok: "ok", pr: "pr", img: "img", say: "say", chief: "chief", open: "open" }[m[1]];
    if (!what) { this.note(`모르는 명령: ${m[1]} · :ok :pr :say :chief :open :img`, "error"); return; }
    const c = this.resolve(m[2]);
    if (c) this.act(what, c, m[3] ?? "");
  }

  // ----- 알림 -----
  note(text, kind = "info") { this.s.notice = { text, kind, at: now() }; this.dirty(); }

  // ----- 마우스 -----
  handleMouse(ev) {
    if (this.s.mode !== "view") return;
    const lay = this.layout;
    if (!lay) return;
    if (ev.btn === 64 || ev.btn === 65) {
      const dir = ev.btn === 64 ? -1 : 1;
      if (this.s.zoom && !this.autoOn()) this.scrollChat(-dir * 3);
      else this.move(dir);
      return;
    }
    if (ev.btn === 0 && ev.press && !this.s.zoom) {
      const idx = lay.rowMap?.get(ev.row);
      if (idx == null) return;
      if (idx === this.s.sel && this.foldKey() && ev.col <= 4) this.toggleLine();
      else this.select(idx);
    }
  }

  // ----- 키 -----
  key(k) {
    this.dirty();
    const name = k.name;
    if (name === "mouse") { this.handleMouse(k); return; }
    if (!INPUT.has(this.s.mode) && k.text) {
      const en = qwertyOf(k.text);
      if (en) { for (const ch of en) this.key({ name: ch, text: ch }); return; }
    }
    if (this.s.mode === "view" && name !== "g") this.s.pendingG = false;
    if (this.s.notice && this.s.mode === "view" && name !== "ctrl+r") this.s.notice = null;
    const e = KEYS.find((x) => (x.mode === this.s.mode || x.mode === "*") && matches(this, x, name));
    if (e) return e.run(this, name, k);
    if (INPUT.has(this.s.mode)) {
      if (["backspace", "delete", "left", "right", "home", "end", "ctrl+a", "ctrl+e", "ctrl+left", "ctrl+right", "ctrl+w", "ctrl+k"].includes(name)) return this.editKey(name);
      if (name === "paste") return this.type(String(k.text ?? "").replace(/\r\n?/g, "\n").replace(this.s.mode === "write" ? /$^/ : /\n/g, " "));
      if (k.text) return this.type(k.text);
    }
  }

  // ----- 그리기 -----
  box(title, lines, w, h, { focus = false, accent = 34, foot = "", titleColor = 0 } = {}) {
    if (h <= 0) return [];
    const b = focus ? HEAVY : LIGHT, bc = focus ? accent : DIM;
    const t = clip(` ${focus ? "▶ " : ""}${title} `, Math.max(0, w - 4));
    const tpaint = focus ? `1;${accent}` : titleColor;
    const top = this.paint(bc, b.tl + b.h) + this.paint(tpaint, t) + this.paint(bc, b.h.repeat(Math.max(0, w - 3 - cols(t))) + b.tr);
    if (h === 1) return [top];
    const ft = foot ? clip(` ${foot} `, Math.max(0, w - 4)) : "";
    const bottom = this.paint(bc, b.bl + b.h) + this.paint(DIM, ft) + this.paint(bc, b.h.repeat(Math.max(0, w - 3 - cols(ft))) + b.br);
    const body = [];
    for (let i = 0; i < h - 2; i++) body.push(this.paint(bc, b.v) + " " + pad(lines[i] ?? "", w - 4) + " " + this.paint(bc, b.v));
    return [top, ...body, bottom];
  }
  // 범례: 「● 오류 N ● 내 차례 N ● 머지 N ● 일꾼 N ● 끝 N」. 오류·머지·끝은 있을 때만 쓴다. 색이 없으면 점 없이 글자와 수다.
  legend(counts, w) {
    const p = (c, s) => this.paint(c, s);
    // 회색 기다림은 범례에 세지 않는다. 범례는 오류·내 차례·머지·일꾼·끝이다. 기다림의 뜻은 ? 키 목록 [점 색]에 있다.
    const shown = GROUPS.map((g, i) => [g, counts[i], i === 0 || i === 2 || i === 5]).filter(([, n, opt], i) => i !== 4 && (n || !opt));
    // 러너가 묻지 않고 한 일의 수는 범례가 아니라 목록 맨 아래 자동 줄에 있다.
    if (!this.color) return ` ${shown.map(([g, n]) => `${g.name} ${n}`).join(" · ")}`;
    const line = (sep) => ` ${shown.map(([g, n]) => `${p(g.color, "●")} ${p(DIM, g.name)} ${n}`).join(sep)}`;
    return cols(line("  ")) < w ? line("  ") : line(" ");
  }
  // 목록 한 줄: 점 · 짧은 이름 · 오른쪽 끝 흐린 카드 번호(다른 기기면 「번호 · 기기」, 큐 밖 에이전트는 터미널 주소). 줄은 w-1 칸이다.
  // 고른 줄은 바탕(256색 254, 못 그리면 반전)과 굵은 이름이다. 색이 없으면 점 자리에 무리 이름을 쓰고 고른 줄 앞에 「›」를 둔다.
  // 묶음 안 줄(inner)은 점 앞에 흐린 「│ 」두 칸을 더 쓴다. 줄 폭은 같다.
  rowLine(r, sel, w) {
    const p = (c, s) => this.paint(c, s), g = GROUPS[r.group], it = r.it;
    // 머지 예약: v 로 고른 줄은 이름 앞 「✓」, 예약한 카드는 「예약」이다.
    const marks = it ? `${this.s.marks.has(r.key) ? "✓ " : ""}${it.reserve ? "예약 " : ""}` : "";
    const name = `${marks}${it ? shortName(it) : r.info?.name ?? r.info?.address ?? ""}`;
    const id = it ? (it.machine !== this.ctx.self ? `${it.id} · ${it.machine}` : String(it.id)) : String(r.info?.address ?? "");
    // 번호 뒤 꼬리(「하는 중 N분」·「NNN 기다림」). 꼬리가 있는 줄만 그만큼 이름을 줄인다. 꼬리 없는 줄은 지금 모양 그대로다.
    // 꼬리는 목록에서 가장 긴 꼬리 폭(tailW)으로 채워 꼬리 있는 줄끼리 번호 자리를 맞춘다.
    // 칸이 모자라 이름이 NAME_MIN 칸(이름이 더 짧으면 그 폭)보다 줄면 꼬리를 먼저 줄인다:
    //   채움 뺌 → 짧은 꼬리(「3분」·「↑030」) → 꼬리 없음. 이름이 먼저 보인다.
    const full = rowTail(it, this.d.model ? Date.parse(this.d.model.at) : now()), tw = this.list().tailW ?? 0;
    const mark = this.color ? p(g.color, "●") : pad(g.name, MARK_W);
    // 선행 카드 아래 들인 줄은 이름 앞에 「 └ 」다.
    const tree = r.depth ? `${" ".repeat(2 * r.depth - 1)}└ ` : "";
    const lv = r.level ?? (r.inner ? 1 : 0), bar = "│ ".repeat(lv);
    const mw = cols(strip(mark)) + 2 * lv + cols(tree);
    const want = Math.min(NAME_MIN, cols(name));
    const tries = full ? [[full, tw], [full, 0], [{ ...full, text: shortTail(full.text) }, 0], [null, 0]] : [[null, 0]];
    const room = (t, f) => w - (t ? 6 : 7) - mw - cols(id) - (t ? 2 + Math.max(f, cols(t.text)) : 0);
    const [tail, tw2] = tries.find(([t, f]) => room(t, f) >= want) ?? tries.at(-1);
    const fill = tail ? " ".repeat(Math.max(0, tw2 - cols(tail.text))) : "";
    const right = tail ? `${id}  ${tail.text}${fill}` : id;
    const rightP = tail ? `${p(DIM, id)}  ${p(tail.color, tail.text)}${fill}` : p(DIM, id);
    // 꼬리가 있는 줄은 이름과 번호 사이를 두 칸까지 좁힌다(꼬리 없는 줄은 세 칸 이상).
    const body = fit(name, Math.max(1, w - (tail ? 6 : 7) - mw - cols(right)));
    const gap = Math.max(1, w - 4 - mw - cols(body) - cols(right));
    const text = r.group === 5 ? p(DIM, body) : sel ? p(1, body) : body;
    const line = clip(`${sel && !this.color ? "›" : " "}${lv ? p(DIM, bar) : ""}${mark} ${tree ? p(DIM, tree) : ""}${text}${" ".repeat(gap)}${rightP} `, w);
    return sel ? this.selected(line) : line;
  }
  selected(line) {
    if (!this.color) return line;
    const bg = this.selectCode;
    return `\x1b[${bg}m${line.replace(/\x1b\[0m/g, `\x1b[0m\x1b[${bg}m`)}\x1b[0m`;
  }
  // 묶음 머리줄: 「▾ <토픽> · 6장 · 정할 것 3 · 하는 중 1」. 접으면 「▸」다. 다른 기기 묶음은 끝에 기기 이름이 흐리다.
  // 토픽은 스펙의 「줄기:」 줄, 없으면 맨 위 카드의 짧은 이름이다. 폭이 모자라면 토픽을 먼저 줄인다.
  lineRow(r, sel, w) {
    const p = (c, s) => this.paint(c, s), L = r.line;
    const [topic, rest] = lineHeadParts(L, L.machine !== this.ctx.self ? ` · ${L.machine}` : "");
    const tail = rest.map(([c, s]) => p(c, s)).join(""), lead = `${r.folded ? "▸" : "▾"} `, bar = "│ ".repeat(r.level ?? 0);
    const room = Math.max(1, w - 3 - cols(bar) - cols(lead) - cols(tail));
    const text = `${bar ? p(DIM, bar) : ""}${p(1, `${lead}${fit(topic, room)}`)}${tail}`;
    const line = `${sel && !this.color ? "›" : " "}${pad(text, Math.max(1, w - 2))} `;
    return sel ? this.selected(line) : line;
  }
  // 큐 머리줄: 「▾ <큐> · M장 · 내 차례 N · 하는 중 K」(오류가 있으면 빨간 「오류 E」도). 접으면 「▸」다. 다른 기기는 「<큐> · <기기>」다.
  queueRow(r, sel, w) {
    const p = (c, s) => this.paint(c, s), Q = r.queue;
    const [name, rest] = queueHeadParts(Q, Q.machine !== this.ctx.self ? ` · ${Q.machine}` : "");
    const lead = `${r.folded ? "▸" : "▾"} `;
    // 칸이 모자라면 「 · 」를 「·」로 좁혀 수가 잘리지 않게 한다.
    let tail = rest.map(([c, s]) => p(c, s)).join("");
    if (cols(lead) + cols(name) + cols(tail) > w - 3) tail = rest.map(([c, s]) => p(c, s.replace(/ · /g, "·").replace(/^ · $/, "·"))).join("");
    // 큐 이름은 12칸까지는 줄이지 않는다. 그래도 넘치면 줄 끝(수)이 잘린다.
    const text = `${p(1, `${lead}${fit(name, Math.max(Math.min(12, cols(name)), w - 3 - cols(lead) - cols(tail)))}`)}${tail}`;
    const line = `${sel && !this.color ? "›" : " "}${pad(text, Math.max(1, w - 2))} `;
    return sel ? this.selected(line) : line;
  }
  // 큐 머리줄을 열었을 때 카드 판 머리: 머리줄 글, 할 일 줄, 카드마다 「● 번호 짧은 이름  꼬리」(번호순·줄기·└ 그대로)다.
  queueHead(Q, w) {
    const p = (c, s) => this.paint(c, s), t = this.d.model ? Date.parse(this.d.model.at) : now();
    const [name, rest] = queueHeadParts(Q, Q.machine !== this.ctx.self ? ` · ${Q.machine}` : "");
    const out = [clip(`${p(1, name)}${rest.map(([c, s]) => p(c, s)).join("")}`, w),
      clip(Q.mine || Q.errors || Q.merge ? `${p("1;33", "할 일:")} ${p(1, `${[Q.errors ? `오류 ${Q.errors}` : "", Q.mine ? `내 차례 ${Q.mine}` : "", Q.merge ? `머지 ${Q.merge}` : ""].filter(Boolean).join(" · ")} · 카드 줄을 골라 본다`)}` : p(DIM, "할 일 없음"), w), ""];
    for (const r of treeRows(Q.members)) {
      if (r.qhead) continue;
      if (r.head) { out.push(clip(`${p(DIM, "▾ ")}${p(1, r.line.topic)}${p(DIM, ` · ${lineCounts(r.line).count}장`)}`, w)); continue; }
      const g = GROUPS[r.group], tl = rowTail(r.it, t), lead = `${"  ".repeat(Math.max(0, (r.level ?? 1) - 1))}${r.depth ? `${" ".repeat(2 * r.depth - 1)}└ ` : ""}`;
      out.push(clip(`${p(DIM, lead)}${p(g.color, "●")} ${p(DIM, id3(r.card.id))} ${shortName(r.it)}${tl ? `  ${p(tl.color, tl.text)}` : ""}`, w));
    }
    return out;
  }
  // 자동 줄: 「⟳ 자동으로 한 일 N」과 오른쪽 흐린 「24시간」. N 은 24시간 안 자동 기록 수다(묶은 pull 도 하나씩 센다).
  autoRowLine(sel, w) {
    const p = (c, s) => this.paint(c, s), text = `자동으로 한 일 ${this.d.model?.auto ?? 0}`;
    const name = `${p(36, "⟳")} ${sel ? p(1, text) : text}`, right = "24시간";
    const line = `${sel && !this.color ? "›" : " "}${name}${" ".repeat(Math.max(1, w - 2 - cols(name) - cols(right)))}${p(DIM, right)} `;
    return sel ? this.selected(clip(line, w)) : clip(line, w);
  }
  // 자동 목록. 머리 2줄·빈 줄·칸 이름 줄, 그 아래 한 일마다 두 줄과 빈 줄이다. 최신이 위다.
  //   윗줄: 시각 · 기기 · 카드(번호·짧은 이름, 카드가 없으면 흐린 「q 체크아웃」) · 한 일. 고른 한 일은 「▸」와 굵은 글이다.
  //   좁으면(60칸 미만) 윗줄은 시각 · 한 일 · 흐린 「기기 · 번호」다. 기기는 점 앞 이름을 8칸까지 줄인다. 한 일이 먼저 보인다.
  //   아랫줄(흐림): 「큐/번호 · 까닭 …」, 카드가 있으면 카드의 지금 상태(「지금 끝 · 17:14」), 고른 줄이면 「Enter 로 카드 열기」.
  // room 줄 안에 고른 한 일이 보이게 자른다. info 는 가려진 한 일 수(「위 N개 · 아래 N개」)다.
  autoView(w, room) {
    const p = (c, s) => this.paint(c, s), f = this.ctx.fmt, rows = this.autoList(), pick = this.autoPicked();
    const t = this.d.model ? Date.parse(this.d.model.at) : now();
    const narrow = w < 60, short = (m) => fit(String(m ?? "").split(".")[0], 8);
    const tm = (a) => f.when(a.at, t), TW = Math.max(5, ...rows.map((a) => cols(tm(a)))), MW = Math.min(24, Math.max(4, ...rows.map((a) => cols(a.machine)))), CW = 18;
    const head = [
      clip(`${p(1, `자동으로 한 일 ${this.d.model?.auto ?? 0}`)}${p(DIM, " · 24시간 안 · 최신이 위 · 러너가 묻지 않고 했다")}`, w),
      p(DIM, clip("막지 않는다. 훑어보고 이상하면 Enter 로 그 카드를 연다.", w)),
      "",
      p(DIM, clip(narrow ? `  ${pad("시각", TW)}  한 일 · 기기 · 번호` : `  ${pad("시각", TW)}  ${pad("기기", MW)}  ${pad("카드", CW)}  한 일`, w)),
    ];
    const entry = (a) => {
      const on = a === pick, ref = a.queue ? `${a.queue}/${a.id}` : null;
      const cell = ref ? pad(`${a.id} ${fit(a.title ?? "", Math.max(1, CW - cols(a.id) - 1)).replace(/\s+…$/, "…")}`, CW) : pad(p(DIM, "q 체크아웃"), CW);
      const did = String(a.did ?? "").replace(/^q 체크아웃 /, "");
      const lead = `${on ? p("1;36", "▸") : " "} ${on ? p(1, pad(tm(a), TW)) : pad(tm(a), TW)}  `;
      const top = narrow ? `${lead}${on ? p(1, did) : did}  ${p(DIM, `${short(a.machine)} · ${a.id ?? "q 체크아웃"}`)}`
        : `${lead}${pad(a.machine, MW)}  ${cell}  ${on ? p(1, did) : did}`;
      const state = a.state ? `지금 ${STATE_LABEL[a.state] ?? a.state}${a.state_at ? ` · ${f.when(a.state_at, t)}` : ""}` : null;
      const why = [ref, `까닭 ${a.because ?? "-"}`, state, on && ref ? "Enter 로 카드 열기" : null].filter(Boolean).join(" · ");
      return [clip(top, w), clip(`${" ".repeat(TW + 4)}${p(DIM, why)}`, w)];
    };
    const per = Math.max(1, Math.floor((Math.max(0, room - head.length) + 1) / 3)), at = rows.indexOf(pick);
    const start = Math.max(0, Math.min(at - per + 1 > 0 ? at - per + 1 : 0, rows.length - per));
    const shown = rows.slice(start, start + per);
    const body = shown.flatMap((a, k) => [...entry(a), ...(k < shown.length - 1 ? [""] : [])]);
    const above = start, below = Math.max(0, rows.length - start - shown.length);
    return { lines: [...head, ...body].slice(0, Math.max(0, room)), info: [above ? `위 ${above}개` : "", below ? `아래 ${below}개` : ""].filter(Boolean).join(" · ") };
  }
  // 왼쪽 목록. 맨 위 범례, 빈 줄, 카드 줄. 다 들어가면 줄 사이를 한 줄씩 띄운다.
  // 넘치면 띄우지 않고, 그래도 넘치면 고른 줄이 보이게 내린다. 그때 범례 아래 줄이 「위 N장 · 아래 N장」이다.
  // 자동 줄이 있으면 맨 아래 한 줄을 그 줄에 늘 쓴다. 카드 줄은 그 위에 들어간다.
  listView(w, h) {
    const list = this.list(), { counts, empty } = list;
    const auto = list.rows.at(-1)?.auto ? list.rows.at(-1) : null, rows = auto ? list.rows.slice(0, -1) : list.rows;
    const autoSel = Boolean(auto) && !this.s.open && this.s.sel === list.rows.length - 1;
    const map = new Map();
    if (auto && h > 0) {
      const top = this.cardList(rows, counts, empty, w, h - 1, autoSel, map);
      map.set(1 + h, list.rows.length - 1);
      this._lastRowMap = map;
      return [...top, pad(this.autoRowLine(autoSel, w), w)];
    }
    const out = this.cardList(rows, counts, empty, w, h, false, map);
    this._lastRowMap = map;
    return out;
  }
  cardList(rows, counts, empty, w, h, autoSel, rowMap = null) {
    const p = (c, s) => this.paint(c, s);
    const out = [this.legend(counts, w)];
    const avail = Math.max(0, h - 2);
    // 펼친 줄기의 머리줄과 묶음 안 줄 사이는 띄우지 않는다. 묶음의 끝 줄 뒤는 띄운다.
    // 큐 묶음 안은 띄우지 않는다. 큐 묶음의 끝 줄(qlast)과 접은 큐 머리줄 뒤는 띄운다.
    const tight = (r) => (r.qhead ? !r.folded : (r.level ?? 0) > 0 && !r.qlast);
    const spaced = rows.reduce((k, r) => k + (tight(r) ? 1 : 2), 0) <= avail;
    const fits = spaced ? Math.max(1, rows.length) : Math.max(1, avail);
    let top = this.s.scroll;
    const sel = this.s.open || autoSel ? -1 : this.s.sel;
    if (sel >= 0 && sel < top) top = sel;
    if (sel >= top + fits) top = sel - fits + 1;
    top = Math.max(0, Math.min(top, Math.max(0, rows.length - fits)));
    this.s.scroll = top;
    // 위·아래 수는 카드 줄만 센다(줄기 머리줄은 뺀다).
    const n = (rs) => rs.filter((r) => !r.head && !r.qhead).length;
    const above = n(rows.slice(0, top)), below = n(rows.slice(top + fits));
    out.push(above || below ? p(DIM, ` ${[above ? `위 ${above}장` : "", below ? `아래 ${below}장` : ""].filter(Boolean).join(" · ")}`) : "");
    if (empty) out.push(p(DIM, ` ${empty}`));
    rows.slice(top, top + fits).forEach((r, k) => {
      if (rowMap && out.length < h) rowMap.set(2 + out.length, top + k);
      out.push(r.qhead ? this.queueRow(r, top + k === sel, w) : r.head ? this.lineRow(r, top + k === sel, w) : this.rowLine(r, top + k === sel, w));
      if (spaced && !tight(r)) out.push("");
    });
    while (out.length < h) out.push("");
    return out.slice(0, h).map((l) => pad(l, w));
  }
  // 입력줄 키 안내. 보기 모드에서 되는 키만 HINTS 차례로 쓰고, 칸이 모자라면 뒤에서 빼되 「? 키」는 남긴다.
  hints(w) {
    const ok = (key) => KEYS.some((k) => k.mode === "view" && k.key === key && (!k.when || k.when(this)));
    const es = HINTS.filter((h) => ok(h.key) && !h.unless?.(this)).map((h) => (typeof h.text === "function" ? h.text(this) : h.text)).filter(Boolean);
    const help = es.at(-1);
    while (es.length > 1 && cols(es.join(" · ")) > w) es.splice(es.at(-1) === help ? es.length - 2 : es.length - 1, 1);
    return es.join(" · ");
  }
  // 입력 자리: 구분선과 「❯」 입력줄. 늘 보인다.
  //   보기: 흐린 키 안내. 알림이 있으면 구분선에 쓴다. 대화를 넘겼으면 구분선 오른쪽에 「위 N줄」·「아래 N줄」이다.
  //   쓰기(a·A·B 뒤): 초록 구분선에 쓰기 키, 질문 카드면 선택지 줄, 「❯ 쓴 글」. 커서는 쓴 글 끝이다.
  //   확인(o): 「❯ …를 끝으로 보낼까? … y/N」. 명령줄(:): 「❯ :…」. 키 목록(?)·명령판(Ctrl+K): 그 모드 키.
  // rows 는 구분선 뒤 줄들이다. rule(info) 가 구분선이다. cursorAt 은 rows 안 커서 줄, col 은 칸이다.
  //   줄기 머리줄: 구분선에 「받는 카드 NNN」이 늘 있다. 쓰는 중이면 말 앞 「NNN:」을 바로 읽어 받는 카드를 바꾼다.
  wrapWithCursor(text, cursor, w) {
    const chs = [...String(text ?? "")];
    const at = Math.max(0, Math.min(chs.length, cursor ?? chs.length));
    const lines = [];
    let row = "", used = 0, cRow = 0, cCol = 2, j = 0;
    const startLine = (k) => { row = k === 0 ? "❯ " : "  "; used = 2; };
    startLine(0);
    for (let i = 0; i <= chs.length; i++) {
      const ch = chs[i];
      if (i === at) { cRow = lines.length; cCol = Math.min(used, Math.max(0, w > 0 ? w - 1 : used)); }
      if (i === chs.length) { lines.push(row); break; }
      if (ch === "\n") { lines.push(row); j++; startLine(j); continue; }
      const code = ch.codePointAt(0);
      if (ch === "\t") {
        if (w > 0 && used + 1 > w) { lines.push(row); row = ""; used = 0; if (i === at) { cRow = lines.length; cCol = 0; } }
        row += " "; used += 1; continue;
      }
      if (code < 0x20 || ch === "\x7f") continue;
      const cw = cellWidth(code);
      if (w > 0 && used + cw > w) { lines.push(row); row = ""; used = 0; if (i === at) { cRow = lines.length; cCol = 0; } }
      row += ch; used += cw;
    }
    return { lines, cRow, cCol };
  }
  inputArea(w, cur) {
    const p = (c, s) => this.paint(c, s), mode = this.s.mode, n = this.s.notice;
    const L = cur?.head ? cur.line : null, lineWriting = Boolean(L) && mode === "write" && this.s.lineTo === L.key;
    const writing = lineWriting || (mode === "write" && this.s.target && cur?.card && keyOf(this.s.target) === keyOf(cur.card));
    const qTarget = writing ? (lineWriting ? (L ? this.lineTo(L, this.s.input).card : null) : this.s.target) : null;
    const qs = writing ? this.questionsOf(qTarget) : [];
    const ending = writing && this.endPicked(qTarget, this.s.input);
    const prompt = p(1, "❯");
    const rows = [];
    let cursor = null;
    if (writing) {
      const q = this.nextQuestion();
      if (q) rows.push(...wrap(`${q.name}: ${q.q.options.map((o) => `[${o.key}] ${o.label}${o.end ? " (끝)" : ""}`).join("  ")}`, w));
      const wc = this.wrapWithCursor(this.s.input, this.s.cursor, w);
      const maxIn = Math.max(3, Math.floor((this.height ?? 30) * 0.35));
      const visStart = wc.lines.length > maxIn ? Math.max(0, Math.min(wc.cRow - maxIn + 1, wc.lines.length - maxIn)) : 0;
      const vis = wc.lines.slice(visStart, visStart + maxIn);
      if (visStart === 0 && vis.length) vis[0] = vis[0].replace(/^❯/, prompt);
      cursor = { at: rows.length + Math.max(0, wc.cRow - visStart), col: wc.cCol };
      rows.push(...vis);
    } else if (mode === "pr") {
      const pr = this.s.pr;
      if (pr?.loading) rows.push(clip(`${prompt} ${p(DIM, "잠시만… · Esc 그만")}`, w));
      else if (pr?.running) rows.push(clip(`${prompt} ${p(33, "실행 중 · 잠시만…")}`, w));
      else if (pr?.error) rows.push(clip(`${prompt} ${p(31, "c chief · Esc 그만")}`, w));
      else if (pr?.state) {
        const st = pr.state, blk = this.prBlockedReason();
        if (blk) rows.push(clip(`${prompt} ${p(31, blk)} ${p(DIM, "· c chief · Esc 그만")}`, w));
        else if (st.action === "merge" && pr.deployAsk) rows.push(clip(`${prompt} ${p("1;31", `${st.deploy} 에 머지 = 배포 · y/N`)}`, w));
        else if (st.action === "merge") rows.push(clip(`${prompt} ${p("1;33", `${refOf(pr.card)} ${st.caution ? `배포 뒤 확인 주의 ${st.caution.lines.length}개를 넘기고 ` : ""}${pr.method} 머지할까?`)} ${p(DIM, `· y 실행 · t ${pr.method === "squash" ? "merge" : "squash"} 전환 · c chief · N/Esc`)}`, w));
        else if (st.action === "ready") rows.push(clip(`${prompt} ${p("1;33", `${refOf(pr.card)} PR 올릴까? (draft 해제)`)} ${p(DIM, "· y 실행 · N/Esc")}`, w));
        else if (st.action === "finish") rows.push(clip(`${prompt} ${p("1;33", `${refOf(pr.card)} 이미 머지됨 · 끝으로 보낼까?`)} ${p(DIM, "· y 실행 · N/Esc")}`, w));
        else rows.push(clip(`${prompt} ${p("1;33", `${refOf(pr.card)} ${st.label} 할까?`)} ${p(DIM, "· y 실행 · N/Esc")}`, w));
      } else rows.push(clip(`${prompt} ${p(DIM, "Esc 그만")}`, w));
    } else if ((mode === "dest" || mode === "destname") && this.s.dest) {
      const dr = this.destRows(w, prompt);
      if (dr.cursor) cursor = { at: rows.length + dr.cursor.at, col: dr.cursor.col };
      rows.push(...dr.rows);
    } else if (mode === "reserve") {
      const rv = this.s.reserve;
      if (rv?.loading) rows.push(clip(`${prompt} ${p(DIM, "PR head 읽는 중… · Esc 그만")}`, w));
      else if (rv?.running) rows.push(clip(`${prompt} ${p(33, "예약하는 중 · 잠시만…")}`, w));
      else if (rv?.error) rows.push(clip(`${prompt} ${p(31, rv.error)} ${p(DIM, "· Esc 그만")}`, w));
      else if (rv?.heads) rows.push(clip(`${prompt} ${p("1;33", this.reserveText(w - 1 - cols(strip(prompt)) - 1))}`, w));
      else rows.push(clip(`${prompt} ${p(DIM, "Esc 그만")}`, w));
    } else if (mode === "dropstem") {
      const d = this.s.dropstem;
      rows.push(clip(`${prompt} ${p("1;33", `${d.line.queue}/${d.line.topic} 줄기를 뺄까? (${d.why}) q brief·관제판에 다시 뜨지 않는다 · 가지·카드는 그대로 · y/N`)}`, w));
    } else if (mode === "confirm") {
      const c = this.s.confirm.card, prTag = this.s.confirm.pr ? `${prOf(this.s.confirm.pr)} 있음 · ` : "";
      rows.push(clip(`${prompt} ${p("1;33", `${prTag}${refOf(c)}를 끝으로 보낼까? 머지 아님 · 판정 ${this.s.confirm.verdict ?? "없음"} · y/N`)}`, w));
    } else if (mode === "command") {
      const before = `❯ :${[...this.s.input].slice(0, this.s.cursor ?? this.s.input.length).join("")}`;
      const text = `❯ :${this.s.input}`;
      rows.push(clip(`${prompt}${text.slice(1)}`, w));
      cursor = { at: 0, col: Math.min(cols(before), w - 1) };
    } else if (mode === "help" || mode === "palette") {
      rows.push(clip(`${prompt} ${p(DIM, KEYS.filter((k) => k.mode === mode).map((k) => `${k.key} ${k.label}`).join(" · "))}`, w));
    } else rows.push(clip(`${prompt} ${p(DIM, this.hints(Math.max(0, w - 2)))}`, w));
    let label = "";
    let lc = 32;
    if (n) {
      label = n.text;
      lc = n.kind === "error" ? 31 : n.kind === "warn" ? 33 : 36;
    } else if (writing) {
      if (ending) { label = "쓰기 · 끝으로 보냄 (q ok) · Enter 확정 · Ctrl+J 줄 바꿈 · Esc 그만"; lc = 33; }
      else if (qs.length > 1) {
        const lines = this.s.input.split("\n");
        const steps = qs.map((_, k) => `${k + 1} ${this.qname(qs, k)}${lines.some((l) => l.startsWith(`- ${this.qname(qs, k)}:`)) ? "✓" : ""}`).join(" · ");
        label = `쓰기 · ${steps} · Enter 보내기 · Ctrl+J 줄 바꿈 · Tab 질문 이동 · Esc 그만`;
      } else if (this.s.botPrefilled) {
        label = "쓰기 · 봇 추천 채움 · Enter 보내기 · Ctrl+J 줄 바꿈 · Ctrl+U 지우기 · Esc 그만";
      } else {
        label = "쓰기 · Enter 보내기 · Ctrl+J 줄 바꿈 · Esc 그만 · 쓴 글을 바꾸지 않고 보낸다";
      }
    } else if (mode === "pr" && this.s.pr) {
      const pr = this.s.pr;
      if (pr.loading) { label = `${refOf(pr.card)} PR 상태 읽는 중`; lc = DIM; }
      else if (pr.running) { label = `${refOf(pr.card)} PR 실행 중`; lc = 33; }
      else if (pr.error) { label = `${refOf(pr.card)} PR 상태를 읽지 못했다 · ${pr.error}`; lc = 31; }
      else if (pr.state) {
        const st = pr.state, pv = st.pr ?? {}, it = this.item(pr.card);
        const branch = pv.head_branch && pv.base ? `${pv.head_branch}→${pv.base}` : null;
        const stat = pv.additions != null ? `+${pv.additions}/-${pv.deletions ?? 0}${pv.files ? ` · ${pv.files.length}파일` : ""}` : null;
        const verdict = `판정 ${it?.check?.verdict ?? "없음"}`;
        const mText = st.action === "merge" && pr.method ? pr.method : null;
        label = [pv.number ? `PR #${pv.number}` : it?.pr ? prOf(it.pr) : null, branch, stat, verdict, mText].filter(Boolean).join(" · ");
        lc = this.prBlockedReason() ? 31 : 33;
      }
    } else if ((mode === "dest" || mode === "destname") && this.s.dest) {
      const d = this.s.dest;
      label = d.error ? `가지 목록 못 읽음 · ${d.error}` : `${d.line.topic} 줄기 행선지 · ${d.line.stem.branch}`;
      lc = d.error ? 31 : 33;
    } else if (cur?.auto) {
      const a = this.autoPicked();
      label = `자동 · 고른 일 ${a?.queue ? `${a.queue}/${a.id}` : `q 체크아웃 · ${a?.machine ?? ""}`}`;
      lc = DIM;
    } else if (cur?.fromAuto) {
      label = "자동 목록에서 열었다 · Esc 로 자동 목록에 돌아간다";
      lc = 36;
    } else if (this.s.stickyWarn && !L) {
      label = `${this.s.stickyWarn} · Esc 지우기`;
      lc = 33;
    }
    const rc = writing ? (ending ? 33 : 32) : DIM;
    if (L && mode !== "dest" && mode !== "destname") {
      const to = this.lineTo(L, lineWriting ? this.s.input : "");
      const recv = to.bad ? `받는 카드 없음 · ${to.bad} 은 줄기 밖 번호라 보내지 않는다` : `받는 카드 ${to.card?.id ?? "없음"}`;
      const tail = n ? n.text : lineWriting && ending ? "끝으로 보냄 (q ok) · Enter 확정 · Esc 그만" : lineWriting && !to.bad ? "앞에 「번호:」를 쓰면 그 카드로 · Enter 보내기 · Esc 그만" : "";
      label = [recv, tail].filter(Boolean).join(" · ");
      if (!n) lc = to.bad || ending ? 33 : lineWriting ? 32 : DIM;
    }
    const rule = (info = "") => {
      const right = info ? ` ${info} ` : "";
      if (!label && !right) return p(rc, "─".repeat(w));
      const lab = label ? clip(` ${label} `, Math.max(0, w - 2 - cols(right))) : "";
      return p(rc, label ? "─" : "") + p(lc, lab) + p(rc, "─".repeat(Math.max(0, w - (label ? 1 : 0) - cols(lab) - cols(right) - (right ? 1 : 0)))) + p(DIM, right) + p(rc, right ? "─" : "");
    };
    return { rows, rule, cursor };
  }
  // 카드 판(모달 안): 고른 카드의 머리, 빈 줄, 대화, (보낸 답·보낼 말), 입력 자리. 줄은 w 칸 안이다.
  // 카드는 e 로 펼치기 전까지 머리·점검 칸·대화·보낼 말 대신 첫 화면(briefLines)만 쓴다. 보낸 답 줄과 입력 자리는 그대로다.
  // 대화가 남는 줄에 들어가면 위에서부터 쓰고, 넘치면 최신이 보이게 아래를 맞추고 j/k 로 넘긴다(크게 볼 때).
  // 줄기 머리줄이면 머리 자리가 lineTop(머리·그림·정할 것·기다리는 것), 대화가 줄기 대화, 보낸 답은 묶음 카드에 보낸 것이다(「나 → 160」).
  rightPane(w, h) {
    const cur = this.cur(), L = cur?.head ? cur.line : null;
    const input = this.inputArea(w, cur);
    const bottomN = 1 + input.rows.length;
    if (cur?.auto) {
      const v = this.autoView(w, Math.max(0, h - bottomN));
      const lines = [...v.lines, ...Array(Math.max(0, h - bottomN - v.lines.length)).fill(""), input.rule(v.info), ...input.rows].slice(-h);
      while (lines.length < h) lines.unshift("");
      const cursor = input.cursor ? { row: h - input.rows.length + input.cursor.at, col: Math.min(input.cursor.col, w - 1) } : null;
      return { lines: lines.map((l) => clip(l, w)), cursor };
    }
    const brief = !L && this.folded(cur);
    const box = L || brief ? [] : this.checkLines(cur, w);
    const head = L ? this.lineTop(L, w) : brief ? this.briefLines(cur, w) : [...this.headLines(cur, w), ...(box.length ? ["", ...box] : [])];
    const top = (head.length ? (L ? head : [...head, ""]) : []).slice(0, Math.max(0, h - bottomN));
    const chat = L ? { body: this.lineChat(L, w), pin: [] } : this.chatLines(cur, w);
    const { autoLine, inChat } = chat, body = brief ? [] : chat.body, queued = brief ? [] : chat.pin;
    const mine = new Set(L ? lineCards(L).map(keyOf) : cur?.card ? [keyOf(cur.card)] : []);
    const sends = this.sends.filter((e) => mine.has(e.key) && !inChat?.has(e)).flatMap((e) => {
      // 보낸 줄 이름은 이 관제판이 보내는 이름(ctx.from)이다. 대화에 남는 답의 이름과 같다.
      const me = FROM_NAME[this.ctx.from] ?? WHO.answer[0];
      const hm = this.ctx.fmt.hm(e.at), what = `${e.how === "ok" ? `${me}(끝으로)` : me}${L ? ` → ${e.card.id}` : ""}`;
      const r = this.receipt(e);
      // 쌓인 말은 본문이 「보낼 말」 묶음에 있어 머리줄만 둔다.
      const queuedNow = e.status === "got" && !L && queuedHas(this.chats.get(e.key)?.chat ?? {}, e);
      return [...wrapText(`${what} · ${hm} ${r.text}`, w).map((l) => this.paint(r.color, l)), ...(queuedNow ? [] : wrapText(e.text.split("\n")[0], w))];
    });
    const avail = Math.max(0, h - bottomN - top.length);
    // 대화 아래에 고정하는 줄: 보낸 답, 「보낼 말」 묶음. 묶음은 남는 줄의 절반까지 쓴다.
    // 넘치면 말마다 머리줄과 본문 첫 줄(「…」)만 두고, 그래도 넘치면 최근 말부터 둔다. 묶음 머리의 수는 그대로다.
    const half = Math.max(2, Math.floor(avail / 2));
    let pin = queued.flat();
    if (pin.length > half) {
      const msgs = queued.slice(1).map(([hd, ...b]) => [hd, ...(b.length ? [clip(b.length > 1 ? `${b[0]} …` : b[0], w)] : [])]);
      const keep = [];
      let n = 1;
      for (let k = msgs.length - 1; k >= 0 && n + msgs[k].length <= half; k--) { keep.unshift(msgs[k]); n += msgs[k].length; }
      pin = [...queued[0], ...keep.flat()];
    }
    let fixed = [...sends, ...pin];
    if (fixed.length && body.length) fixed = ["", ...fixed];
    fixed = fixed.slice(-avail);
    if (!avail) fixed = [];
    const room = Math.max(0, avail - fixed.length);
    const maxScroll = Math.max(0, body.length - room);
    // 자동 목록에서 연 카드: 처음 그릴 때 펼친 자동 블록이 판 안에 들게 한 번 넘긴다. 그 뒤는 j/k 대로다.
    const fa = cur?.fromAuto;
    if (fa && !brief && !fa.scrolled && autoLine != null) { fa.scrolled = true; if (autoLine < body.length - room) this.s.chatScroll = Math.max(0, body.length - autoLine - room); }
    if (this.s.chatScroll > maxScroll) this.s.chatScroll = maxScroll;
    const end = body.length - this.s.chatScroll;
    const shown = body.slice(Math.max(0, end - room), end);
    const above = Math.max(0, end - room), below = this.s.chatScroll;
    const info = [above ? `위 ${above}줄` : "", below ? `아래 ${below}줄` : ""].filter(Boolean).join(" · ");
    const lines = [...top, ...shown, ...Array(Math.max(0, room - shown.length)).fill(""), ...fixed, input.rule(info), ...input.rows].slice(-h);
    while (lines.length < h) lines.unshift("");
    const cursor = input.cursor ? { row: h - input.rows.length + input.cursor.at, col: Math.min(input.cursor.col, w - 1) } : null;
    return { lines: lines.map((l) => clip(l, w)), cursor };
  }
  header(w) {
    const t = new Date(now()), self = this.ctx.self;
    const ago = (at) => { const s = Math.max(0, Math.round((now() - at) / 1000)); return s < 60 ? `${s}초 전` : `${Math.round(s / 60)}분 전`; };
    const ms = [`${this.paint(32, "●")} ${self} 실시간`];
    const seen = new Set([self]);
    for (const m of this.d.machines) {
      if (seen.has(m.name)) continue;
      seen.add(m.name);
      const r = this.d.remote.get(m.name);
      if (m.state !== "connected" || r?.error) ms.push(`${this.paint(31, "○")} ${m.name} 못 닿음`);
      else if (r?.snap) ms.push(`${this.paint(32, "●")} ${m.name} ${ago(r.at)}`);
      else ms.push(`${this.paint(DIM, "◌")} ${m.name} 읽는 중`);
    }
    for (const m of this.d.termMachines) if (!seen.has(m.name) && m.state !== "connected") { seen.add(m.name); ms.push(`${this.paint(31, "○")} ${m.name} 못 닿음`); }
    const left = `${this.paint(1, `관제판 ${t.toTimeString().slice(0, 8)}`)} ${ms.join(" ")}`;
    const right = this.paint(DIM, "Ctrl+K 명령 · ? 키");
    const gap = w - cols(left) - cols(right);
    return gap >= 2 ? `${left}${" ".repeat(gap)}${right}` : pad(left, w);
  }
  paletteView(body, w, h) {
    const es = this.entries();
    if (this.s.pal >= es.length) this.s.pal = Math.max(0, es.length - 1);
    const bw = Math.min(w, 120), iw = bw - 4;
    const rows = Math.max(1, Math.min(es.length || 1, h - 5));
    const start = Math.max(0, Math.min(this.s.pal - Math.floor(rows / 2), es.length - rows));
    // 칸 너비는 글에 맞춘다: 할 일, 키, :명령, 덧말(기기·판정·못 하는 까닭).
    const widest = (f, cap) => Math.min(cap, Math.max(4, ...es.map((e) => cols(f(e)))));
    const c1 = widest((e) => `${e.id} ${e.label}`, Math.floor(iw * 0.4)), c2 = widest((e) => e.key, 6), c3 = widest((e) => e.cmd, Math.floor(iw * 0.3));
    const c4 = Math.max(0, iw - c1 - c2 - c3 - 3);
    const lines = [];
    const before = `Ctrl+K › ${[...this.s.input].slice(0, this.s.cursor ?? this.s.input.length).join("")}`;
    const input = `Ctrl+K › ${this.s.input}`;
    lines.push(this.paint("1;34", input));
    if (!es.length) lines.push(this.paint(DIM, "맞는 일 없음"));
    es.slice(start, start + rows).forEach((e, k) => {
      const sel = start + k === this.s.pal;
      const text = `${pad(`${e.id} ${e.label}`, c1)} ${pad(e.key, c2)} ${pad(e.cmd, c3)} ${pad(e.note, c4)}`;
      lines.push(sel ? (this.color ? `\x1b[7m${pad(text, iw)}\x1b[0m` : `›${clip(text, iw - 1)}`) : e.off ? this.paint(DIM, text) : text);
    });
    lines.push(this.paint(DIM, "↑↓ 고르기 · Enter 실행 · Esc 닫기 · 왼쪽 키를 외우면 다음엔 바로 누른다"));
    const bh = Math.min(h, lines.length + 2);
    const boxLines = this.box("명령판", lines, bw, bh, { focus: true });
    const out = [...body];
    boxLines.forEach((l, k) => { if (k < out.length) out[k] = pad(l, w); });
    return { lines: out, cursor: { row: 1, col: Math.min(2 + cols(before), bw - 3) } };
  }
  helpView(w, h) {
    const lines = [];
    for (const mode of ["view", "write", "pr", "reserve", "dest", "destname", "palette", "command", "confirm", "dropstem", "help", "chief", "*"]) {
      lines.push(this.paint(1, `[${MODES[mode]}]`));
      for (const k of KEYS.filter((x) => x.mode === mode)) lines.push(`  ${pad(k.key, 8)}  ${k.label}`);
    }
    lines.push(this.paint(1, "[:명령]"));
    for (const c of COMMANDS) lines.push(`  ${c.cmd} — ${c.label}`);
    lines.push(this.paint(1, "[점 색]"));
    for (const g of GROUPS) lines.push(`  ${this.paint(g.color, "●")} ${g.name}`);
    lines.push(this.paint(1, "[기기]"));
    lines.push(`  ${this.ctx.self} · 실시간 (카드 파일이 바뀌면 바로)`);
    for (const [name, r] of this.d.remote) lines.push(`  ${name} · ${r.error ? `못 닿음 · ${r.error}` : r.snap ? `${this.every}초마다 읽음` : "읽는 중"}`);
    for (const m of this.d.machines) if (m.state !== "connected" && m.name !== this.ctx.self) lines.push(`  ${m.name} · 못 닿음 · ${m.state}`);
    const a = this.d.model?.agents;
    if (a) lines.push(`  큐 밖 에이전트 ${a.total} · 질문·오류 ${a.stuck}`);
    const iw = w - 4, ih = h - 2;
    const colW = 44, ncol = Math.max(1, Math.min(3, Math.floor(iw / colW)));
    const per = Math.max(ih, Math.ceil(lines.length / ncol));
    const grid = [];
    for (let r = 0; r < per; r++) {
      let row = "";
      for (let c = 0; c < ncol; c++) { const l = lines[c * per + r]; if (l == null) break; row += c < ncol - 1 ? pad(l, Math.floor(iw / ncol)) : l; }
      grid.push(row);
    }
    this.s.help = Math.min(this.s.help, Math.max(0, grid.length - ih));
    return this.box("키 목록 · ? 나 Esc 로 닫는다", grid.slice(this.s.help, this.s.help + ih), w, h, { focus: true });
  }
  // 창: 머리 줄, 그 아래 목록과 입력 자리. 줄은 W-1 칸이다(머리 줄만 W 칸).
  // 열기(Enter·z)는 카드 판을 목록 위 모달 상자로 띄운다. 80칸 아래 창은 상자 없이 창 전체다. 답을 쓰면 연다.
  // 키 목록(?)도 맨 아래 입력 자리를 남긴다. 입력줄은 어느 모드에서나 맨 아래에 있다.
  render(W, H, { reuseBody = false } = {}) {
    this.width = W;
    this.height = H;
    const header = this.header(W);
    const bodyH = Math.max(0, H - 1);
    let body, cursor = null;
    if (reuseBody && this.bodyCache && this.bodyCache.ver === this.ver && this.bodyCache.W === W && this.bodyCache.H === H) {
      body = this.bodyCache.body;
      cursor = this.bodyCache.cursor;
    } else {
      if (this.s.mode === "chief") {
        this.layout = null;
        const v = this.chiefView(W, bodyH);
        body = v.lines; cursor = v.cursor;
      }
      else if (this.s.mode === "help") {
        this.layout = null;
        const input = this.inputArea(W - 1, this.cur());
        body = [...this.helpView(W, Math.max(0, bodyH - 1 - input.rows.length)), input.rule(), ...input.rows];
      }
      else if (this.s.zoom && (W < 80 || bodyH < 12)) { this.layout = { lw: 0, rowMap: new Map() }; const r = this.rightPane(W - 1, bodyH); body = r.lines; cursor = r.cursor; }
      else if (this.s.zoom) {
        // 모달: 뒤 목록은 흐리게 두고 양옆 mx 칸을 남긴 상자 안에 카드 판을 그린다. 높이는 머리 줄 아래 전부다.
        const mx = Math.min(6, Math.floor((W - 1) / 20)), bw = W - 1 - 2 * mx, bh = bodyH;
        const back = this.listView(W - 1, bodyH).map((l) => this.paint(DIM, strip(l)));
        const r = this.rightPane(bw - 4, bh - 2);
        const c = this.cur();
        const t = !c ? "고른 줄 없음" : c.auto ? "자동으로 한 일" : c.head ? "줄기" : c.qhead ? "큐" : this.curCard() ? `카드 ${this.curCard().id}` : "에이전트";
        const boxed = this.box(`${t} · Esc 닫기`, r.lines, bw, bh, { focus: true });
        const side = (l) => this.paint(DIM, pad(wrap(strip(l), mx)[0], mx));
        body = back.map((l, i) => `${side(l)}${boxed[i]}${" ".repeat(mx)}`);
        this.layout = { lw: 0, rowMap: new Map() };
        if (r.cursor) cursor = { row: 1 + r.cursor.row, col: mx + 2 + r.cursor.col };
      } else {
        const input = this.inputArea(W - 1, this.cur());
        const list = this.listView(W - 1, Math.max(0, bodyH - 1 - input.rows.length));
        this.layout = { lw: W - 1, rowMap: this._lastRowMap ?? new Map() };
        body = [...list, input.rule(), ...input.rows].slice(-bodyH);
        if (input.cursor) cursor = { row: bodyH - input.rows.length + input.cursor.at, col: input.cursor.col };
      }
      if (this.s.mode === "palette") { const p = this.paletteView(body, W, bodyH); body = p.lines; cursor = p.cursor; }
      this.bodyCache = { ver: this.ver, W, H, body, cursor };
    }
    const rows = [header, ...body.slice(0, bodyH)];
    while (rows.length < 1 + bodyH) rows.push("");
    if (cursor) cursor = { row: 1 + cursor.row, col: cursor.col };
    return { rows: rows.map((r) => clip(r, W)), cursor };
  }
}

// ---------- 터미널 ----------
export function runTui(ctx, opts) {
  const links = opts?.links !== undefined ? opts.links : Boolean(opts?.color);
  const b = new Board(ctx, { ...opts, links, chatDebounceMs: opts?.chatDebounceMs ?? 60 });
  const out = process.stdout, inp = process.stdin;
  const mouse = opts?.mouse !== false;
  let prev = [], lastSig = null, alive = true;
  let watcher = null, debTimer = null, everyTimer = null, sigTimer = null, pollTimer = null, escTimer = null;
  const size = () => ({ W: out.columns || 80, H: out.rows || 24 });
  const restore = () => {
    if (!alive) return;
    alive = false;
    clearTimeout(debTimer); clearTimeout(escTimer); clearTimeout(b.chatTimer);
    clearInterval(everyTimer); clearInterval(sigTimer); clearInterval(pollTimer);
    try { watcher?.close(); } catch {}
    try { inp.setRawMode(false); } catch {}
    out.write(`${b.color ? "\x1b[0m" : ""}${mouse ? "\x1b[?1006l\x1b[?1000l" : ""}\x1b[?2004l\x1b[?25h\x1b[?1049l`);
  };
  const draw = (full = false, reuseBody = false) => {
    if (!alive) return;
    const { W, H } = size();
    let r;
    try { r = b.render(W, H, { reuseBody }); } catch (e) { restore(); process.stderr.write(`q watch: 그리지 못했다: ${e.stack ?? e}\n`); process.exit(1); }
    let buf = full ? "\x1b[2J" : "";
    if (full) prev = [];
    // 줄을 먼저 지우고 쓴다. 끝 칸까지 쓴 뒤 지우면(EL) 터미널이 끝 칸 글자를 지운다.
    const reset = b.color ? "\x1b[0m" : "";
    r.rows.forEach((row, i) => { if (row !== prev[i]) buf += `\x1b[${i + 1};1H\x1b[2K${row}${reset}`; });
    for (let i = r.rows.length; i < prev.length; i++) buf += `\x1b[${i + 1};1H\x1b[2K`;
    prev = r.rows;
    buf += r.cursor ? `\x1b[${r.cursor.row + 1};${r.cursor.col + 1}H\x1b[?25h` : "\x1b[?25l";
    out.write(buf);
  };
  b.draw = () => draw();
  b.quit = () => { restore(); process.exit(0); };
  process.on("exit", restore);
  for (const sig of ["SIGTERM", "SIGHUP"]) process.on(sig, () => { restore(); process.exit(0); });
  out.write(`\x1b[?1049h\x1b[?25l\x1b[?2004h${mouse ? "\x1b[?1000h\x1b[?1006h" : ""}`);
  inp.setRawMode(true);
  inp.setEncoding("utf8");
  const reader = new KeyReader();
  const press = (keys) => { for (const k of keys) b.key(k); draw(); };
  inp.on("data", (d) => {
    clearTimeout(escTimer);
    press(reader.feed(d));
    if (reader.pending) escTimer = setTimeout(() => press(reader.flush()), 40);
  });
  inp.resume();
  out.on("resize", () => draw(true));
  lastSig = ctx.sig();
  b.readLocal();
  b.loadChat();
  draw(true);
  b.readRemote();
  const checkSig = () => {
    if (!alive) return;
    const s = ctx.sig();
    if (s !== lastSig) { lastSig = s; b.localChanged(); draw(); }
  };
  try {
    if (ctx.home && fs.existsSync(ctx.home)) {
      watcher = fs.watch(ctx.home, { recursive: true }, () => {
        clearTimeout(debTimer);
        debTimer = setTimeout(checkSig, 80);
      });
      watcher.on?.("error", () => { try { watcher?.close(); } catch {} watcher = null; });
    }
  } catch { watcher = null; }
  // 다른 기기는 every 초마다. 이 기기는 파일 감시(80ms 디바운스) + 안전 백업 주기.
  everyTimer = setInterval(() => { b.readLocal(); b.loadChat(true); b.readRemote(); b.refreshHeads(true); draw(); }, Math.max(1, opts.every) * 1000);
  sigTimer = setInterval(checkSig, watcher ? 1500 : 500);
  pollTimer = setInterval(() => { const did = b.pollReads(); draw(false, !did); }, 1000);
  return b;
}
