// q2 카드 판: 카드 줄 위에서 i. q watch 의 카드 첫 화면(Enter·z 모달)과 같은 다섯 가지를 쓴다.
//   제목 줄 · 요약(결과 첫 세 줄, 없으면 스펙 「목적」) · 「▶」 주인이 할 일 하나(질문이면 선택지) · CI·검토 한 줄 · 「e 본문·대화 펼치기」
// e 로 펼치면 카드 본문(스펙)·판정 메모·진행(PR·CI·맡긴 일)을 j/k 로 넘겨 본다.
// 상자는 오른쪽 테두리까지 닫는다. 폭은 q/tui.mjs 의 칸 셈(cols·pad)으로 맞춘다.
import fs from 'node:fs';
import { cols, pad, wrapText, ciStale, ciTail, verdictText } from '../q/tui.mjs';

const DIM = 90;
const paint = (color) => (code, s) => (color && s ? `\x1b[${code}m${s}\x1b[0m` : s);

// 카드 파일 → {front, body}. 머리말(--- … ---)을 걷는다. 이 기기에 파일이 없으면(다른 기기 카드) null.
export function readCardFile(file) {
  if (!file) return null;
  try {
    const t = fs.readFileSync(file, 'utf8');
    const m = /^---\n[\s\S]*?\n---\n?/.exec(t);
    return m ? t.slice(m[0].length) : t;
  } catch { return null; }
}
export function purposeOf(body) {
  const m = /^##\s*목적\s*\n([\s\S]*?)(?=\n##\s|$)/m.exec(body ?? '');
  return m ? m[1].trim() : '';
}

const firstThree = (s) => String(s ?? '').split('\n').map((l) => l.trim())
  .filter((l) => l && !l.startsWith('|') && !l.startsWith('```') && !/^#{1,6}\s/.test(l)).slice(0, 3);

export function ciLine(it, now = Date.now()) {
  const result = it.kind !== 'question' && (it.result_hash != null || it.kind === 'result');
  if (!it.pr && !result) return null;
  const ci = it.ci ?? null;
  const state = !it.pr ? 'PR 없음' : !ci ? 'CI 아직 못 읽음' : !ci.total ? 'CI 없음'
    : ci.state === 'pending' ? (ciStale(ci, now) ? 'CI 오래 걸림' : `CI 도는 중${ciTail(ci, now).replace(/^CI/, '')}`)
    : ci.state === 'failure' ? 'CI 실패' : 'CI 초록';
  const review = it.caution ? (/^검토/.test(it.caution) ? it.caution : `검토 ${it.caution}`) : it.review != null ? '검토 주의 0' : null;
  return [state, review, it.reserve ? '예약' : verdictText(it.check)].filter(Boolean).join(' · ');
}

// 질문 카드의 고를 질문: 선택지가 있는 첫 질문(없으면 첫 질문).
export function questionOf(it) {
  const qs = it?.state === 'inbox' && it.kind === 'question' ? it.questions ?? [] : [];
  return { qs, q: qs.find((q) => q.options?.length) ?? qs[0] ?? null };
}
// A·B 를 눌렀을 때 답 입력줄에 채울 말(q watch 와 같은 꼴).
// 답을 고르면 바로 보내도 되는가: 질문이 하나일 때만이다. 여럿이면 입력줄에 채워 나머지를 이어 쓰게 한다.
export const sendsNow = (it) => questionOf(it).qs.length === 1;
export function pickText(it, key) {
  const { qs, q } = questionOf(it);
  const o = q?.options?.find((x) => x.key === key);
  if (!o) return null;
  const name = q.label || (qs.length === 1 ? '답' : `질문 ${qs.indexOf(q) + 1}`);
  return `- ${name}: ${o.key} · ${o.label}`;
}

// ---------- 결정 판 ----------
// 결과 카드에서 주인이 확인할 것: 「눌러 볼 것:」 줄과 일꾼 가정(「가정:」 줄, 줄기 PR 카드의 「가정한 것:」 목록).
// 재료는 가장 새 「## 결과」 본문이다. 코드 블록 안 줄은 읽지 않는다(q 의 「가정:」·「머지:」 줄과 같은 규칙).
// 카드 파일이 이 기기에 없으면(다른 기기 카드) 본문이 없어 항목도 없다. 그때는 지금 첫 화면이다.
export function latestResult(body) {
  const m = /^##\s*결과[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(body ?? '');
  return m ? m[1] : null;
}
const unfenced = (text) => {
  const out = []; let fence = null;
  for (const l of String(text ?? '').split('\n')) {
    const f = (l.match(/^\s*(`{3,}|~{3,})/) ?? [])[1];
    if (f && (!fence || f[0] === fence)) { fence = fence ? null : f[0]; continue; }
    if (!fence) out.push(l);
  }
  return out;
};
const LIST = /^\s*(?:[-*]|\d+[.)])\s+(\S.*?)\s*$/;
function assumeItem(text, raw = text) {
  const m = /^(.*?)\s*·\s*다른 선택지\s*:\s*(.*?)\s*$/.exec(text);
  return { kind: 'assume', text: (m ? m[1] : text).trim(), alt: m ? m[2] : null, raw: raw.trim() };
}
export function decisionItems(body) {
  const res = latestResult(body);
  if (res == null) return [];
  const ls = unfenced(res), out = [];
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    let m;
    if ((m = /^\s*(?:[-*]\s+)?눌러 볼 것\s*:\s*(.*?)\s*$/.exec(l))) {
      if (m[1]) { out.push({ kind: 'check', text: m[1], raw: m[1] }); continue; }
      for (; i + 1 < ls.length && LIST.test(ls[i + 1]); i++) { const t = LIST.exec(ls[i + 1])[1]; out.push({ kind: 'check', text: t, raw: t }); }
    } else if ((m = /^\s*(?:[-*]\s+)?가정\s*:\s*(\S.*?)\s*$/.exec(l))) out.push(assumeItem(m[1]));
    else if (/^\s*가정한 것\s*:\s*$/.test(l)) {
      for (; i + 1 < ls.length && LIST.test(ls[i + 1]); i++) out.push(assumeItem(LIST.exec(ls[i + 1])[1]));
    }
  }
  return out;
}
// 결과의 「머지: merge|squash」 줄. 없으면 null(q 가 리포 기본 방식으로 머지한다. 스쿼시가 먼저다).
export function mergeMethodOf(body) {
  const res = latestResult(body);
  const m = res == null ? null : unfenced(res).map((l) => /^\s*(?:[-*]\s+)?머지\s*:\s*(\S+)/.exec(l)).find(Boolean);
  return m && /^(merge|squash)$/.test(m[1]) ? m[1] : null;
}
// 행선지: 줄기 PR 카드는 「행선지:」(land_to), 아니면 스펙의 「기준 브랜치:」(base), 없으면 리포 기본 브랜치.
// q ls --json 에는 리포의 기본 브랜치 이름이 없어 「기본 브랜치」라고 쓴다.
export function landOf(it) {
  const to = it.land_to ?? it.base ?? '기본 브랜치';
  const deploy = Boolean(it.land_deploy) || (!it.land_to && (!it.base || /^(main|master)$/.test(it.base)));
  return { to, deploy };
}
// 결정 판: 내 확인이 필요한 결과 카드의 첫 화면. 묻는 말 하나와 답 셋(내보내기·고쳐 달라고 하기·나중에)이다.
//   볼 것(눌러 볼 것)은 읽기만 하는 목록이고, 담당 에이전트가 혼자 정한 것(가정)은 접어 둔다.
const isPanel = (it) => it?.state === 'inbox' && !it?.questions?.length && (it?.kind === 'result' || Boolean(it?.pr));
export const decideState = (box) => {
  if (!box.decide) {
    const panel = isPanel(box.it), { q } = questionOf(box.it);
    // cur: ↑↓ 로 옮기는 자리. 결정 판은 첫 답, 질문은 추천 답에서 시작한다.
    box.decide = { panel, items: panel ? decisionItems(box.body) : [], editing: false, note: '', open: false, rows: [],
      cur: panel ? 0 : Math.max(0, (q?.options ?? []).findIndex((o) => o.rec)) };
  }
  return box.decide;
};
// ↑↓ 로 옮겨 다니는 답의 키. 결정 판: 1·2·(묶음이면 3)·(가정이 있으면 g). 질문: 선택지 글자·a 직접 쓰기·(묶음이면 s 나중에).
export function optsOf(box, d = decideState(box)) {
  if (d.panel) return ['1', '2', ...(box.deck ? ['3'] : []), ...(d.items.some((x) => x.kind === 'assume') ? ['g'] : [])];
  const { q } = questionOf(box.it);
  return q?.options?.length ? [...q.options.map((o) => o.key), 'a', ...(box.deck ? ['s'] : [])] : [];
}
// 첫 번째 답: 무엇을 묻고, 누르면 무슨 일이 일어나는가. key 는 목록의 그 키(m 반영 · o 확인)다.
export function primaryOf(box) {
  const it = box.it ?? {};
  if (!it.pr) return { key: 'o', ask: '확인하고 끝낼까요?', label: '확인', effect: '끝으로 보내요' };
  const { deploy } = landOf(it);
  return deploy ? { key: 'm', ask: '운영에 내보낼까요?', label: '내보내기', effect: '바로 나가요' }
    : { key: 'm', ask: '합쳐도 될까요?', label: '합치기', effect: '운영에는 아직 안 나가요' };
}
// 키 하나. false 안 먹음 · true 먹음 · 'go' 첫 번째 답(반영·확인) · 'skip' 나중에 · 'send' 고칠 것을 보낼 때
//   · 'key:X' 질문 카드에서 Enter 로 고른 줄의 키(앱이 그 글자 키처럼 다룬다).
// ↑↓ 는 답 사이를 옮기고 Enter 는 선 답을 고른다.
// k: {name, text} 또는 키 이름 글자.
export function decideKey(box, k) {
  const name = typeof k === 'string' ? k : k?.name, text = typeof k === 'string' ? ([...k].length === 1 ? k : null) : k?.text ?? null;
  if (box.expanded) return false;
  const d = decideState(box), opts = optsOf(box, d);
  if (!opts.length) return false;
  if (d.panel && d.editing) {
    if (name === 'esc' || name === 'escape') { d.editing = false; return true; }
    if (name === 'enter') return d.note.trim() ? 'send' : true;
    if (name === 'backspace') { d.note = [...d.note].slice(0, -1).join(''); return true; }
    if (name === 'paste') { d.note += String(text ?? '').replace(/\s*\n\s*/g, ' '); return true; }
    if (name === 'space') { d.note += ' '; return true; }
    if (text && !/^[\x00-\x1f]/.test(text)) { d.note += text; return true; }
    return true;   // 쓰는 중에는 다른 키를 먹는다(m·e 가 새지 않게)
  }
  if (name === 'up' || name === 'down') { d.cur = Math.max(0, Math.min(opts.length - 1, d.cur + (name === 'down' ? 1 : -1))); d.follow = true; return true; }
  if (name === 'enter') { const key = opts[Math.min(d.cur, opts.length - 1)]; return d.panel ? decideKey(box, key) : `key:${key}`; }
  if (!d.panel) return false;
  const at = (key) => { const i = opts.indexOf(key); if (i >= 0) d.cur = i; };
  if (name === '1') { at('1'); return 'go'; }
  if (name === '2') { at('2'); d.editing = true; return true; }
  if (name === '3') { if (!box.deck) return false; at('3'); return 'skip'; }
  if ((name === 'g' || name === 'ㅎ') && opts.includes('g')) { at('g'); d.open = !d.open; return true; }
  return false;
}
// 폰: 답 줄을 누르면 그 숫자 키와 같다. 「담당 에이전트가 정한 것」 줄은 펴고 접는다. 다른 줄은 아무 일이 없다.
export function decideTap(box, line) {
  if (box.expanded) return false;
  const d = decideState(box), r = (d.rows ?? []).find((x) => line >= x.from && line < x.to);
  if (!r || d.editing) return false;
  const i = optsOf(box, d).indexOf(r.key); if (i >= 0) d.cur = i;
  return d.panel ? decideKey(box, r.key) : `key:${r.key}`;
}
// 「고쳐 달라고 하기」로 보낼 말.
export function redoText(box) {
  const note = decideState(box).note.trim();
  return note ? `고쳐 주세요.\n${note}` : null;
}
// 묻는 까닭 그림: 물음 위 세 줄이다. 까닭 한 줄 · 지금 어디인지(길) · 선 답을 고르면 어디로 가는지(꺾쇠).
//   ↑↓ 로 답을 옮기면 길의 끝 점과 꺾쇠가 따라 바뀐다. 폭이 모자라면 까닭 한 줄만 낸다.
//   한글 폭 때문에 오른쪽 테두리는 그리지 않는다. 꺾쇠 자리는 칸 수(cols)로 센다.
export function whyArt(box, w, { color = false } = {}) {
  const p = paint(color), d = decideState(box), opts = optsOf(box, d);
  if (!opts.length) return [];
  const cur = opts[Math.min(d.cur, opts.length - 1)];
  let why, nodes, here, hot, note, arrow, tone;   // nodes: [표시, 이름, 색] · here: 지금 선 점 · hot: 꺾쇠가 가리킬 점
  if (d.panel) {
    const it = box.it ?? {}, pri = primaryOf(box);
    // 점은 모두 같은 크기의 글자(● ○ ✓ ✗)만 쓴다. ◐ · ↺ 는 글꼴에 따라 작게 그려진다.
    const ci = it.ci?.state === 'success' ? ['✓', 32] : it.ci?.state === 'failure' ? ['✗', 31] : it.ci?.state === 'pending' ? ['○', 33] : ['○', DIM];
    const end = pri.label === '내보내기' ? '운영' : pri.label === '합치기' ? '합침' : '끝';
    const fix = cur === '2';
    arrow = cur === '1'; here = 2;
    why = '앞 단계가 끝나서 내 차례예요';
    nodes = [[fix ? '●' : '✓', '만듦', fix ? '1;33' : 32], [ci[0], '시험', ci[1]], ['●', '확인', '1;33'], [arrow ? '●' : '○', end, arrow ? '1;32' : DIM]];
    [hot, note, tone] = arrow ? [3, end === '운영' ? '정하면 바로 나가요' : end === '합침' ? '정하면 합쳐요' : '정하면 끝나요', 32]
      : fix ? [0, '담당 에이전트가 다시 만들어요', 33] : cur === '3' ? [2, '여기서 기다려요', DIM]
      : [0, `만들면서 혼자 정한 것 ${d.items.filter((x) => x.kind === 'assume').length}개`, DIM];
  } else {
    const wait = cur === 's';
    arrow = !wait; here = 1;
    why = '담당 에이전트가 멈추고 기다려요';
    nodes = [['●', '만드는 중', DIM], ['●', '물음', '1;33'], [wait ? '○' : '●', '이어 감', wait ? DIM : '1;32']];
    [hot, note, tone] = wait ? [1, '계속 멈춰 있어요', DIM] : [2, cur === 'a' ? '쓴 답으로 이어 가요' : '이 답으로 이어 가요', 32];
  }
  let plain = '', line = ''; const at = [];
  nodes.forEach(([mark, label, code], i) => {
    if (i) { const last = i === nodes.length - 1, c = last ? (arrow ? '▶' : '┄') : '─'; plain += ` ${c} `; line += ` ${p(last && arrow ? '1;32' : DIM, c)} `; }
    at.push(cols(plain)); plain += `${mark} ${label}`;
    line += `${p(code, mark)} ${p(i === here ? 1 : i === hot ? code : DIM, label)}`;
  });
  if (cols(plain) > w) return [p(DIM, why)];
  const col = at[hot], nw = cols(note);
  const ptr = col + 3 + nw <= w ? `${' '.repeat(col)}╰─ ${note}` : nw + 3 <= col + 1 ? `${' '.repeat(col + 1 - nw - 3)}${note} ─╯` : note;
  return [p(DIM, why), line, p(tone, ptr)];
}
// 시험(CI)과 검토를 쉬운 말로. [글, 색]
function testText(it) {
  const ci = it.ci ?? null;
  const [t, code] = !it.pr ? [null, 0] : !ci ? ['아직 못 읽음', DIM] : !ci.total ? ['시험 없음', DIM]
    : ci.state === 'pending' ? ['도는 중', 33] : ci.state === 'failure' ? ['실패', 31] : ['통과', 32];
  const n = Number(it.caution_n ?? 0);
  return [[t, n ? `검토에서 걸린 것 ${n}개` : null].filter(Boolean).join(' · ') || null, n ? 33 : code];
}
// 정할 카드의 첫 화면(결과 카드와 선택지가 있는 질문 카드). 읽는 순서대로 쌓는다:
//   제목 → 사실(한 일·시험·못 한 것) → 묻는 까닭 그림 → 물음 → 답 줄 → 눌러 볼 곳 → 담당 에이전트가 알아서 정한 것.
// 답 줄은 「이름  고르면 일어날 일」 두 칸이다. 선 줄은 「❯」와 뒤집힌 색이다.
function guidedLines(box, w, d, { p, out, color }) {
  const it = box.it ?? {}, { qs, q } = questionOf(it);
  d.rows = []; d.noteAt = null; d.curLine = null;   // 누를 수 있는 줄 범위({from, to, key}), 쓰는 줄의 커서 자리, 선 답의 줄
  const opts = optsOf(box, d), on = (key) => opts[Math.min(d.cur, opts.length - 1)] === key;
  const fact = (label, text, code) => out.push(...wrapText(String(text), Math.max(4, w - 9)).map((l, i) => `${i ? ' '.repeat(9) : `${p(DIM, pad(label, 8))} `}${code ? p(code, l) : l}`));
  const row = (key, label, effect, lw) => {
    const sel = on(key), from = out.length, g = sel ? p('1;36', '❯ ') : '  ';
    if (sel) d.curLine = from;
    const one = effect ? `${pad(label, lw)}  ${effect}` : label;
    if (cols(one) + 2 <= w) out.push(g + (sel ? p('1;7', color ? pad(one, w - 2) : one) : effect ? `${pad(label, lw)}  ${p(DIM, effect)}` : label));
    else {
      // 좁으면 이름을 접고, 일어날 일은 아래 줄에 들여 쓴다.
      const ls = wrapText(label, w - 2);
      out.push(...ls.map((l, i) => (i ? '  ' : g) + (sel ? p('1;7', color ? pad(l, w - 2) : l) : l)), ...(effect ? wrapText(effect, w - 4).map((l) => `    ${p(DIM, l)}`) : []));
    }
    d.rows.push({ from, to: out.length, key });
  };
  out.push(...wrapText(it.title ?? '', w).map((l) => p(1, l)), '');
  if (!d.panel) {
    const doing = firstThree(purposeOf(box.body))[0];
    if (doing) { fact('하던 일', doing); out.push(''); }
    out.push(...whyArt(box, w, { color }), '');
    out.push(...wrapText(`${q.prompt || q.label || ''}${qs.length > 1 ? ` (질문 ${qs.length}개 중 첫째)` : ''}`, w).map((l) => p('1;33', l)));
    const names = [...q.options.map((o) => `${o.key}  ${o.label}`), '   직접 쓰기', '   나중에'], lw = Math.max(...names.map((x) => cols(x)));
    for (const o of q.options) row(o.key, `${o.key}  ${o.label}`, [o.desc, o.rec ? '추천' : null, o.end ? '끝' : null].filter(Boolean).join(' · '), lw);
    row('a', '   직접 쓰기', '답을 내가 적어요', lw);
    if (box.deck) row('s', '   나중에', '뒤로 미뤄요', lw);
    return;
  }
  const pri = primaryOf(box);
  // q ls --json 의 summary 는 세 줄을 한 줄로 잇는다. 본문이 있으면 결과 첫 세 줄을 본문에서 읽는다.
  const sum = firstThree(latestResult(box.body) ?? it.summary ?? '');
  if (sum[0]) fact('한 일', sum[0]);
  const [tt, tc] = testText(it); if (tt) fact('시험', tt, tc);
  if (sum[2]) fact('못 한 것', sum[2].replace(/^못\s*한\s*것\s*[:：]?\s*/, '') || sum[2]);
  if (pri.label === '합치기') fact('합칠 곳', landOf(it).to);
  out.push('', ...whyArt(box, w, { color }), '', ...wrapText(pri.ask, w).map((l) => p('1;33', l)));
  const lw = Math.max(...[pri.label, '고쳐 달라고 하기', '나중에'].map((x) => cols(x)));
  row('1', pri.label, pri.effect, lw);
  row('2', '고쳐 달라고 하기', '적어서 보내요', lw);
  if (d.editing || d.note) {
    const caret = d.editing ? '▏' : '';
    const nl = wrapText(`${d.note}${caret}`, Math.max(4, w - 6));
    out.push(...nl.map((l, j) => `    ${j ? '  ' : p(36, '❯ ')}${l}`));
    if (d.editing) d.noteAt = { line: out.length - 1, col: 6 + cols(nl.at(-1).replace(/▏$/, '')) };
    d.rows.at(-1).to = out.length;
  }
  if (box.deck) row('3', '나중에', '뒤로 미뤄요', lw);
  const checks = d.items.filter((x) => x.kind === 'check'), assumes = d.items.filter((x) => x.kind === 'assume');
  const bullet = (text) => wrapText(text, Math.max(4, w - 3)).map((l, j) => ` ${j ? '  ' : '· '}${l}`);
  if (checks.length) {
    out.push('', p(DIM, '눌러 볼 곳 (안 봐도 돼요)'));
    for (const x of checks) out.push(...bullet(x.text));
  }
  if (assumes.length) {
    out.push('');
    row('g', `${d.open ? '▾' : '▸'} 담당 에이전트가 정한 것 ${assumes.length}개`, '', 0);
    if (d.open) for (const x of assumes) {
      out.push(...bullet(x.text));
      if (x.alt) out.push(...wrapText(`다른 선택지: ${x.alt}`, Math.max(4, w - 3)).map((l) => `   ${p(DIM, l)}`));
    }
  }
}

// 첫 화면 줄들(상자 안쪽, 폭 w).
export function briefLines(box, w, { color = false, now = Date.now() } = {}) {
  const p = paint(color), it = box.it ?? {};
  const out = [];
  const d = decideState(box);
  const held = (box.progress ?? []).filter((l, i, a) => /^맡긴 일/.test(l) || (i && /^ /.test(l) && a.slice(0, i).reverse().find((x) => !/^ /.test(x))?.startsWith('맡긴 일')));
  if (optsOf(box, d).length) {
    guidedLines(box, w, d, { p, out, color });
    if (held.length && !/없음\s*$/.test(held[0])) out.push('', ...held.map((l) => p(35, l)));
    return out;
  }
  const ref = box.card + (box.machine && !box.local ? ` · ${box.machine}` : '');
  const tw = wrapText(it.title ?? '', Math.max(1, w - cols(ref) - 1), w);
  out.push(`${p(DIM, ref)} ${p(1, tw[0] ?? '')}`, ...tw.slice(1).map((l) => p(1, l)));
  const put = (text, code = '1;33') => wrapText(text, w - 2).map((l, i) => `${i ? '  ' : p(code, '▶ ')}${p(1, l)}`);
  // 요약
  const sum = it.kind === 'result' && it.summary ? firstThree(it.summary) : [];
  if (sum.length) out.push(...sum.flatMap((l, i) => wrapText(l, w).map((x) => (i ? x : p(1, x)))));
  else {
    const ls = wrapText(firstThree(purposeOf(box.body)).join(' '), w).filter(Boolean);
    out.push(...(ls.length > 3 ? [...ls.slice(0, 2), ls[2].replace(/.$/, '…')] : ls));
  }
  // 할 일 하나
  const { qs, q } = questionOf(it);
  if (q) {
    out.push(...put(`질문: ${q.prompt || q.label || it.summary || ''}${qs.length > 1 ? ` · 질문 ${qs.length}개` : ''}`), p(DIM, '  a 로 답을 써 주세요'));
  } else if (it.state === 'inbox' && it.pr) {
    out.push(...put(`m 반영 · PR #${(String(it.pr).match(/(\d+)$/) || [])[1] ?? '?'}`, '1;36'));
  } else if (it.state === 'inbox') {
    out.push(...put('o 확인 · 또는 a 로 답'));
  } else if (it.running) {
    out.push(p(DIM, '진행 중 · 담당 에이전트가 작업하고 있어요'));
  } else {
    out.push(p(DIM, `할 일 없음 · ${it.state === 'done' ? '끝' : '기다림'}`));
  }
  const ci = ciLine(it, now);
  if (ci) out.push(...wrapText(ci, w).filter(Boolean).map((l) => p(DIM, l)));
  // q2 가 맡은 일(hold)이 있으면 한 줄씩 보인다.
  if (held.length && !/없음\s*$/.test(held[0])) out.push(...held.map((l) => p(35, l)));
  out.push(p(DIM, 'e 본문·대화 펼치기'));
  return out;
}

// 진행 줄: modalRows 의 [라벨, 값|값들] → 「라벨    값」 줄(라벨 8칸).
export const progressLines = (rows) => rows.flatMap(([l, v]) => (Array.isArray(v) ? v : [v]).map((x, i) => `${pad(i ? '' : l, 10)}${x}`));

// 펼친 화면: 본문(스펙) · 판정 메모 · 진행 줄.
export function fullLines(box, w, { color = false, progress = [] } = {}) {
  const p = paint(color), it = box.it ?? {};
  const out = [];
  const sec = (t) => { if (out.length) out.push(''); out.push(p(1, t)); };
  if (it.note?.text) { sec('판정'); for (const l of String(it.note.text).split('\n')) out.push(...wrapText(l, w)); }
  if (progress.length) { sec('진행'); out.push(...progress.flatMap((l) => wrapText(l, w))); }
  sec('본문');
  if (box.body == null) out.push(p(DIM, '이 기기에 작업 파일이 없어요(다른 기기 작업). 대화로 물어보세요.'));
  else for (const l of box.body.replace(/\s+$/, '').split('\n')) {
    if (/^#{1,6}\s/.test(l)) out.push(p(1, l.replace(/^#+\s*/, '')));
    else out.push(...(l.trim() ? wrapText(l, w) : ['']));
  }
  return out;
}

// 상자 전체(문자열 줄 배열). width 는 테두리 포함 폭, height 는 상자 높이.
export function renderCardBox(box, { width = 72, height = 24, color = false, now = Date.now(), progress = box.progress ?? [] } = {}) {
  const p = paint(color), B = (s) => p(35, s);
  const iw = Math.max(10, width - 4);
  const body = box.expanded ? fullLines(box, iw, { color, progress }) : briefLines(box, iw, { color, now });
  const { q } = questionOf(box.it);
  const d = decideState(box);
  const keys = box.expanded
    ? ['j/k 넘기기', 'e 접기', 'Tab 대화', 'Esc 닫기']
    : d.editing ? ['글 쓰는 중', 'Enter 보내기', 'Esc 그만']
    : d.panel ? ['↑↓ 고르기', 'Enter 정하기', 'e 자세히', 'Esc 닫기']
    : q?.options?.length ? ['↑↓ 고르기', 'Enter 정하기', 'e 펼치기', 'Tab 대화', 'Esc 닫기']
    : [null, 'a 로 답 쓰기',
      box.it?.state === 'inbox' && box.it?.pr && !q ? 'm 반영' : null, 'e 펼치기', 'Tab 대화', 'Esc 닫기'].filter(Boolean);
  const room = Math.max(1, height - 4);              // 위 테두리 · 가는 줄 · 키 줄 · 아래 테두리
  const maxTop = Math.max(0, body.length - room);
  const panel = !box.expanded && d.panel;
  // 결정 판: 쓰는 줄이 늘 보이게 내린다(폰은 키보드가 뜨면 화면이 낮다). 아래에 「… 더」 줄이 한 줄을 쓴다.
  const note = panel && d.editing ? d.noteAt : null;
  if (note) {
    if (note.line > (box.scroll ?? 0) + room - 2) box.scroll = note.line - room + 2;
    if (note.line < (box.scroll ?? 0)) box.scroll = Math.max(0, note.line - 1);
  }
  // ↑↓ 로 옮긴 답이 화면 밖이면 따라 내린다(직접 넘긴 화면은 건드리지 않는다).
  if (!box.expanded && d.follow && d.curLine != null) {
    if (d.curLine < (box.scroll ?? 0)) box.scroll = d.curLine;
    if (d.curLine > (box.scroll ?? 0) + room - 2) box.scroll = d.curLine - room + 2;
  }
  d.follow = false;
  box.scroll = Math.max(0, Math.min(box.scroll ?? 0, maxTop));
  box.over = body.length > room;
  const shown = body.slice(box.scroll, box.scroll + room);
  const below = body.length - (box.scroll + room);
  if (panel) { if (below > 0) shown[room - 1] = p(DIM, `… ${below + 1}줄 더 · j 나 ▼ 로 내려요`); }
  else if (!box.expanded && body.length > room) shown[room - 1] = p(DIM, `… ${body.length - room + 1}줄 더 · e 로 펼쳐 보세요`);
  // 커서 자리(상자 줄 0 = 위 테두리, 칸 0 = 왼쪽 테두리). 폰 키보드는 조합 중인 한글을 커서 자리에 그린다.
  box.caret = note && note.line >= box.scroll && note.line < box.scroll + room ? { row: 1 + note.line - box.scroll, col: 2 + note.col } : null;
  while (shown.length < room) shown.push('');
  // 「정할 것」 묶음에서 연 판은 몇 번째 장인지 머리에 쓴다.
  if (box.deck && !box.expanded && !d.editing) keys.splice(Math.max(0, keys.length - 1), 0, 'n 다음', 'p 이전', ...(d.panel ? [] : ['s 나중에']));
  const id = box.card.split('/').pop() + (box.machine && !box.local ? ` · ${box.machine}` : '');
  const title = box.deck ? ` 정할 것 ${box.deck.i + 1} / ${box.deck.n} · ${id} · Esc 닫기 ` : ` ▶ 작업 ${id} · Esc 닫기 `;
  const more = box.expanded && maxTop ? ` ${box.scroll + 1}–${Math.min(body.length, box.scroll + room)}/${body.length} ` : '';
  const top = B('┌─') + p('1;35', title) + B('─'.repeat(Math.max(0, width - 3 - cols(title) - cols(more)))) + p(DIM, more) + B('┐');
  const row = (s) => B('│') + ' ' + pad(s, iw) + ' ' + B('│');
  return [top, ...shown.map(row), row(p(DIM, '─'.repeat(iw))), row(`${p(36, '❯')} ${p(DIM, keys.join(' · '))}`), B('└' + '─'.repeat(width - 2) + '┘')];
}
