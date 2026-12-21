// q2 사이드바(카드 목록). 모든 기기의 큐를 한 목록에 모은다.
//   맨 위 상태 한 줄: 「내 차례 N.」/「내 차례 없음.」 + 「일꾼 N명이 일하는 중.」. 화면을 그릴 때마다 다시 센다.
//   그 아래 상태 묶음: # 내 차례 · # 작업 중 · # 기다림 · # 운영 반영만 남음. 빈 묶음은 그리지 않는다.
//   카드 한 줄: 「HH:MM 제목 @큐/번호 꼬리」. 오늘이 아니면 MM/DD. 다른 기기 카드는 꼬리에 기기 이름. 좁으면 꼬리, 그다음 시각을 뺀다.
//   강조색은 초록 하나(@번호)다. 내 차례 카드만 제목이 굵다.
// 키: j/k(↓/↑) 이동 · Enter 대화 열기 · m 머지(y 확인) · o 확인(y 확인) · F 답하기 · a 새 카드. 한글 자판 글자도 같은 키다.
// 조작은 그 기기 데몬이 q 명령(Q_FROM=owner)으로 실행하고 결과 한 줄을 그 카드 대화(events.jsonl)에 남긴다(runAction).
//   앱은 createSidebar 의 run(machine, req) 를 그 기기 q2d 로 보내는 함수로 잇는다. 데몬은 받은 req 로 runAction 을 부른다.
// 이 파일은 큐 파일을 직접 쓰지 않는다.
import { spawn } from 'node:child_process';
import { fit, pad, cols, qwertyOf, judgeNow } from '../q/tui.mjs';
import { promptLines } from './chat.mjs';

export const GLOBAL = '_global';
export const DECIDE = '_decide';   // 맨 위 「정할 것」 줄
export const SIDEBAR_W = 32;
const ACTION_LABEL = { merge: '반영', ok: '확인', answer: '답', add: '새 작업', say: '다시', drop: '빼기' };

// ---------- 한글 자판 ----------
// 한글 자판을 켠 채 목록 키를 누르면 낱자(ㅓ)나 조합된 글자(어)가 온다. 두벌식 자리대로 영문 키로 돌린다.
const DUBEOL = Object.fromEntries('ㄱr ㄲR ㄳrt ㄴs ㄵsw ㄶsg ㄷe ㄸE ㄹf ㄺfr ㄻfa ㄼfq ㄽft ㄾfx ㄿfv ㅀfg ㅁa ㅂq ㅃQ ㅄqt ㅅt ㅆT ㅇd ㅈw ㅉW ㅊc ㅋz ㅌx ㅍv ㅎg ㅏk ㅐo ㅑi ㅒO ㅓj ㅔp ㅕu ㅖP ㅗh ㅘhk ㅙho ㅚhl ㅛy ㅜn ㅝnj ㅞnp ㅟnl ㅠb ㅡm ㅢml ㅣl'
  .split(' ').map((x) => [x[0], x.slice(1)]));
const LEAD = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'], VOWEL = [...'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'], TAIL = ['', ...'ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ'];
// 한글만으로 된 글이면 누른 영문 키 글을, 아니면 null 을 돌려준다.
export function keysOfHangul(s) {
  let out = '';
  for (const ch of String(s ?? '')) {
    const n = ch.codePointAt(0) - 0xac00;
    if (n >= 0 && n < 11172) out += DUBEOL[LEAD[Math.floor(n / 588)]] + DUBEOL[VOWEL[Math.floor((n % 588) / 28)]] + (n % 28 ? DUBEOL[TAIL[n % 28]] : '');
    else if (DUBEOL[ch]) out += DUBEOL[ch];
    else return null;
  }
  return out || null;
}

// ---------- 표시 ----------
// q 가 낸 글(명령 결과 한 줄·자동 기록)을 화면에 보일 때 우리끼리 쓰던 말을 PO 말로 바꾼다. q 의 출력 자체는 그대로다.
// 받침이 바뀌는 말은 조사째 먼저 바꾼다(일꾼이 → 담당 에이전트가, 줄기를 → 작업 묶음을).
const PO_WORDS = [['결정 판', '검토 화면'], ['눌러 볼 것', '확인 항목'],
  ['일꾼이', '담당 에이전트가'], ['일꾼을', '담당 에이전트를'], ['일꾼은', '담당 에이전트는'], ['일꾼과', '담당 에이전트와'], ['일꾼', '담당 에이전트'],
  ['줄기가', '작업 묶음이'], ['줄기를', '작업 묶음을'], ['줄기는', '작업 묶음은'], ['줄기와', '작업 묶음과'], ['줄기로', '작업 묶음으로'], ['줄기', '작업 묶음'], ['나에게', '내 확인 필요'],
  ['내보내기', '운영 반영'], ['내보냈', '운영에 반영했'], ['내보낼', '운영에 반영할'], ['내보낸', '운영에 반영한'], ['내보내', '운영에 반영해']];
const poWords = (t) => PO_WORDS.reduce((x, [a, b]) => x.split(a).join(b), t);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 바꾸는 것은 q 가 내는 정해진 문구(상태 이름·머리 말)뿐이다. 작업 제목·경로·사람이 쓴 글은 그대로 둔다.
//   keep: 그대로 둘 글(작업 제목, 주인이 쓴 말). 「/」가 든 낱말(파일 경로·카드 번호·가지 이름)도 그대로 둔다.
export const poText = (s, keep = []) => {
  const text = String(s ?? '');
  const ks = [...new Set(keep.map((k) => String(k ?? '').trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const guard = new RegExp([...ks.map(reEsc), '[^\\s]*/[^\\s]*'].join('|'), 'g');
  let out = '', at = 0;
  for (const m of text.matchAll(guard)) {
    if (!m[0]) continue;
    out += poWords(text.slice(at, m.index)) + m[0]; at = m.index + m[0].length;
  }
  return out + poWords(text.slice(at));
};
const SGR = { dim: '2', gray: '90', yellow: '33', cyan: '36', green: '32', magenta: '35', red: '31', orange: '38;5;215', bold: '1', white: '97' };
const paint = (on) => (code, s) => (on && s ? `\x1b[${SGR[code]}m${s}\x1b[0m` : s);

const dur = (ms) => { const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분` : s < 86400 ? `${Math.floor(s / 3600)}시간` : `${Math.floor(s / 86400)}일`; };

// 연결 상태 글과 점 색. link: {state:'live'|'down'|'sleep', at?(마지막 받은 시각 ms), since?(잠든 시각 ms)}
export function linkLabel(link = {}, now = Date.now()) {
  if (link.state === 'down') return { text: '연결 끊김', color: 'red' };
  if (link.state === 'sleep') return { text: `잠듦${link.since ? ` ${dur(now - link.since)}` : ''}`, color: 'gray' };
  const age = link.at ? now - link.at : 0;
  if (age < 5000) return { text: '실시간', color: 'green' };
  return { text: dur(age), color: 'yellow' };
}

const ciPending = (it) => it.state === 'inbox' && it.ci?.state === 'pending' && !it.ci.stale;
// 상태 점: me 내 차례 · work 하는 중 · wait 기다림 · done 끝
// 결과 판정 중(검토·러너·chief) 이고 늦지 않았다: q watch 처럼 회색 기다림이다.
const judging = (it) => { const j = judgeNow(it); return Boolean(j && !j.late); };
export function dotOf(it) {
  if (it.state === 'done') return 'done';
  if (it.state === 'todo') return it.running || it.live ? 'work' : 'wait';
  // 「나에게」 카드라도 일꾼이 답하는 중(talking)이거나 보낸 말이 쌓여 있으면(queued) 일꾼 차례다.
  if (it.state === 'inbox' && (it.talking || it.queued > 0)) return 'work';
  // 러너가 묻지 않고 이어 갈 카드(q ls 의 runner_next: 결과 없이 끝난 대화를 다시 띄움·확인한 줄기 카드 머지)도 기다림이다.
  // 예: 그 틈에 「정할 것 · 합쳐도 될까요?」로 떠 하는 중인 일을 합칠 뻔했다.
  if (it.state === 'inbox') return ciPending(it) || it.reserve || it.chief_asked || it.runner_next || judging(it) ? 'wait' : 'me';
  return 'wait';
}
// 제목은 카드의 title 이다. short(q 가 줄인 제목)는 문장이 깨질 때가 있어 쓰지 않는다. title 이 없을 때만 쓴다.
export const titleOf = (it) => String(it.title ?? '').trim() || String(it.short ?? '').trim() || String(it.id ?? '');
const stemCard = (st) => `_stem/${String(st.branch ?? st.topic).replace(/^(stem|batch|release)\//, '')}`;
const holdKey = (card) => String(card ?? '').split('/').filter(Boolean).slice(-2).join('/');

// 목록 묶음: 상태로 묶는다. 이 순서로 그리고, 빈 묶음은 그리지 않는다.
// 줄기: 아직 안 끝난 카드가 있는 줄기 한 줄(「줄기 <토픽> · 카드 N장」). Enter 로 그 줄기 대화(_stem/…)를 연다.
export const GROUPS = [['me', '내 차례'], ['work', '작업 중'], ['wait', '기다림'], ['stem', '줄기'], ['land', '운영 반영만 남음']];
// 상태 한 줄: 「내 차례 N.」/「내 차례 없음.」 뒤에 「일꾼 N명이 일하는 중.」
export function turnText({ n = 0, work = 0 } = {}) {
  return [n ? `내 차례 ${n}.` : '내 차례 없음.', work ? `일꾼 ${work}명이 일하는 중.` : '일하는 일꾼 없음.'];
}
// 카드 시각: 오늘이면 HH:MM, 아니면 MM/DD. 시각이 없으면 빈 글이다(줄에서 빠진다).
export function whenOf(ms, now = Date.now()) {
  if (!ms) return '';
  const d = new Date(Number(ms)), t = new Date(now), p2 = (x) => String(x).padStart(2, '0');
  const today = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
  return today ? `${p2(d.getHours())}:${p2(d.getMinutes())}` : `${p2(d.getMonth() + 1)}/${p2(d.getDate())}`;
}
// 카드 꼬리: 왜 그 묶음에 있는지 짧게. 다른 기기 카드는 기기 이름이 먼저다.
function tailOf(r) {
  const it = r.it, bits = [];
  if (r.other) bits.push(r.machine);
  if (r.hold) bits.push(r.hold.status === 'paused' ? '멈춤' : '맡김');
  const d = dotOf(it);
  if (d === 'me') bits.push(it.kind === 'question' ? (it.questions?.[0]?.label === '진행' ? '제안' : '질문') : it.top === '답' ? '답함' : it.kind === 'result' || it.pr ? '결과' : '');
  if (d === 'wait') bits.push(ciPending(it) ? 'ci 기다림' : judging(it) ? '판정 중' : it.reserve ? '예약' : it.runner_next ? '러너가 이음' : it.chief_asked ? 'chief 물음' : '');
  return bits.filter(Boolean).join(' · ');
}

// 기기 목록 → 줄 목록. machines: [{name, link, snap(q ls --json 모양), holds?:[{card,status}], unread?:Set(card)}]
//   줄: group(「# 작업 중」 머리줄) · gap(묶음 사이 빈 줄) · card · stem(운영 반영만 남은 줄기). 기기·큐·줄기 나무는 없다.
//   다른 기기(machines[0] 이 아닌 기기) 카드는 other 다. folded 는 옛 인자로 남겨 둔다(접을 줄이 없다).
export function buildRows(machines = [], _folded = new Set(), { now = Date.now(), hide = () => false } = {}) {
  const by = new Map(GROUPS.map(([g]) => [g, []]));
  for (const [mi, m] of machines.entries()) {
    const unread = m.unread instanceof Set ? m.unread : new Set(m.unread ?? []);
    const holds = new Map((m.holds ?? []).filter((h) => !['done', 'cancelled', 'gone'].includes(h.status)).map((h) => [holdKey(h.card), h]));
    const other = machines.length > 1 && mi > 0;
    for (const q of m.snap?.queues ?? []) {
      const items = q.items ?? [];
      const byId = new Map(items.map((it) => [String(it.id), it]));
      for (const it of items) {
        const card = `${q.name}/${it.id}`, d = dotOf(it);
        if (it.state === 'done' || hide(m.name, card, it)) continue;
        by.get(by.has(d) ? d : 'wait').push({ kind: 'card', machine: m.name, queue: q.name, card, it, depth: 0, selectable: true, other,
          hold: holds.get(card) ?? null, unread: unread.has(card), at: Number(it.mtime ?? 0) });
      }
      // 줄기 식구: 그 가지 카드와 줄기를 내보내는 카드(land 가 이 가지).
      //   안 끝난 식구가 있으면 「# 줄기」에 한 줄, 식구가 다 끝났는데 내보낼 것이 남았으면 「# 운영 반영만 남음」에 한 줄이다.
      for (const st of q.stems ?? []) {
        const ids = new Set([...(st.ids ?? []).map(String), ...items.filter((it) => st.branch && it.land === st.branch).map((it) => String(it.id))]);
        const members = [...ids].map((id) => byId.get(id)).filter(Boolean);
        const live = members.filter((it) => it.state !== 'done').length;
        // 막힌 줄기(리포 보관됨·원격 가지 없음)도 까닭과 함께 「운영 반영만 남음」에 둔다. X 로 뺀다(agent-env/520).
        if (!live && !st.exportable && !(st.blocked && !st.dropped)) continue;
        const card = stemCard(st);
        by.get(live ? 'stem' : 'land').push({ kind: 'stem', machine: m.name, queue: q.name, card, stem: st, depth: 0, selectable: true, other, live,
          unread: unread.has(card), at: Math.max(0, ...members.map((it) => Number(it.mtime ?? 0))) });
      }
    }
  }
  const rows = [];
  for (const [g, label] of GROUPS) {
    const list = by.get(g).sort((a, b) => b.at - a.at || a.card.localeCompare(b.card, undefined, { numeric: true }));
    if (!list.length) continue;
    if (rows.length) rows.push({ kind: 'gap', depth: 0, selectable: false });
    rows.push({ kind: 'group', group: g, label, depth: 0, selectable: false, n: list.length }, ...list.map((r) => ({ ...r, group: g })));
  }
  return rows;
}

// 끝난 줄기 보기(e): 카드가 다 끝났고 내보낼 것도 없는 줄기·배치 가지를 끝난 날짜로 묶는다. 최근 날짜가 위, 날짜를 모르면 맨 아래.
//   날짜는 q ls 줄기의 ended(마지막 카드 파일 시각)다. 줄은 진행 목록의 줄기 줄과 같아서 Enter 는 줄기 대화, a 는 그 줄기에 새 작업이다.
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
export function endedRows(machines = [], { now = Date.now() } = {}) {
  const list = [];
  for (const [mi, m] of machines.entries()) {
    const other = machines.length > 1 && mi > 0;
    for (const q of m.snap?.queues ?? []) {
      const items = new Map((q.items ?? []).map((it) => [String(it.id), it]));
      for (const st of q.stems ?? []) {
        if (!/^(stem|batch)\//.test(String(st.branch ?? '')) || st.exportable || st.blocked || st.left?.length) continue;
        if ((st.ids ?? []).some((id) => items.get(String(id)) && items.get(String(id)).state !== 'done')) continue;
        list.push({ kind: 'stem', machine: m.name, queue: q.name, card: stemCard(st), stem: st, depth: 0, selectable: true, other, live: 0, ended: true, at: Number(st.ended ?? 0) });
      }
    }
  }
  const p2 = (x) => String(x).padStart(2, '0'), t = new Date(now);
  const dayOf = (ms) => {
    if (!ms) return '날짜 모름';
    const d = new Date(ms), md = `${p2(d.getMonth() + 1)}/${p2(d.getDate())}`;
    return d.toDateString() === t.toDateString() ? `오늘 ${md}` : `${md} (${WEEK[d.getDay()]})`;
  };
  const rows = [];
  let last = null;
  for (const r of list.sort((a, b) => (b.at || -1) - (a.at || -1) || a.card.localeCompare(b.card, undefined, { numeric: true }))) {
    const day = dayOf(r.at);
    if (day !== last) {
      if (rows.length) rows.push({ kind: 'gap', depth: 0, selectable: false });
      rows.push({ kind: 'group', group: 'ended', label: day, depth: 0, selectable: false });
      last = day;
    }
    rows.push({ ...r, group: 'ended' });
  }
  return { rows, n: list.length };
}

// 카드 한 줄 조각: [시각, 제목, @큐/번호, 꼬리]. 좁으면 꼬리를 먼저, 그다음 시각을 뺀다. 제목은 마지막에 자른다.
export function cardParts(r, now = Date.now()) {
  if (r.kind === 'stem') {
    const topic = String(r.stem.topic ?? r.card.slice(6));
    // 끝난 줄기는 날짜 묶음 아래라 시각만(HH:MM) 쓴다.
    if (r.ended) return { when: r.at ? whenOf(r.at, r.at) : '', title: `${topic} · 카드 ${r.stem.count ?? (r.stem.ids ?? []).length}장`, at: `@${r.queue}`, tail: r.other ? r.machine : '' };
    // 운영 반영만 남은 줄기 꼬리: 막힌 까닭이나 지난 내보내기 실패(agent-env/520).
    const why = r.live ? '' : r.stem.blocked ? `${r.stem.blocked} · X 빼기` : r.stem.failed ? '내보내기 실패' : '';
    return { when: whenOf(r.at, now), title: r.live ? `줄기 ${topic} · 카드 ${r.live}장` : topic, at: `@${r.queue}`, tail: [r.other ? r.machine : '', why].filter(Boolean).join(' · ') };
  }
  return { when: whenOf(r.at ?? r.it?.mtime, now), title: titleOf(r.it), at: `@${r.card}`, tail: tailOf(r) };
}

// 줄 하나 → 글. 카드: 「HH:MM 제목 @큐/번호 꼬리」. 강조색은 초록 하나(@번호)이고, 내 차례 카드만 제목이 굵다.
export function rowLine(r, { width = SIDEBAR_W, color = false, selected = false, active = true, now = Date.now() } = {}) {
  const c = paint(color);
  const mark = selected ? c(active ? 'white' : 'gray', '▌') : ' ';
  const W = Math.max(1, width - 1);
  const line = (body) => mark + pad(fit(body, W), W);
  if (r.kind === 'gap') return ' '.repeat(width);
  if (r.kind === 'decide') { const [a, b] = turnText(r); return line(`${r.n ? c('bold', a) : a} ${c('gray', b)}`); }
  if (r.kind === 'ended-head') return line(`${r.n ? `끝난 줄기 ${r.n}개.` : '끝난 줄기 없음.'} ${c('gray', 'Enter 대화 · a 새 작업으로 다시 살려요')}`);
  if (r.kind === 'group') return line(c('gray', `# ${r.label}`));
  if (r.kind === 'global') return line(c('bold', '전체'));
  if (r.kind !== 'card' && r.kind !== 'stem') return line('');
  const p = cardParts(r, now);
  if (!p.when) p.when = null;
  const sz = (o) => (o.when && p.when ? cols(p.when) + 1 : 0) + cols(p.title) + 1 + cols(p.at) + (o.tail ? 1 + cols(p.tail) : 0);
  const show = [{ when: true, tail: Boolean(p.tail) }, { when: true, tail: false }, { when: false, tail: false }].find((o) => sz(o) <= W) ?? { when: false, tail: false };
  if (!p.when) show.when = false;
  const room = W - (show.when ? cols(p.when) + 1 : 0) - 1 - cols(p.at) - (show.tail ? 1 + cols(p.tail) : 0);
  const title = fit(p.title, Math.max(1, room));
  const t = r.group === 'me' ? c('bold', title) : title;
  return line(`${show.when ? `${c('gray', p.when)} ` : ''}${t} ${c('green', p.at)}${show.tail ? ` ${c('gray', p.tail)}` : ''}`);
}

// ---------- q 명령 ----------
// 사이드바 조작 → q 인자와 표준 입력. req: {action, card, text?, queue?, topic?}
export function commandOf(req) {
  const { action, card, text } = req;
  if (action === 'merge') return { args: ['pr', card, '--run'] };
  if (action === 'ok') return { args: ['ok', card] };
  // 줄기 빼기: q land <큐> <가지> --drop "<까닭>" (agent-env/520).
  if (action === 'drop') return { args: ['land', req.queue, req.branch, '--drop', String(text ?? req.why ?? '').trim() || '주인이 뺌'] };
  // 결정 판의 「다시」: 말을 표준 입력으로 준다(여러 줄).
  if (action === 'say') return { args: ['say', card], input: `${String(text ?? '').trim()}\n` };
  if (action === 'answer') return { args: ['answer', card, String(text ?? '').trim()] };
  if (action === 'add') {
    const body = String(text ?? '').trim();
    const title = body.split('\n')[0].replace(/^#\s*/, '').trim();
    const spec = `${/^# /.test(body) ? '' : `# ${title}\n\n`}${body}${req.topic ? `\n\n줄기: ${req.topic}` : ''}\n`;
    return { args: ['add', '--queue', req.queue, '--title', title], input: spec };
  }
  throw new Error(`모르는 사이드바 조작: ${action}`);
}

// 기본 실행: 이 기기 q 를 Q_FROM=owner 로 부른다.
export function execQ(args, { input, qBin = 'q', env = process.env } = {}) {
  return new Promise((res) => {
    const p = spawn(qBin, args, { env: { ...env, Q_FROM: 'owner' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('error', (e) => res({ code: 127, stdout, stderr: String(e.message) }));
    p.on('close', (code) => res({ code: code ?? 1, stdout, stderr }));
    p.stdin.on('error', () => {});
    p.stdin.end(input ?? '');
  });
}

// 데몬 쪽: q 명령을 실행하고 결과 한 줄을 카드 대화에 남긴다. note(card, event) 는 agent.note 다.
export async function runAction(req, { exec = execQ, note = () => {} } = {}) {
  const { args, input } = commandOf(req);
  let r = await exec(args, { input });
  // q pr --run 은 draft PR 이면 올리기만 한다. 내보내기는 한 번 눌러 머지까지 가야 하므로 한 번 더 부른다(러너 자동 머지와 같다).
  if (req.action === 'merge' && r.code === 0 && / PR 올림: /.test(String(r.stdout))) r = await exec(args, { input });
  const first = (s) => String(s ?? '').trim().split('\n')[0];
  // 작업 제목(고른 카드·새 작업)과 주인이 쓴 말은 PO 말로 바꾸지 않는다.
  const keep = [req.title, req.action === 'add' ? args[args.indexOf('--title') + 1] : null, req.text];
  const said = poText(r.code === 0 ? first(r.stdout) || '됨' : `실패: ${first(r.stderr) || first(r.stdout) || `종료 코드 ${r.code}`}`, keep);
  // 새 카드는 새 카드 대화에 남긴다. 번호를 못 읽으면 고른 줄(카드·줄기·전체)에 남긴다.
  const made = req.action === 'add' && r.code === 0 ? String(r.stdout).match(/([\w.-]+\/\d{1,4}) 를 할 일에 넣었다/)?.[1] : null;
  const card = made ?? req.card ?? GLOBAL;
  const cmd = `q ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
  const event = { type: 'q2.sidebar', action: req.action, cmd, code: r.code, text: `사이드바 ${ACTION_LABEL[req.action]}: ${cmd} → ${said}` };
  await note(card, event);
  return { ok: r.code === 0, card, cmd, code: r.code, text: event.text, stdout: r.stdout, stderr: r.stderr };
}

// ---------- 사이드바 상태 ----------
// run(machine, req) → Promise<{ok, text}>. 앱은 그 기기 q2d 로 보낸다. onOpen({machine, card}) 은 Enter.
export function createSidebar({ machines = [], run, onOpen = () => {}, now = Date.now, decide = null, hide } = {}) {
  const folded = new Set();
  // decide 를 주면 맨 위에 「정할 것 N」 줄을 둔다. 함수면 그 수를 쓴다({n, work}). 처음부터 그 줄이 골라져 있다.
  const counts = (ms) => (typeof decide === 'function' ? decide(ms) : (() => {
    const its = ms.flatMap((m) => (m.snap?.queues ?? []).flatMap((q) => q.items ?? []));
    return { n: its.filter((it) => dotOf(it) === 'me').length, work: its.filter((it) => dotOf(it) === 'work').length };
  })());
  // 맨 위는 상태 한 줄(「내 차례 N. 일꾼 N명이 일하는 중.」)이고 빈 줄 하나 뒤에 묶음이 온다.
  // view: 'live' 진행 목록 · 'ended' 끝난 줄기(e 로 오간다).
  let view = 'live';
  const build = () => {
    if (view === 'ended') {
      const e = endedRows(data, { now: now() });
      return [{ kind: 'ended-head', n: e.n, depth: 0, selectable: false }, ...(e.rows.length ? [{ kind: 'gap', depth: 0, selectable: false }] : []), ...e.rows];
    }
    const list = buildRows(data, folded, { now: now(), hide });
    if (!decide) return list;
    return [{ kind: 'decide', machine: null, card: DECIDE, depth: 0, selectable: true, ...counts(data) }, ...(list.length ? [{ kind: 'gap', depth: 0, selectable: false }] : []), ...list];
  };
  let data = machines, rows = build(), top = 0;
  const first = () => Math.max(0, rows.findIndex((r) => r.selectable));   // 묶음 머리줄·빈 줄에는 서지 않는다
  let sel = first();
  let mode = 'list', pending = null, input = '', status = '';
  const keyOf = (r) => `${r?.machine ?? ''}|${r?.card ?? ''}`;
  const target = () => rows[sel];
  // 접기: 고른 줄이 머리줄(큐·줄기)이면 그것을, 카드면 그 카드가 든 줄기(없으면 큐)를 접고 편다. 접으면 머리줄로 올라선다.
  function toggleFold(at = sel) {
    let i = at;
    while (i >= 0 && !rows[i].fold) i--;
    const r = rows[at];
    if (r.kind === 'card') { for (i = at; i >= 0; i--) if (rows[i].fold && rows[i].depth < r.depth) break; }
    if (i < 0 || !rows[i].fold) return false;
    const h = rows[i];
    if (folded.has(h.fold)) folded.delete(h.fold); else folded.add(h.fold);
    rows = build();
    const j = rows.findIndex((x) => x.fold === h.fold); sel = j >= 0 ? j : 0;
    return true;
  }
  const move = (d) => { for (let i = sel + d; i >= 0 && i < rows.length; i += d) if (rows[i].selectable) { sel = i; return; } };

  function ask(action) {
    const r = target();
    if (action === 'add') {
      if (!r.queue) { status = '작업이나 작업 묶음을 고른 뒤 a'; return; }
      pending = { action, machine: r.machine, queue: r.queue, card: r.card, topic: r.kind === 'stem' ? r.stem.topic : undefined };
      mode = 'input'; input = ''; return;
    }
    if (action === 'drop') {
      if (r.kind !== 'stem' || r.live || r.ended) { status = '운영 반영만 남은 작업 묶음에서 X'; return; }
      const why = r.stem.blocked ?? (r.stem.failed ? '내보내기 실패' : '주인이 뺌');
      pending = { action, machine: r.machine, queue: r.queue, card: r.card, branch: r.stem.branch, why, title: String(r.stem.topic ?? ''),
        ask: `작업 묶음을 뺄까요? (${why}) 다시 뜨지 않아요`, yes: false };
      mode = 'confirm'; return;
    }
    if (r.kind !== 'card') { status = r.kind === 'stem' ? '작업 묶음 일은 대화로 말해 주세요' : '작업을 고른 뒤 눌러 주세요'; return; }
    if ((action === 'merge' || action === 'ok') && r.it.state !== 'inbox') { status = `${r.it.id} 는 내 확인이 필요한 작업이 아니에요`; return; }
    // 제목은 q 결과 한 줄에서 PO 말로 바꾸지 않을 글이다(runAction keep).
    const title = String(r.it.title ?? '').trim() || titleOf(r.it);
    pending = { action, machine: r.machine, card: r.card, queue: r.queue, ...(title ? { title } : {}) };
    if (action === 'answer') { mode = 'input'; input = ''; } else { mode = 'confirm'; pending.yes = false; }   // 「안 한다」에 선 채로 묻는다
  }

  async function fire() {
    const req = { ...pending, ...(mode === 'input' ? { text: input } : {}) };
    delete req.ask; delete req.yes;
    const { machine } = req; delete req.machine;
    mode = 'list'; pending = null; input = '';
    if (!run) { status = '실행할 곳이 없어요'; return { error: status }; }
    try { const r = await run(machine, req); status = r?.text ?? (r?.ok ? '됨' : '실패'); return r; }
    catch (e) { status = `실패: ${e.message ?? e}`; return { ok: false, error: status }; }
  }

  return {
    get rows() { return rows; },
    get selected() { return rows[sel]; },
    get top() { return top; },
    get mode() { return mode; },
    get view() { return view; },
    // 진행 목록 ↔ 끝난 줄기. 바꾸면 첫 줄에 선다.
    toggleView(to = view === 'ended' ? 'live' : 'ended') { view = to; rows = build(); sel = first(); top = 0; status = ''; },
    get status() { return status; },
    note(text) { status = String(text ?? ''); },
    // 확인 줄의 묻는 말을 바꾼다(결정 판의 「운영에 내보낼까요?」). 확인 중일 때만 먹는다.
    confirmAs(ask) { if (mode === 'confirm' && pending) pending.ask = String(ask); },
    get input() { return input; },
    get pending() { return pending; },
    get input() { return input; },
    // 새 큐 읽기. 고른 줄은 같은 기기·카드로 남긴다.
    update(next) {
      const k = keyOf(rows[sel]); data = next; rows = build();
      const i = rows.findIndex((r) => r.selectable && keyOf(r) === k); sel = i >= 0 ? i : first();
    },
    toggleFold,
    foldAt(row) { return row >= 0 && row < rows.length && rows[row].fold ? toggleFold(row) : false; },
    // 답 입력을 연다(카드 판의 A·B·a). prefill 은 입력줄에 미리 채울 말.
    answer(prefill = '') { ask('answer'); if (mode === 'input') input = String(prefill); },
    // 고른 답을 입력줄을 거치지 않고 바로 보낸다(질문 카드의 선택지). 빈 답은 보내지 않는다.
    answerNow(text) {
      if (!String(text ?? '').trim()) return null;
      ask('answer');
      if (mode !== 'input') return null;
      input = String(text);
      return fire();
    },
    select(machine, card) { const i = rows.findIndex((r) => r.selectable && r.machine === machine && r.card === card); if (i >= 0) sel = i; return i >= 0; },
    // 키 하나. 이름은 tui.mjs KeyReader 의 것({name,text}) 또는 글자다. 조작이면 Promise 를 돌려준다.
    key(k) {
      const name = typeof k === 'string' ? k : k.name;
      const text = typeof k === 'string' ? ([...k].length === 1 ? k : null) : k.text ?? null;
      if (mode === 'input') {
        if (name === 'esc') { mode = 'list'; pending = null; input = ''; status = ''; return null; }
        if (name === 'newline' || name === '\x1b\r') { input += '\n'; return null; }
        if (name === 'enter') return input.trim() ? fire() : null;
        if (name === 'backspace') { input = [...input].slice(0, -1).join(''); return null; }
        if (name === 'paste') { input += String(k.text ?? '').replace(/\r\n?/g, '\n'); return null; }
        if (text && !/^[\x00-\x1f]$/.test(text)) input += text;
        return null;
      }
      // 한글 자판: ㅓ→j · ㅁ→m · ㄹ→F(Shift 를 눌러도 ㄹ 이다) · ㅛ→y.
      let key = text && /^[^\x00-\x7f]$/.test(text) ? qwertyOf(text) ?? name : name;
      if (key === 'f' && name !== 'f') key = 'F';
      if (key === 'x' && name !== 'x') key = 'X';   // ㅌ 은 X(줄기 빼기)다
      if (mode === 'confirm') {
        // ←→(↑↓·Tab)로 「한다 · 안 한다」를 옮기고 Enter 로 정한다. y·n 은 바로 정한다.
        if (key === 'left' || key === 'up' || key === 'h') { pending.yes = true; return null; }
        if (key === 'right' || key === 'down' || key === 'l') { pending.yes = false; return null; }
        if (key === 'tab') { pending.yes = !pending.yes; return null; }
        if (key === 'y' || (key === 'enter' && pending.yes)) return fire();
        mode = 'list'; pending = null; status = '취소했어요'; return null;
      }
      status = '';
      if (key === 'e' || (key === 'esc' && view === 'ended')) { this.toggleView(key === 'esc' ? 'live' : undefined); return { view }; }
      if (key === 'j' || key === 'down') move(1);
      else if (key === 'k' || key === 'up') move(-1);
      else if (key === 'space' || key === ' ') toggleFold();
      else if ((key === 'h' || key === 'left') && rows[sel].fold && !rows[sel].folded) toggleFold();
      else if ((key === 'l' || key === 'right') && rows[sel].fold && rows[sel].folded) toggleFold();
      else if (key === 'enter' && rows[sel].kind === 'queue') toggleFold();
      else if (key === 'enter' && rows[sel].kind === 'decide') { onOpen({ machine: null, card: DECIDE }); return { decide: true }; }
      else if (key === 'enter') { const r = target(); onOpen({ machine: r.machine, card: r.card }); return { open: r.card, machine: r.machine }; }
      else if (key === 'm') ask('merge');
      else if (key === 'o') ask('ok');
      else if (key === 'F') ask('answer');
      else if (key === 'a') ask('add');
      else if (key === 'X') ask('drop');
      return null;
    },
    // 줄 목록. height 가 있으면 고른 줄이 보이게 잘라 보이고, 맨 아래 한 줄은 확인·입력·결과·키 안내다.
    render({ width = SIDEBAR_W, height = 0, color = false, active = true } = {}) {
      const c = paint(color), t = now();
      // 상태 줄의 수는 그릴 때마다 다시 센다.
      if (decide && rows[0]?.kind === 'decide') rows[0] = { ...rows[0], ...counts(data) };
      const lines = rows.map((r, i) => rowLine(r, { width, color, selected: i === sel, active, now: t }));
      let foot;
      if (mode === 'confirm') {
        const id = pending.card.split('/').pop(), ask = pending.ask ?? `${ACTION_LABEL[pending.action]}할까요?`;
        const both = pending.yes ? '❯한다 · 안 한다' : '한다 · ❯안 한다';
        // 좁으면 번호를 빼고, 더 좁으면 선 답만 보인다.
        foot = [`${id} ${ask}  ${both}`, `${ask}  ${both}`, `${ask} ❯${pending.yes ? '한다' : '안 한다'} ←→`].find((x) => cols(x) <= width) ?? `❯${pending.yes ? '한다' : '안 한다'} ←→`;
      }
      else if (mode === 'input') foot = `${ACTION_LABEL[pending.action]} ❯ ${input.replace(/\n/g, ' ')}▏`;
      else foot = status || promptLines('', { width, color }).lines[0];   // 입력줄: 대화와 같은 「> 」 꼴, 커서만
      foot = pad(fit(foot, width), width);
      if (!(height > 1)) return [...lines, foot];
      const room = height - 1;
      if (sel < top) top = sel; else if (sel >= top + room) top = sel - room + 1;
      top = Math.max(0, Math.min(top, Math.max(0, lines.length - room)));
      const body = lines.slice(top, top + room);
      while (body.length < room) body.push(' '.repeat(width));
      return [...body, foot];
    },
  };
}
