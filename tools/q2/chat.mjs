// q2 card conversation: per-card chat store + terminal rendering of bubbles.
// Event -> bubble logic lives in bubbles.mjs (pure); this file keeps one state per view
// (card ID, `_stem/<topic>` or `_global`), tracks the last seq for reconnects, fires the
// and paints bubbles as ANSI lines.
import { imagePaths, pngOf, cellsOf } from './img.mjs';
import { GLOBAL, queuedFor, initialChat, chatReducer, belongs, groupBubbles, foldLabel, toolTitle } from './bubbles.mjs';

export { GLOBAL };
export const isStem = (card) => typeof card === 'string' && card.startsWith('_stem/');
// Sidebar labels: `_global` is the top "전체" row, `_stem/<topic>` is a stem head line.
export const viewLabel = (card) => (card === GLOBAL ? '전체' : isStem(card) ? `작업 묶음 ${card.slice(6)}` : card);

// load(card, after) -> records (e.g. agent.readEvents(file, {after, card}) or a daemon fetch).
// 대화를 열기만 해서는 에이전트에 아무것도 보내지 않는다(Linear·Copilot 처럼 부를 때만 돈다).
//   카드 맥락은 q2d 가 주인 말 앞에 다는 「[대화 <카드> · 줄기 <토픽>]」 머리가 준다.
export function createChatStore({ load = () => [] } = {}) {
  const chats = new Map();
  const expanded = new Set();
  let current = GLOBAL, lastSeq = 0;
  const bump = (r) => { if (r.seq != null && r.seq > lastSeq) lastSeq = r.seq; };

  function stateOf(card) {
    if (!chats.has(card)) {
      let s = initialChat(card);
      for (const r of load(card, 0) || []) if (belongs(r, card)) { bump(r); s = chatReducer(s, r); }
      // 지난 기록의 대기·하는 중은 다른 카드로 끝났을 수 있다. 열 때는 비우고 살아 있는 사건으로 채운다.
      chats.set(card, { ...s, busy: false, queued: [] });
    }
    return chats.get(card);
  }

  return {
    get current() { return current; },
    get lastSeq() { return lastSeq; },
    expanded,
    // 보는 대화를 바꾼다. 보기만 한다.
    open(card = GLOBAL) {
      current = card;
      return stateOf(card);
    },
    // A live record from q2d. Goes only to its own card's state; cards not loaded yet are
    // read from the log on open. Returns true when the current view changed.
    ingest(rec) {
      if (!rec || !rec.card) return false;
      bump(rec);
      // pi 의 대기 줄과 멈춤은 에이전트 하나의 것이다. 다른 카드 화면에도 빠진 말·끝남을 반영한다.
      let other = false;
      const ev = rec.src === 'pi' ? rec.event : null;
      if (ev?.type === 'queue_update' || ev?.type === 'agent_settled') {
        const left = ev.type === 'queue_update' ? [...(ev.steering || []), ...(ev.followUp || [])] : [];
        for (const [card, st] of chats) {
          if (card === rec.card) continue;
          const queued = ev.type === 'queue_update' ? queuedFor(card, left) : [];
          const busy = ev.type === 'agent_settled' ? false : st.busy;
          if (queued.join('\n') !== (st.queued || []).join('\n') || busy !== st.busy) {
            chats.set(card, { ...st, queued, busy });
            if (card === current) other = true;
          }
        }
      }
      const s = chats.get(rec.card);
      if (!s) return other;
      const next = chatReducer(s, rec);
      chats.set(rec.card, next);
      return other || (next !== s && rec.card === current);
    },
    // Reconnect: ask q2d only for what came after the last seq we saw.
    attachMsg() { return { type: 'attach', after: lastSeq, card: current }; },
    state(card = current) { return stateOf(card); },
    get expandedSize() { return expanded.size; },
    toggle(id) { if (expanded.has(id)) expanded.delete(id); else expanded.add(id); },
    render(opts = {}) { return renderChat(stateOf(current), { expanded, ...opts }); },
  };
}

// ---- 고르기 ---------------------------------------------------------------------------
// 에이전트가 답의 맨 끝에 선택지를 정해진 꼴로 쓰면(q2-soul.md 「고를 것」) 주인이 숫자 키로 고른다.
//   <물음 한 줄>
//   1 <선택지> (추천)
//     → <누르면 일어날 일>
//   2 <선택지>
// 「1.」「1)」도 받는다. 2~4개, 번호는 1부터 이어진다. ``` 펜스 안의 번호 줄은 그림이라 보지 않는다.
export function choicesOf(text) {
  const lines = String(text ?? '').replace(/\s+$/, '').split('\n');
  let fence = false;
  for (const l of lines) if (/^\s*```/.test(l)) fence = !fence;
  if (fence || /^\s*```/.test(lines.at(-1) ?? '')) return [];
  const out = []; let effect = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (/^\s*```/.test(l)) break;
    const e = /^\s+→\s*(.+)$/.exec(l);
    if (e && !effect) { effect = e[1].trim(); continue; }
    const o = /^\s*([1-9])[.)]?\s+(\S.*)$/.exec(l);
    if (!o) break;
    const rec = /\s*\(추천\)\s*$/.test(o[2]);
    out.unshift({ n: Number(o[1]), label: o[2].replace(/\s*\(추천\)\s*$/, '').trim(), effect, rec });
    effect = '';
  }
  if (effect || out.length < 2 || out.length > 4 || out.some((c, i) => c.n !== i + 1)) return [];
  return out;
}
// 지금 고를 수 있는 선택지: 에이전트가 쉬고 있고, 대화의 마지막 말이 에이전트의 답일 때만이다.
const TALK = new Set(['user', 'agent', 'ask', 'error']);
export function pickOf(state) {
  if (!state || state.busy || state.live || (state.queued || []).length) return [];
  const last = [...(state.bubbles || [])].reverse().find((b) => TALK.has(b.kind));
  return last?.kind === 'agent' ? choicesOf(last.text) : [];
}
// 입력줄이 비었거나 채운 선택지 그대로일 때 누른 숫자 키 → 입력줄에 채울 글. 아니면 null(그 키는 글자다). 보내는 것은 Enter 다.
const fillOf = (c) => `${c.n} ${c.label}`;
const canPick = (choices, input) => input === '' || choices.some((c) => fillOf(c) === input);
export function pickKey(state, input, key) {
  if (!/^[1-9]$/.test(String(key ?? ''))) return null;
  const choices = pickOf(state);
  if (!canPick(choices, input)) return null;
  const c = choices.find((x) => x.n === Number(key));
  return c ? fillOf(c) : null;
}
// ↑↓: 선택지를 차례로 입력줄에 채운다. 빈 입력줄에서 ↓ 는 첫째, ↑ 는 마지막이다. 끝에서 멈춘다. 직접 쓰는 중이면 null.
export function pickCycle(state, input, dir = 1) {
  const choices = pickOf(state);
  if (!choices.length || !canPick(choices, input)) return null;
  const i = choices.findIndex((c) => fillOf(c) === input);
  const j = i < 0 ? (dir > 0 ? 0 : choices.length - 1) : Math.max(0, Math.min(choices.length - 1, i + dir));
  return fillOf(choices[j]);
}
// 폰 단추 줄: 선택지마다 [단추 글, 누를 키]. 글은 폭(W - 4)에서 자른다. 직접 쓰는 중에는 없다.
export function pickButtons(state, input, W = 40) {
  const choices = pickOf(state);
  if (!canPick(choices, input)) return [];
  return choices.map((c) => [clip(`${fillOf(c)}${c.rec ? ' (추천)' : ''}`, Math.max(6, W - 4)), String(c.n)]);
}
export const pickHint = (choices) => (choices?.length ? `↑↓ 나 ${choices.length === 2 ? '1·2' : `1~${choices.length}`} 고르기 · 쓰면 직접 답` : '');

// 폰 단추 줄: [글, 누르면 할 일] 을 폭에 맞춰 줄로 나눈다. ['\n'] 은 줄을 바꾼다(단추가 아니다).
// hits 는 누른 자리를 단추로 찾는 표다(줄 0부터, 칸 1부터).
export function barLines(items, W) {
  const lines = [], hits = [];
  let line = '', x = 1;
  const flush = () => { if (line) lines.push(line); line = ''; x = 1; };
  for (const [label, run] of items) {
    if (label === '\n') { flush(); continue; }
    const w = strWidth(label) + 2;
    if (x > 1 && x + 1 + w > W) flush();
    line += ' \x1b[7m ' + label + ' \x1b[0m';
    hits.push({ row: lines.length, x0: x + 1, x1: x + w, run });
    x += 1 + w;
  }
  flush();
  return { lines, hits };
}

// 화면 오른쪽 위에 단추를 한 줄에 하나씩 세로로 쌓는다. 단추 폭은 가장 넓은 글에 맞추고 오른쪽 끝에서 한 칸 띄운다.
// box 면 단추마다 테두리를 두른다(3줄). gap 이면 단추 사이에 빈 줄을 둔다.
// width 는 앞뒤 빈칸을 더한 칸 수다. hits 는 누를 수 있는 줄마다 하나다(row 는 판 맨 위 줄부터 센다).
export function sideColumn(items, { gap = false, box = false } = {}) {
  items = items.filter(([label]) => label !== '\n');
  if (!items.length) return { width: 0, cells: [], hits: [] };
  const w = Math.max(...items.map(([label]) => strWidth(label))) + 2;
  const width = w + (box ? 4 : 2), blank = ' '.repeat(width);
  const cells = [], hits = [];
  items.forEach(([label, run], i) => {
    if (i && gap) cells.push(blank);
    const text = ` ${label}${' '.repeat(w - 2 - strWidth(label))} `;
    const rows = box ? [` \x1b[90m╭${'─'.repeat(w)}╮\x1b[0m `, ` \x1b[90m│\x1b[0m\x1b[1m${text}\x1b[0m\x1b[90m│\x1b[0m `, ` \x1b[90m╰${'─'.repeat(w)}╯\x1b[0m `]
      : [` \x1b[7m${text}\x1b[0m `];
    for (const r of rows) { hits.push({ row: cells.length, run }); cells.push(r); }
  });
  return { width, cells, hits };
}

// ---- rendering ----------------------------------------------------------------------

const wide = (cp) => (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3)
  || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60)
  || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || cp >= 0x20000;
export const strWidth = (s) => { let w = 0; for (const ch of s) w += wide(ch.codePointAt(0)) ? 2 : 1; return w; };

// 입력줄: 목록 맨 아래와 대화 아래가 같이 쓴다. 「> 」 뒤에 글과 커서 칸(반전 빈칸)을 둔다.
//   여러 줄이면 이어지는 줄은 두 칸 들여 쓰고, max 줄을 넘으면 앞쪽을 「… 위 N줄」로 접는다. hint 는 커서 뒤 회색 안내다.
//   caret 은 커서 칸의 자리다(row 는 lines 안 줄, col 은 0부터 센 칸).
export function promptLines(text, { width, color = true, hint = '', max = Infinity } = {}) {
  const gray = (s) => (color ? `\x1b[90m${s}\x1b[0m` : s);
  const rows = [];
  for (const para of String(text ?? '').split('\n')) { const w = wrap(para, Math.max(1, width - 3)); (w.length ? w : ['']).forEach((l) => rows.push(l)); }
  const col = 2 + strWidth(rows[rows.length - 1]);
  rows[rows.length - 1] += (color ? '\x1b[7m \x1b[0m' : '') + (hint ? ` ${gray(hint)}` : '');
  const hidden = Math.max(0, rows.length - max);
  const lines = rows.slice(hidden).map((l, i) => (i === 0 && !hidden ? `${gray('>')} ` : '  ') + l);
  if (hidden) lines.unshift(gray(`  … 위 ${hidden}줄 · 모두 ${String(text).split('\n').length}줄`));
  return { lines, caret: { row: lines.length - 1, col } };
}

export function wrap(text, width) {
  const out = [];
  for (const para of String(text).replace(/\t/g, '  ').split('\n')) {
    let line = '', w = 0;
    for (const ch of para) {
      const cw = wide(ch.codePointAt(0)) ? 2 : 1;
      if (w + cw > width && line) { out.push(line); line = ''; w = 0; }
      line += ch; w += cw;
    }
    out.push(line);
  }
  return out;
}

// 에이전트 글을 터미널용으로: 코드 펜스 줄 빼기, **굵게**·`코드`·# 제목 표시 걷기.
export const plain = (t) => String(t ?? '').split('\n').filter((l) => !/^\s*```/.test(l))
  .map((l) => l.replace(/^#{1,6}\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`\n]+)`/g, '$1')).join('\n').replace(/\n{3,}/g, '\n\n');

// 에이전트 글 → [{fig, text}] 조각. ``` 펜스 안은 그림(fig)이다: 줄을 접지 않고 글자 그대로 그린다.
export function splitFigures(t) {
  const out = []; let cur = [], fig = false;
  const flush = () => { const text = cur.join('\n'); if (fig || text.trim()) out.push({ fig, text: fig ? text : plain(text).trim() }); cur = []; };
  for (const l of String(t ?? '').split('\n')) {
    if (/^\s*```/.test(l)) { flush(); fig = !fig; continue; }
    cur.push(l);
  }
  flush();
  return out.filter((x) => x.fig ? x.text.trim() : x.text);
}

// 목록·판에서 누른 일의 기록(「사이드바 반영: q pr … → 결과」)을 누른 단추 이름과 결과만 남겨 보인다. q 명령은 숨긴다.
const SYS_LABEL = { 반영: '내보내기', 다시: '고쳐 달라고 하기' };
export const sysText = (t) => { const m = /^사이드바 ([^:]+): q .*? → ([\s\S]*)$/.exec(String(t ?? '')); return m ? `${SYS_LABEL[m[1]] ?? m[1]} → ${m[2]}` : String(t ?? ''); };
const STATUS = { pending: '·', running: '…', completed: '✓', failed: '✗', orphaned: '?' };
const clip = (s, n) => (strWidth(s) > n ? wrap(s, Math.max(1, n - 1))[0] + '…' : s);

// state -> string[] (one terminal row each). opts: {width, expanded:Set<id>, color, tools}
// 대화만 그린다: 사람 말 · 에이전트 말 · 묻기 · 큐 소식 · 사이드바 조작 한 줄.
// 도구 호출·생각·맥락 주입은 대화가 아니라 그리지 않는다(tools:true 면 접힌 한 줄로 보인다).
// 주인 말 띠 바탕. 256색(48;5;N)은 터미널마다 회색 칸을 테마에 맞춰 바꿔 어둡게 나오기도 한다. pi 처럼 24비트 색을 쓰고 글자색은 터미널 기본에 맡긴다.
// 어두운 터미널이면 Q2_USER_BG 로 덮는다(SGR 글, 예: 48;2;48;52;64).
const USER_BG = () => (/^[\d;]+$/.test(process.env.Q2_USER_BG ?? '') ? process.env.Q2_USER_BG : '48;2;232;232;232');
const hm = (ts) => { const d = new Date(ts); if (!ts || Number.isNaN(d.getTime())) return ''; return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
// 그림 자리 표시 줄: 「IMG_MARK 경로 칸 줄」. 앱이 이 줄 자리에 kitty 그림을 놓고 줄은 비워 그린다. 이어지는 rows-1 줄은 빈 줄이다.
export const IMG_MARK = '\u0000img ';
export const parseImgMark = (l) => { const m = /^\u0000img (\S+) (\d+) (\d+)$/.exec(l); return m ? { path: m[1], cols: Number(m[2]), rows: Number(m[3]) } : null; };
export function renderChat(state, { width = 80, expanded = new Set(), color = true, tools = false, images = false } = {}) {
  const p = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const W = Math.max(10, width);
  const out = [];
  let last = null;   // 바로 앞 말한 이: 같은 이가 이어 말하면 머리줄을 다시 쓰지 않는다
  // 접힌 둘째 줄부터는 맨 앞에 폭 0 표시(U+200B)를 둔다. 긁어 복사할 때 앞줄에 붙여 원래 한 줄로 되돌린다.
  const body = (text, prefix, code, keep = Infinity) => {
    for (const para of String(text).split('\n')) {
      // 번호·화살표·점으로 시작하는 줄(선택지·목록)은 접힌 줄을 글 시작 칸에 맞춘다. 좁은 화면에서 줄 머리가 묻히지 않는다.
      const lead = (/^\s*(?:\d[.)]?\s+|→\s*|[-·•]\s+)/.exec(para) ?? [''])[0], lw = strWidth(lead);
      const hang = lw > 0 && lw <= (W - strWidth(prefix)) / 2 ? lw : 0;
      const lines = hang ? wrap(para.slice(lead.length), W - strWidth(prefix) - hang) : wrap(para, W - strWidth(prefix));
      lines.slice(0, keep).forEach((l, i) => out.push(prefix + (hang ? (i ? ' '.repeat(hang) : lead) : '') + (i ? '\u200b' : '') + (code ? p(code, l) : l)));
    }
  };
  const head = (who, label, code, ts) => {
    if (last === who) return;
    if (out.length) out.push('');
    out.push(p(code, label) + (ts ? p('90', `  ${hm(ts)}`) : ''));
    last = who;
  };
  // pi 처럼 말한 이를 모양으로 가른다. 주인 말은 회색 띠에 「❯ 」, q2 말은 「• 」 뒤 두 칸 들여 쓰고 끝에 흐린 시각.
  const gap = () => { if (out.length && out[out.length - 1] !== '') out.push(''); };
  const me = (text, ts) => {
    gap();
    const t = hm(ts), rows = [];
    for (const para of String(text).split('\n')) wrap(para, W - 2 - (rows.length ? 0 : t.length + 2)).forEach((l, i) => rows.push([rows.length ? '  ' : '❯ ', i ? '\u200b' + l : l]));
    rows.forEach(([lead, l], i) => {
      const tail = i === 0 && t ? t : '', room = W - strWidth(lead + l) - strWidth(tail);
      const line = lead + l + ' '.repeat(Math.max(1, room)) + tail;
      out.push(color ? `\x1b[${USER_BG()}m${line}\x1b[49m` : (lead + l + (tail ? `  ${tail}` : '')).trimEnd());
    });
    last = 'me';
  };
  // q2 말: 그린 줄 중 첫 줄 앞 두 칸을 「• 」로 바꾼다. 이어 말해도 말마다 점을 찍고 한 줄 띄운다.
  const said = (from, ts) => {
    if (out.length > from) out[from] = p('36', '•') + out[from].slice(1);
    if (ts) out.push(p('90', `  ${hm(ts)}`));
    last = 'q2';
  };
  // 말 속 그림 파일을 말 아래에 그린다(images 일 때만). 들여쓰기는 indent 칸이다.
  const pics = (text, indent) => {
    if (!images) return;
    for (const p of imagePaths(text)) {
      const png = pngOf(p); if (!png) continue;
      const { cols, rows } = cellsOf(png, { maxCols: Math.max(4, W - indent - 2), maxRows: 16 });
      out.push(`${IMG_MARK}${p} ${cols} ${rows}`);
      for (let i = 1; i < rows; i++) out.push('');
    }
  };
  const fold = (id, label) => (expanded.has(id) ? '▾ ' : '▸ ') + label;

  for (const g of groupBubbles(state.bubbles)) {
    if (g.kind === 'fold') {
      if (!tools) continue;
      out.push(p('2', '  ' + fold(g.id, foldLabel(g.tools) + (g.running ? ' …' : ''))));
      if (expanded.has(g.id)) for (const t of g.tools) toolRow(t, '    ');
      continue;
    }
    const b = g.bubble;
    switch (b.kind) {
      // 주인 말 속 그림 경로는 pi 처럼 「[그림 N]」으로 줄여 보이고, 그림은 그 아래에 그린다.
      case 'user': me(imagePaths(b.text).reduce((t, p, i) => t.split(p).join(`[그림 ${i + 1}]`), b.text), b.ts); pics(b.text, 2); break;
      case 'agent': {
        const parts = splitFigures(b.text);
        if (!parts.length) break;
        gap();
        const from = out.length;
        parts.forEach((x, i) => {
          if (!x.fig) { body(x.text, '  '); return pics(x.text, 2); }
          // 그림: 위아래 한 줄 띄우고, 접지 않고 폭에서 자른다.
          if (i > 0) out.push('');
          for (const l of x.text.replace(/\s+$/, '').split('\n')) out.push('  ' + p('97', clip(l.replace(/\t/g, '  '), W - 2)));
          if (i < parts.length - 1) out.push('');
        });
        said(from, b.ts);
        break;
      }
      case 'ask': {
        gap();
        const from = out.length;
        body(`${b.title}${b.status === 'open' ? '' : ' (닫힘)'}`, '  ', '33');
        if (b.message) body(b.message, '  ');
        b.options.forEach((o, i) => body(`${i + 1}) ${o}`, '    ', '33'));
        said(from, b.ts);
        break;
      }
      case 'news':
        head('news', '큐 소식', '35', b.ts);
        body(b.text.replace(/^\[관제 소식\]\s*/, ''), '', '2');
        break;
      case 'system': {
        // 내가 누른 것의 기록. 머리 줄 없이 왼쪽에 붙여 「· 」로 시작하고, 접힌 줄은 글 아래로 들여 쓴다.
        if (last !== 'sys') { if (out.length) out.push(''); last = 'sys'; }
        wrap(sysText(b.text), W - 2).forEach((l, i) => out.push((i ? '  \u200b' : '· ') + p('2', l)));
        break;
      }
      case 'error': head('sys', '', '2', null); body(b.text, '', '31'); break;
      case 'tool': if (tools) toolRow(b, '  '); break;
      default: break;   // thought · context · compaction 은 대화가 아니다
    }
  }
  if (state.live && (state.live.text || state.live.thinking)) {
    gap();
    const from = out.length;
    if (state.live.text) body(plain(state.live.text) + ' …', '  ');  // 쓰는 중에는 글로만 보인다
    else out.push('  ' + p('2;3', '쓰는 중…'));
    said(from, null);
  } else if (state.busy) {
    // 도구를 도는 동안에도 일하는 중임을 보인다. 도구 줄은 그리지 않고 무엇을 도는지만 한 줄.
    const run = [...state.bubbles].reverse().find((b) => b.kind === 'tool' && (b.status === 'running' || b.status === 'pending'));
    gap();
    out.push(p('36', '•') + ' ' + p('2;3', clip(`하는 중…${run ? ' ' + toolTitle(run.name, run.args) : ''}`, W - 2)));
    last = 'q2';
  }
  // 답하는 동안 보낸 주인 말: 에이전트가 지금 일을 끝내면 읽는다.
  for (const q of state.queued || []) {
    me(q, null);
    out.push(p('2', '  대기 중 — q2가 지금 일을 끝내면 읽습니다'));
  }
  return out;

  function toolRow(t, indent) {
    const mark = STATUS[t.status] || '·';
    const head = `${indent}${mark} ${clip(toolTitle(t.name, t.args), W - strWidth(indent) - 4)}`;
    out.push(p(t.status === 'failed' ? '31' : '2', fold(t.id, head)));
    if (expanded.has(t.id) && t.output) body(t.output.replace(/\n$/, ''), indent + '    ', '2', 40);
  }
}
