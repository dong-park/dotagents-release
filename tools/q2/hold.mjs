// q2 맡긴 일(스펙 §7). 주인이 대화에서 허락한 「~면 ~해」를 데몬이 붙잡아 두고 30초마다 조건을 본다.
// 실행은 이 코드가 한다. 에이전트는 등록(q2 hold add)만 하고 실행하지 않는다.
//   조건이 맞고 허락 때 붙잡은 것(PR 이 있으면 head 7자, 없으면 최신 결과 해시)이 그대로면 정해진 q 명령을 부른다.
//   붙잡은 것이 바뀌었으면 실행하지 않고 멈춘다(hold_paused). 에이전트를 깨워 주인에게 다시 묻게 한다.
//   q 명령이 거절하면(판정 게이트 등) 실행하지 않은 것으로 두고 멈춘다(hold_refused).
// 기록: ~/.q2/holds.json  [{id, card(기기/큐/번호), action, text?, cond, head?, hash?, said, at, status, why?, ...}]
// status: waiting → running → done | paused | refused | gone | cancelled
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { flatten } from './feed.mjs';

export const DEFAULTS = { pollMs: 30_000, file: path.join(os.homedir(), '.q2', 'holds.json') };
export const ACTIONS = ['merge', 'ok', 'answer'];
const selfMachine = () => os.hostname().replace(/\.local$/, '');
const h7 = (s) => (s ? String(s).slice(0, 7).toLowerCase() : null);

// 「기기/큐/번호」 또는 「큐/번호」 → {machine, qcard}. 큐 이름에 / 가 없다고 본다.
export function parseCard(card, machine = selfMachine()) {
  const parts = String(card ?? '').trim().split('/').filter(Boolean);
  if (parts.length === 2) return { machine, qcard: parts.join('/') };
  if (parts.length === 3) return { machine: parts[0], qcard: parts.slice(1).join('/') };
  throw new Error(`카드 꼴이 아니다: ${card} (기기/큐/번호)`);
}

// 지금 카드 모습 → 붙잡을 것. PR 이 있으면 head, 없으면 결과 해시.
const prOf = (it) => (it?.pr ? (typeof it.pr === 'string' ? it.pr : it.pr.url ?? it.pr) : null);
const headOf = (it) => h7(it?.ci?.head);
const ciGreen = (it) => it?.ci?.state === 'success' && !it.ci.stale;

function runQ(qBin, args, env) {
  return new Promise((res) => execFile(qBin, args, { env: { ...process.env, Q_FROM: 'owner', ...env }, maxBuffer: 32 << 20, timeout: 300_000 },
    (e, stdout, stderr) => res({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? e?.message ?? '') })));
}

export function commandOf(h) {
  const q = h.qcard;
  if (h.action === 'merge') return ['pr', q, '--run'];
  if (h.action === 'ok') return ['ok', q];
  if (h.action === 'answer') return ['answer', q, h.text];
  throw new Error(`모르는 할 일: ${h.action}`);
}

export function createHolds({
  file = DEFAULTS.file, qBin = 'q', machine = selfMachine(), pollMs = DEFAULTS.pollMs,
  read, exec, agent = null, emit = () => {}, now = () => new Date().toISOString(), onError = () => {},
} = {}) {
  read ??= async () => { const r = await runQ(qBin, ['ls', '--json']); if (r.code) throw new Error(r.stderr.trim() || `q ls exit ${r.code}`); return r.stdout; };
  exec ??= (args) => runQ(qBin, args);
  let holds = [];
  try { holds = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  // 데몬이 실행 중에 죽었으면 그 건은 결과를 모른다. 다시 실행하지 않고 멈춤으로 둔다.
  for (const h of holds) if (h.status === 'running') Object.assign(h, { status: 'paused', why: '실행 중 데몬이 멈춰 결과를 모른다' });
  let timer = null, busy = false;

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(holds, null, 2) + '\n');
    fs.renameSync(tmp, file);
  };
  const cardOf = (h) => `${h.machine}/${h.qcard}`;
  async function snapshot() { return flatten(await read()); }

  // 사건: 앱에 알리고 카드 대화에 남긴다. 멈춤·거절은 에이전트를 깨워 주인에게 묻게 한다.
  async function tell(kind, h, text, { wake = false } = {}) {
    const ev = { type: `q2.${kind}`, hold: { ...h }, text };
    emit(kind, { card: h.qcard, hold: { ...h }, text });
    try {
      if (wake && agent?.news) await agent.news(`${text} 실행하지 않았다. 주인에게 다시 물어라.`);
      else agent?.note?.(h.qcard, ev);
    } catch (e) { onError(e); }
  }

  async function add({ card, action, text = null, head = null, hash = null, said = '' } = {}) {
    const { machine: m, qcard } = parseCard(card, machine);
    if (m !== machine) throw new Error(`${m} 기기 카드다. 맡긴 일은 그 기기에서 말해 달라 (여기는 ${machine})`);
    if (!ACTIONS.includes(action)) throw new Error(`할 일은 ${ACTIONS.join('·')} 중 하나다: ${action}`);
    if (action === 'answer' && !String(text ?? '').trim()) throw new Error('답 보내기는 --text 가 있어야 한다');
    if (!String(said ?? '').trim()) throw new Error('주인 말 원문(--said)이 있어야 한다');
    const it = (await snapshot())[qcard];
    if (!it) throw new Error(`${qcard} 카드를 큐에서 못 찾았다`);
    const pr = prOf(it);
    if (action === 'merge' && !pr) throw new Error(`${qcard} 에 PR 이 없어 머지를 맡길 수 없다`);
    const h = { id: null, card: `${machine}/${qcard}`, machine, qcard, action, ...(action === 'answer' ? { text } : {}),
      cond: pr ? 'ci_green' : 'now', pr, said, at: now(), status: 'waiting' };
    if (pr) {
      h.head = h7(head) ?? headOf(it);
      if (!h.head) throw new Error(`${qcard} PR head 를 모른다. --head 로 허락 때 head 를 줘라`);
    } else {
      h.hash = hash ?? it.result_hash ?? null;
      if (!h.hash) throw new Error(`${qcard} 에 붙잡을 결과가 없다`);
    }
    h.id = `h${holds.reduce((n, x) => Math.max(n, Number(String(x.id).slice(1)) || 0), 0) + 1}`;
    holds.push(h); save();
    await tell('hold_added', h, `맡긴 일 ${h.id} 등록: ${qcard} ${action}${pr ? ` · CI 초록이면 · head ${h.head}` : ` · 결과 ${String(h.hash).slice(0, 7)}`}`);
    return h;
  }

  async function cancel(id) {
    const h = holds.find((x) => x.id === id);
    if (!h) throw new Error(`맡긴 일 ${id} 없음`);
    if (!['waiting', 'paused', 'refused'].includes(h.status)) throw new Error(`맡긴 일 ${id} 는 ${h.status} 라 취소할 수 없다`);
    Object.assign(h, { status: 'cancelled', closed_at: now() }); save();
    await tell('hold_cancelled', h, `맡긴 일 ${id} 취소: ${h.qcard} ${h.action}`);
    return h;
  }

  async function pause(h, why, extra = {}) {
    Object.assign(h, { status: 'paused', why, paused_at: now(), ...extra }); save();
    await tell('hold_paused', h, `[맡긴 일 멈춤] ${h.qcard} ${h.action} (${h.id}): ${why}.`, { wake: true });
  }

  // 한 건 판정. 붙잡은 것이 바뀌었는지 먼저 본다. 바뀌었으면 조건과 상관없이 멈춘다.
  async function step(h, it) {
    if (!it) return; // 잠깐 안 보일 수 있다. 다음에 본다
    if (it.state === 'done') { Object.assign(h, { status: 'gone', why: '카드가 이미 끝에 있다', closed_at: now() }); save(); await tell('hold_gone', h, `맡긴 일 ${h.id}: ${h.qcard} 가 이미 끝이라 접었다`); return; }
    if (h.cond === 'ci_green') {
      const pr = prOf(it), cur = headOf(it);
      if (pr && h.pr && pr !== h.pr) return pause(h, `PR 이 바뀌었다 ${h.pr} → ${pr}`, { now_pr: pr });
      if (!cur) return; // CI 기록을 아직 모른다
      if (cur !== h.head) return pause(h, `head 바뀜 ${h.head} → ${cur}`, { now_head: cur });
      if (!ciGreen(it)) return;
    } else {
      const cur = it.result_hash ?? null;
      if (cur !== h.hash) return pause(h, `결과 바뀜 ${String(h.hash).slice(0, 7)} → ${cur ? cur.slice(0, 7) : '없음'}`, { now_hash: cur });
    }
    if (it.state !== 'inbox') return; // 나에게 차례일 때만 한다
    const args = commandOf(h);
    Object.assign(h, { status: 'running', ran_at: now() }); save();
    let r;
    try { r = await exec(args); } catch (e) { r = { code: 1, stdout: '', stderr: String(e.message || e) }; }
    const out = (r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' / ');
    if (r.code === 0) {
      Object.assign(h, { status: 'done', closed_at: now(), out: r.stdout.trim().split('\n').pop() ?? '' }); save();
      await tell('hold_done', h, `맡긴 일 ${h.id} 실행: q ${args.join(' ')}`);
    } else {
      Object.assign(h, { status: 'refused', why: `q ${args[0]} 거절 (exit ${r.code}): ${out}`, closed_at: now() }); save();
      await tell('hold_refused', h, `[맡긴 일 거절] ${h.qcard} ${h.action} (${h.id}): ${h.why}.`, { wake: true });
    }
  }

  async function tick() {
    if (busy || !holds.some((h) => h.status === 'waiting')) return;
    busy = true;
    try {
      const snap = await snapshot();
      for (const h of holds.filter((x) => x.status === 'waiting')) {
        try { await step(h, snap[h.qcard]); } catch (e) { onError(e); }
      }
    } catch (e) { onError(e); } finally { busy = false; }
  }

  // q2d 라우팅: {type:'cmd', cmd:'hold', args:{op, ...}}
  async function command(args = {}) {
    const { op = 'ls', ...rest } = args;
    if (op === 'add') return add(rest);
    if (op === 'cancel') return cancel(rest.id);
    if (op === 'ls') return rest.all ? holds : holds.filter((h) => ['waiting', 'running', 'paused', 'refused'].includes(h.status));
    throw new Error(`모르는 hold 명령: ${op}`);
  }

  return { add, cancel, tick, command, get holds() { return holds; },
    start() { if (!timer) { timer = setInterval(tick, pollMs); timer.unref?.(); tick(); } },
    stop() { clearInterval(timer); timer = null; } };
}

// q2 hold add|ls|cancel 의 인자 → q2d 명령 args.
//   q2 hold add <기기/큐/번호> <merge|ok|answer> --said "주인 말" [--head 7자] [--hash H] [--text "답"]
//   q2 hold ls [--all]     q2 hold cancel <id>
export function parseHoldArgv(argv) {
  const [op = 'ls', ...rest] = argv; const pos = [], o = { op };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--all') o.all = true;
    else if (a.startsWith('--')) o[a.slice(2)] = rest[++i];
    else pos.push(a);
  }
  if (op === 'add') { o.card = pos[0]; o.action = pos[1]; }
  if (op === 'cancel') o.id = pos[0];
  return o;
}

// 소켓으로 q2d 에 hold 명령을 보낸다. 앱의 `q2 hold …` 와 에이전트의 bash 가 쓴다.
export function sendHold(args, { sock = path.join(os.homedir(), '.q2', 'q2d.sock') } = {}) {
  return new Promise((res, rej) => {
    const s = net.connect(sock); let buf = '';
    s.setEncoding('utf8');
    s.on('connect', () => s.write(JSON.stringify({ type: 'cmd', id: 1, cmd: 'hold', args }) + '\n'));
    s.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i < 0) return;
      const m = JSON.parse(buf.slice(0, i)); s.end();
      if (m.type === 'ack') res(m.result); else rej(new Error(m.error ?? 'q2d 오류')); });
    s.on('error', rej);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const r = await sendHold(parseHoldArgv(process.argv.slice(2)), process.env.Q2_SOCK ? { sock: process.env.Q2_SOCK } : {});
    console.log(JSON.stringify(r, null, 2));
  } catch (e) { console.error(`q2 hold: ${e.message}`); process.exit(1); }
}
