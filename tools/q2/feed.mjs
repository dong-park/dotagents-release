// q2 큐 소식: q 가 적는 전이 로그(<큐 폴더>/.events.jsonl)를 따라 읽어 chief 를 깨운다.
//   사고(CI 실패·PR 충돌·일꾼 마지막 멈춤)는 로그 줄로 깨운다.
//   주인 차례는 로그 줄이 오거나 주기가 돌 때 큐 모습을 다시 읽어, dotOf 가 me 로 바뀐 카드로 깨운다.
//   나머지 줄은 깨우지 않는다. 큐 모습은 앱 사이드바로만 간다.
// 넘긴 자리(seq)와 주인 차례 카드 목록은 statePath 에 둔다. 다시 뜨면 그다음 줄부터 넘긴다.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { dotOf } from './sidebar.mjs';

// settleMs: 주인 차례가 이만큼 이어져야 깨운다. 러너가 확인함을 쓰고 머지하기 전, 일꾼 실행이 끝나고 러너가 다시 띄우기 전처럼
// 1틱(약 70초) 안에 풀리는 잠깐의 주인 차례로 chief 를 깨우지 않는다. 그런 차례는 10초~1분 만에 풀린다.
export const DEFAULTS = { pollMs: 30_000, tailMs: 2_000, holdMs: 10 * 60_000, settleMs: 90_000 };
// 로그 자리는 q 가 안다(q events --path). q2 는 큐 폴더 경로를 직접 만들지 않는다.
export const qLogPath = (qBin = 'q') => new Promise((res, rej) => execFile(qBin, ['events', '--path'], { timeout: 10_000 }, (e, out) => (e ? rej(e) : res(out.trim()))));

// 로그 줄 종류. 깨울 줄은 WAKE 가 참인 줄이다. KNOWN 에 없는 종류는 기록만 하고 대조 스크립트가 따로 센다.
const KNOWN = new Set(['add', 'propose', 'move', 'block', 'edit', 'check', 'ci', 'conflict', 'note', 'reserve', 'unreserve', 'worker_start', 'worker_stop']);
const WAKE = {
  ci: (r) => r.to === 'failure',
  conflict: () => true,
  worker_stop: (r) => r.to === 'final',
};
export function wakeOf(r) {
  if (WAKE[r?.kind]) return WAKE[r.kind](r) ? 'wake' : 'record';
  return KNOWN.has(r?.kind) ? 'record' : 'unknown';
}
const short = (h) => (h ? String(h).slice(0, 7) : null);
export function accidentText(r) {
  const card = `${r.q}/${r.id}`;
  if (r.kind === 'ci') return `${card} CI 실패${r.head ? ` · head ${short(r.head)}` : ''}${r.text ? ` · ${r.text}` : ''}`;
  if (r.kind === 'conflict') return `${card} PR 충돌${r.head ? ` · head ${short(r.head)}` : ''}`;
  if (r.kind === 'worker_stop') return `${card} 일꾼 멈춤${r.text ? ` · ${r.text}` : ''}`;
  return `${card} ${r.kind}`;
}

// 줄 하나 = seq 하나. 깨진 줄도 자리를 차지한다(kind: 'bad').
const parseRow = (l) => { try { return JSON.parse(l); } catch { return { kind: 'bad' }; } };
export function readRows(file) {
  let data;
  try { data = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const end = data.lastIndexOf('\n');
  return end < 0 ? [] : data.slice(0, end).split('\n').map(parseRow);
}

// q ls --json 출력(문자열 또는 객체)을 {"queue/id": item} 으로 편다. 모양: {queues:[{name,items}]} | [{name,items}] | [item..] | {machine,snap:{queues}}[]
export function flatten(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const out = {};
  const addItems = (queue, items) => { for (const it of items || []) {
    const q = it.queue ?? queue; if (!q || it.id == null) continue;
    out[`${q}/${it.id}`] = it; } };
  const walk = (n) => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    if (n.snap) return walk(n.snap);
    if (Array.isArray(n.queues)) { for (const q of n.queues) addItems(q.name, q.items); return; }
    if (Array.isArray(n.items)) { addItems(n.name, n.items); return; }
    if (n.id != null && n.state != null) addItems(null, [n]);
  };
  walk(data);
  return out;
}
const KIND_WORD = { question: '질문', result: '결과' };
export function turnText(card, it) {
  const what = it.questions?.[0]?.label === '진행' ? '제안' : KIND_WORD[it.kind] ?? (it.pr ? '결과' : it.top ?? '카드');
  const title = String(it.short ?? '').trim() || String(it.title ?? '').trim();
  return `${card} 주인 차례 · ${what}${title ? ` · ${title}` : ''}`;
}

// 카드마다 마지막 사건만 남기고 건너뛴 수를 붙인다.
export function coalesce(pending) {
  const by = new Map();
  for (const p of pending) {
    const cur = by.get(p.card);
    by.set(p.card, { ...p, skipped: cur ? cur.skipped + 1 : 0 });
  }
  return [...by.values()].map((p) => `- ${p.text}${p.skipped ? ` (앞 사건 ${p.skipped}개 건너뜀)` : ''}`).join('\n');
}

// agent: { news(text, meta), note(card, event) } · read(): q ls 출력 · busy(): chief 가 턴 중인가
// logPath: 문자열이거나 그 자리를 돌려주는 함수(기본: q 에 묻는다). start 때 한 번 정한다.
export function createFeed({ agent, read, busy = () => false, logPath: logAt = () => qLogPath(), statePath,
  pollMs = DEFAULTS.pollMs, tailMs = DEFAULTS.tailMs, holdMs = DEFAULTS.holdMs, settleMs = DEFAULTS.settleMs, now = Date.now, onError = () => {} }) {
  const saved = (() => { try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { return null; } })();
  let logPath = null, seq = 0, offset = 0, turns = saved?.turns ? new Set(saved.turns) : null;
  let pending = [], lastRead = -Infinity, timer = null, again = false, started = false, stopped = false;

  // 시작 자리: 저장한 seq 까지 건너뛴다. 저장이 없으면(처음) 지금 끝에서 시작한다. 지난 줄로 chief 를 깨우지 않는다.
  function seek() {
    let data = '';
    try { data = fs.readFileSync(logPath, 'utf8'); } catch {}
    const want = saved?.seq ?? Infinity;
    let i = 0;
    while (seq < want) { const j = data.indexOf('\n', i); if (j < 0) break; i = j + 1; seq++; }
    offset = Buffer.byteLength(data.slice(0, i));
    if (!saved) save([]);
    agent.note?.(null, { type: 'q2.feed', from: seq, saved: Boolean(saved) });
  }
  // 아직 넘기지 않은 사건이 있으면 그 앞까지만 넘긴 것으로 적는다. 넘기지 않은 주인 차례 카드는 목록에서 뺀다.
  function save(held = pending) {
    const lows = held.filter((p) => p.seq != null).map((p) => p.seq - 1);
    const heldCards = new Set(held.filter((p) => p.turn).map((p) => p.card));
    const st = { seq: lows.length ? Math.min(seq, ...lows) : seq, turns: turns ? [...turns].filter((c) => !heldCards.has(c)) : null, at: new Date(now()).toISOString() };
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const tmp = `${statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st) + '\n');
    fs.renameSync(tmp, statePath);
  }
  // 새로 붙은 완성된 줄만 읽는다. 줄바꿈이 없는 꼬리는 다음에 읽는다.
  function tail() {
    let fd;
    try { fd = fs.openSync(logPath, 'r'); } catch { return 0; }
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= offset) return 0;
      const buf = Buffer.alloc(size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset);
      const end = buf.lastIndexOf(0x0a);
      if (end < 0) return 0;
      offset += end + 1;
      const lines = buf.subarray(0, end).toString('utf8').split('\n');
      for (const l of lines) {
        seq++;
        const r = parseRow(l);
        if (wakeOf(r) === 'wake') pending.push({ seq, card: `${r.q}/${r.id}`, text: accidentText(r), at: now() });
      }
      return lines.length;
    } finally { fs.closeSync(fd); }
  }
  // turns: 깨웠거나 처음부터 주인 차례였던 카드. since: 주인 차례가 된 때(아직 안 깨움). 주인 차례를 벗어나면 둘에서 뺀다.
  const since = new Map();
  function turnsOf(raw) {
    const me = new Set(), items = flatten(raw), t = now();
    for (const [card, it] of Object.entries(items)) if (dotOf(it) === 'me') me.add(card);
    for (const card of [...since.keys()]) if (!me.has(card)) since.delete(card);
    if (!turns) { turns = me; return; }
    for (const card of [...turns]) if (!me.has(card)) turns.delete(card);
    for (const card of me) {
      if (turns.has(card)) continue;
      if (!since.has(card)) since.set(card, t);
      if (t - since.get(card) < settleMs) continue;
      since.delete(card); turns.add(card);
      pending.push({ seq: null, card, text: turnText(card, items[card]), turn: true, at: t });
    }
  }
  // chief 가 턴 중이면 쌓아 둔다. holdMs 넘게 쌓였으면 그래도 보낸다(pi 가 다음 말로 줄 세운다).
  async function flush() {
    if (!pending.length) return false;
    if (busy() && now() - Math.min(...pending.map((p) => p.at)) < holdMs) return false;
    const batch = pending; pending = [];
    const text = coalesce(batch);
    const seqs = batch.map((p) => p.seq).filter((s) => s != null);
    const cards = [...new Set(batch.filter((p) => p.turn).map((p) => p.card))];
    try { await agent.news(text, { seqs, turns: cards }); }
    catch (e) { pending = [...batch, ...pending]; throw e; }
    finally { save(); }
    return true;
  }
  // 도는 중에 불리면 한 바퀴 더 돌게 하고 그 바퀴가 끝날 때까지 기다린다.
  let current = null, wantForce = false;
  // 주인 차례가 되길 기다리는 카드가 있으면 settleMs 가 지난 뒤 다시 읽는다.
  function tick({ force = false } = {}) {
    wantForce ||= force;
    if (current) { again = true; return current; }
    current = (async () => {
      try {
        do {
          again = false;
          const n = tail();
          const due = [...since.values()].some((at) => now() - at >= settleMs);
          if (n || wantForce || due || now() - lastRead >= pollMs) {
            lastRead = now(); wantForce = false;
            turnsOf(await read());
          }
          await flush();
          save();
        } while (again);
      } catch (e) { onError(e); } finally { current = null; }
    })();
    return current;
  }
  return {
    tick, flush,
    get pending() { return pending; }, get seq() { return seq; },
    async start() {
      if (timer || started) return;
      started = true; stopped = false;
      logPath = typeof logAt === 'function' ? await logAt() : logAt;
      if (stopped) return;
      seek();
      timer = setInterval(() => tick(), tailMs); timer.unref?.();
      return tick({ force: true });
    },
    stop() { stopped = true; started = false; clearInterval(timer); timer = null; },
  };
}
