import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createDaemon } from './q2d.mjs';

function client(sock) {
  const s = net.connect(sock); s.setEncoding('utf8');
  const msgs = []; const waiters = []; let buf = '';
  s.on('data', (d) => { buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { msgs.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
    waiters.splice(0).forEach(w => w()); });
  const next = async (pred) => { for (;;) { const k = msgs.findIndex(pred); if (k >= 0) return msgs.splice(k, 1)[0];
    await new Promise(r => waiters.push(r)); } };
  return { s, next, send: (m) => s.write(JSON.stringify(m) + '\n'),
    ready: new Promise(r => s.once('connect', r)) };
}

test('two clients attach, exchange lines, detach', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2d-'));
  const sock = path.join(dir, 's.sock');
  const d = createDaemon({ sock, onCommand: (m) => ({ echo: m.cmd }) });
  await d.start();
  const a = client(sock), b = client(sock);
  await Promise.all([a.ready, b.ready]);
  a.send({ type: 'attach' }); b.send({ type: 'attach' });
  const aa = await a.next(m => m.type === 'attached');
  await b.next(m => m.type === 'attached');
  assert.equal(typeof aa.clientId, 'number');
  assert.equal(d.clients.size, 2);

  d.emit('card.update', { card: 'c1' });
  assert.equal((await a.next(m => m.event === 'card.update')).card, 'c1');
  assert.equal((await b.next(m => m.event === 'card.update')).card, 'c1');

  a.send({ type: 'cmd', id: 7, cmd: 'merge' });
  const ack = await a.next(m => m.type === 'ack');
  assert.deepEqual([ack.id, ack.result.echo], [7, 'merge']);

  a.s.write('not json\n');
  assert.equal((await a.next(m => m.type === 'error')).error, 'bad json');

  b.send({ type: 'detach' });
  await b.next(m => m.type === 'detached');
  await a.next(m => m.event === 'client.detached' && m.clientId !== aa.clientId);
  d.emit('x');
  a.send({ type: 'ping' }); await a.next(m => m.type === 'pong');
  assert.ok(!b.s.destroyed && !(await Promise.race([b.next(m => m.event === 'x'), new Promise(r => setTimeout(() => r(false), 100))])));

  a.s.end(); b.s.end();
  await d.stop();
  assert.ok(!fs.existsSync(sock));
  fs.rmSync(dir, { recursive: true });
});

test('q2d: 다른 q2d 가 소켓에 붙어 있으면 두 번째는 뜨지 않는다. 주인 없는 소켓 파일은 치우고 뜬다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2d-one-'));
  const sock = path.join(dir, 's.sock');
  const a = createDaemon({ sock, onCommand: () => ({}) });
  await a.start();
  const b = createDaemon({ sock, onCommand: () => ({}) });
  await assert.rejects(b.start(), /다른 q2d 가 이미 돈다/);
  const c = client(sock); await c.ready;
  c.send({ type: 'ping' }); await c.next(m => m.type === 'pong');
  c.s.end();
  await a.stop();
  fs.writeFileSync(sock, '');
  const d = createDaemon({ sock, onCommand: () => ({}) });
  await d.start();
  await d.stop();
  fs.rmSync(dir, { recursive: true });
});

import { flatten, createFeed, wakeOf, coalesce } from './feed.mjs';
// 가상 q ls --json 출력(가계부 앱을 만드는 myrepo 큐)이다. 610·620·640 은 주인 차례(me), 630 은 chief 물음이라 기다림, 650·660 은 끝이다.
const SAMPLE = JSON.parse(fs.readFileSync(new URL('./testdata/qls-sample.json', import.meta.url), 'utf8'));
const sampleWith = (id, change) => ({ ...SAMPLE, queues: SAMPLE.queues.map((q) => ({ ...q, items: q.items.map((it) => (it.id === id ? { ...it, ...change } : it)) })) });
const row = (r) => JSON.stringify({ at: new Date().toISOString(), who: 'runner', ...r }) + '\n';
function feedRig({ snaps = [SAMPLE], busy = () => false, pollMs = 1e9, settleMs = 0, now = Date.now } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2feed-'));
  const logPath = path.join(dir, '.events.jsonl'), statePath = path.join(dir, 'feed.json');
  const sent = [], notes = [];
  let snap = snaps[0];
  const agent = { news: async (text, meta) => { sent.push({ text, ...meta }); }, note: (card, ev) => notes.push(ev) };
  const make = () => createFeed({ agent, read: async () => snap, busy: () => busy(), logPath, statePath, pollMs, tailMs: 1e9, settleMs, now: () => now() });
  return { dir, logPath, statePath, sent, notes, make, add: (r) => fs.appendFileSync(logPath, row(r)), setSnap: (s) => { snap = s; } };
}

test('feed: 가상 q ls 출력으로 주인 차례를 dotOf 로 본다. 첫 읽기는 깨우지 않는다', async () => {
  assert.equal(Object.keys(flatten(SAMPLE)).length, 6);
  const r = feedRig();
  r.add({ q: 'myrepo', id: '610', kind: 'ci', from: 'pending', to: 'failure', head: 'd72c870691' }); // 띄우기 전 줄
  const f = r.make(); await f.start();
  assert.deepEqual(r.sent, [], '띄우기 전 줄과 이미 주인 차례인 카드로 깨우지 않는다');
  assert.equal(r.notes[0].type, 'q2.feed'); assert.equal(r.notes[0].from, 1);
  // 630 이 chief 물음에서 풀려 주인 차례가 된다 → 깨운다
  r.setSnap(sampleWith('630', { chief_asked: false, check: null }));
  await f.tick({ force: true });
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0].text, /^- myrepo\/630 주인 차례 · 결과/);
  assert.deepEqual(r.sent[0].turns, ['myrepo/630']);
  await f.tick({ force: true });
  assert.equal(r.sent.length, 1, '같은 카드는 차례가 바뀌지 않으면 다시 깨우지 않는다');
  f.stop(); fs.rmSync(r.dir, { recursive: true });
});

test('feed: CI 실패 줄은 카드 ID 가 든 소식으로 깨우고, 새 결과·확인함·CI 초록은 깨우지 않는다', async () => {
  const r = feedRig();
  const f = r.make(); await f.start();
  r.add({ q: 'myrepo', id: '610', kind: 'block', head: '결과', ref: 'abc' });
  r.add({ q: 'myrepo', id: '610', kind: 'check', to: '확인함', head: 'd72c870' });
  r.add({ q: 'myrepo', id: '610', kind: 'ci', from: 'pending', to: 'success', head: 'd72c870' });
  await f.tick();
  assert.deepEqual(r.sent, []);
  r.add({ q: 'myrepo', id: '610', kind: 'ci', from: 'pending', to: 'failure', head: 'd72c870691', text: '실패: test' });
  await f.tick();
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0].text, /myrepo\/610 CI 실패 · head d72c870 · 실패: test/);
  assert.deepEqual(r.sent[0].seqs, [4]);
  f.stop(); fs.rmSync(r.dir, { recursive: true });
});

test('feed: 판정이 늦어져 주인 차례가 된 카드는 로그 줄 없이 주기 읽기로 깨운다', async () => {
  const judge = (since) => sampleWith('630', { chief_asked: false, check: null, judge: { stage: 'review', since, live: false } });
  const r = feedRig({ snaps: [judge(Date.now())], pollMs: 0 });
  const f = r.make(); await f.start();
  assert.deepEqual(r.sent, [], '판정 중이면 기다림이다');
  r.setSnap(judge(Date.now() - 3 * 3600e3));
  await f.tick();
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0].text, /myrepo\/630 주인 차례/);
  f.stop(); fs.rmSync(r.dir, { recursive: true });
});

test('feed: chief 가 턴 중이면 쌓았다가 한 번에 넣는다. 카드마다 마지막 사건만 남기고 건너뛴 수를 붙인다', async () => {
  let busy = true;
  const r = feedRig({ busy: () => busy });
  const f = r.make(); await f.start();
  r.add({ q: 'a', id: '010', kind: 'ci', to: 'failure', head: '1111111' });
  r.add({ q: 'a', id: '010', kind: 'conflict', head: '2222222' });
  r.add({ q: 'a', id: '020', kind: 'worker_stop', to: 'final', text: '결과 없이 끝남 2/2' });
  r.add({ q: 'a', id: '030', kind: 'worker_stop', to: 'retry' });
  r.add({ q: 'a', id: '040', kind: 'brand_new' });
  await f.tick();
  assert.deepEqual(r.sent, []);
  assert.equal(JSON.parse(fs.readFileSync(r.statePath, 'utf8')).seq, 0, '넘기지 않은 줄 앞까지만 넘긴 것으로 적는다');
  busy = false; await f.flush();
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].text, '- a/010 PR 충돌 · head 2222222 (앞 사건 1개 건너뜀)\n- a/020 일꾼 멈춤 · 결과 없이 끝남 2/2');
  assert.deepEqual(r.sent[0].seqs, [1, 2, 3]);
  assert.deepEqual([wakeOf({ kind: 'worker_stop', to: 'retry' }), wakeOf({ kind: 'brand_new' })], ['record', 'unknown']);
  assert.equal(coalesce([]), '');
  f.stop(); fs.rmSync(r.dir, { recursive: true });
});

test('feed: 죽었다 다시 뜨면 그 사이 사건을 한 번씩만 넘긴다. 반쯤 쓴 줄은 다 쓴 뒤에 읽는다', async () => {
  const r = feedRig();
  const f1 = r.make(); await f1.start();
  r.add({ q: 'a', id: '010', kind: 'ci', to: 'failure' });
  await f1.tick();
  f1.stop();
  // 꺼진 사이
  r.add({ q: 'a', id: '020', kind: 'conflict' });
  r.add({ q: 'a', id: '030', kind: 'block', head: '답' });
  const half = row({ q: 'a', id: '040', kind: 'ci', to: 'failure' });
  fs.appendFileSync(r.logPath, half.slice(0, 20));
  const f2 = r.make(); await f2.start();
  assert.deepEqual(r.sent.map((s) => s.seqs), [[1], [2]]);
  fs.appendFileSync(r.logPath, half.slice(20));
  await f2.tick();
  assert.deepEqual(r.sent.map((s) => s.seqs), [[1], [2], [4]]);
  f2.stop();
  const f3 = r.make(); await f3.start();
  assert.equal(r.sent.length, 3, '이미 넘긴 줄은 다시 넘기지 않는다');
  assert.deepEqual(r.notes.filter((n) => n.type === 'q2.feed').map((n) => n.from), [0, 1, 4]);
  f3.stop(); fs.rmSync(r.dir, { recursive: true });
});

test('feed: 쌓아 둔 채 죽으면 다시 뜬 뒤 그 사건을 넘긴다', async () => {
  let busy = true;
  const r = feedRig({ busy: () => busy });
  const f1 = r.make(); await f1.start();
  r.add({ q: 'a', id: '010', kind: 'ci', to: 'failure' });
  await f1.tick(); f1.stop();
  assert.deepEqual(r.sent, []);
  busy = false;
  const f2 = r.make(); await f2.start();
  assert.deepEqual(r.sent.map((s) => s.seqs), [[1]]);
  f2.stop(); fs.rmSync(r.dir, { recursive: true });
});

import { createModal, renderModal } from './modal.mjs';
const NOW = 1_000_000_000_000;
const card040 = { id: '040', title: '예산 경고', status: '나에게 · 결과',
  prs: [{ repo: 'api', num: 2307, base: 'stem', ci: 'pass', files: 2 }],
  ci: [{ name: 'lint', status: 'pass' }, { name: 'test', status: 'fail' }],
  review: { cautions: 1, recommend: '머지', head: '2a3e62f' }, tasks: [{ desc: 'CI 초록이면 머지', status: '대기' }] };
const card050 = { id: '050', title: '알림 끄기', worker: { startedAt: NOW - 18 * 60000, model: 'claude-opus-5-5', effort: 'xhigh', step: '결과 1번째' } };

test('modal render shows worker/CI/PR/review/tasks', () => {
  const a = renderModal(card040, { now: NOW });
  for (const s of ['api #2307 → stem CI✓ 2파일', '✓ lint', '✗ test', '주의 1 · 추천 머지 · head 2a3e62f', 'CI 초록이면 머지 · 대기']) assert.ok(a.includes(s), s);
  const b = renderModal(card050, { now: NOW });
  for (const s of ['진행 중 · 18분', 'claude-opus-5-5 xhigh', '결과 1번째', '아직 없음']) assert.ok(b.includes(s), s);
  assert.equal(renderModal(card050, { now: NOW }), b);
});

test('modal opens on i and closes on Esc', () => {
  const ev = []; const m = createModal({ onChange: (o) => ev.push(o) });
  assert.equal(m.handleKey('i', null), false);
  assert.equal(m.handleKey('i', card040), true); assert.ok(m.isOpen);
  assert.equal(m.handleKey('j', card040), true); assert.ok(m.isOpen);
  m.handleKey('escape'); assert.ok(!m.isOpen); assert.equal(m.render(), '');
  assert.deepEqual(ev, [true, false]);
});

// ---------- 에이전트 (t2) ----------
import { createAgent, readEvents } from './agent.mjs';
import { createTagger, extractCards } from './tagger.mjs';

// fake pi: logs its args, then echoes stdin -> stdout (each echoed line is a "pi event")
function fakePi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2a-'));
  const bin = path.join(dir, 'pi');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${dir}/args"\nexec cat\n`, { mode: 0o755 });
  return { dir, bin, events: path.join(dir, 'events.jsonl') };
}
const until = async (f, ms = 3000) => { const t = Date.now();
  while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 10)); } };
const piRecs = (file) => readEvents(file).filter(r => r.src === 'pi');

test('agent logs pi events with seq and restarts pi when it dies', async () => {
  const f = fakePi();
  const a = createAgent({ piBin: f.bin, sessionDir: path.join(f.dir, 'agent'), eventsPath: f.events, restartDelayMs: 20 });
  a.start();
  a.send({ type: 'agent_start' });
  await until(() => piRecs(f.events).length === 1);
  const args = fs.readFileSync(path.join(f.dir, 'args'), 'utf8');
  assert.match(args, /--mode rpc --continue --session-dir \S+agent --append-system-prompt \S+q2-soul\.md/);
  const pid1 = a.pid;
  process.kill(pid1, 'SIGKILL');
  await until(() => a.pid && a.pid !== pid1);
  assert.equal(a.restarts, 1);
  a.send({ type: 'agent_end' });
  await until(() => piRecs(f.events).length === 2);
  const all = readEvents(f.events);
  assert.deepEqual(all.map(r => r.seq), all.map((_, i) => i + 1));
  assert.ok(all.some(r => r.event.type === 'q2.agent_exit' && r.card === '_global'));
  assert.deepEqual(piRecs(f.events).map(r => [r.event.type, r.card]), [['agent_start', '_global'], ['agent_end', '_global']]);
  // streaming deltas are passed on but not written
  a.send({ type: 'message_update' }); a.send({ type: 'turn_end' });
  await until(() => piRecs(f.events).length === 3);
  assert.equal(piRecs(f.events)[2].event.type, 'turn_end');
  await a.stop();
  // daemon restart: seq continues from the log
  const b = createAgent({ piBin: f.bin, sessionDir: path.join(f.dir, 'agent'), eventsPath: f.events });
  assert.equal(b.seq, readEvents(f.events).at(-1).seq);
  fs.rmSync(f.dir, { recursive: true });
});

test('focus message tags following events; focus switch moves them', async () => {
  const f = fakePi();
  const a = createAgent({ piBin: f.bin, sessionDir: path.join(f.dir, 'agent'), eventsPath: f.events });
  a.start();
  a.focus('myrepo/040');
  a.send({ type: 'message_end', n: 1 });
  await until(() => piRecs(f.events).length === 1);
  a.focus('dotagents/350');
  a.send({ type: 'message_end', n: 2 });
  await until(() => piRecs(f.events).length === 2);
  assert.deepEqual(piRecs(f.events).map(r => r.card), ['myrepo/040', 'dotagents/350']);
  assert.deepEqual(readEvents(f.events, { card: 'dotagents/350' }).map(r => r.event.n), [2]);
  await a.stop();
  fs.rmSync(f.dir, { recursive: true });
});

test('tool call args carry the card ID and beat focus', () => {
  const t = createTagger();
  t.setFocus('myrepo/040');
  const start = { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash',
    args: { command: 'Q_FROM=chief q check myrepo/410 확인함' } };
  assert.deepEqual(t.tag(start), ['myrepo/410']);
  assert.deepEqual(t.tag({ type: 'tool_execution_end', toolCallId: 'c1', result: {} }), ['myrepo/410']);
  assert.deepEqual(t.tag({ type: 'message_end' }), ['myrepo/040']);
  assert.deepEqual(t.tag({ type: 'tool_execution_start', toolCallId: 'c2', args: { command: 'q brief --json' } }), ['myrepo/040']);
  assert.deepEqual(extractCards('homeserv/dotagents/350 https://github.com/o/r/pull/805 #2307'), ['dotagents/350']);
  assert.deepEqual(t.newsCards('myrepo/040 결과, myrepo/410 질문'), ['myrepo/040', 'myrepo/410']);
});

test('no focus -> _global; news cards drive the reply turn', async () => {
  const t = createTagger();
  assert.deepEqual(t.tag({ type: 'message_end' }), ['_global']);
  t.setFocus('dotagents/350'); t.setFocus('_global');
  assert.deepEqual(t.tag({ type: 'message_end' }), ['_global']);
  assert.deepEqual(t.newsCards('러너 다시 돎'), ['_global']);

  const f = fakePi();
  const a = createAgent({ piBin: f.bin, sessionDir: path.join(f.dir, 'agent'), eventsPath: f.events });
  a.start();
  a.news('myrepo/040 결과, myrepo/410 질문');
  const news = readEvents(f.events).filter(r => r.event.type === 'q2.news');
  assert.deepEqual(news.map(r => r.card), ['myrepo/040', 'myrepo/410']);
  a.focus('dotagents/350');
  a.send({ type: 'message_start', message: { role: 'user' } });
  a.send({ type: 'message_end', message: { role: 'assistant' } });
  a.send({ type: 'agent_settled' });
  a.send({ type: 'turn_end' });
  await until(() => piRecs(f.events).some(r => r.event.type === 'turn_end'));
  const cards = (type) => piRecs(f.events).filter(r => r.event.type === type).map(r => r.card);
  assert.deepEqual(cards('message_end'), ['myrepo/040', 'myrepo/410']);
  assert.deepEqual(cards('turn_end'), ['dotagents/350']);
  await a.stop();
  fs.rmSync(f.dir, { recursive: true });
});

test('stem topic conversation tags as _stem/<topic>', () => {
  const t = createTagger();
  t.setFocus('_stem/push-preview');
  assert.deepEqual(t.tag({ type: 'message_end' }), ['_stem/push-preview']);
  assert.deepEqual(t.tag({ type: 'tool_execution_start', toolCallId: 'x', args: { command: 'gh pr view --head stem/push-preview' } }),
    ['_stem/push-preview']);
  t.setFocus('myrepo/040');
  assert.deepEqual(t.tag({ type: 'message_end' }), ['myrepo/040']);
  assert.deepEqual(extractCards('_stem/push-preview 내보내'), ['_stem/push-preview']);
});

// ---------- 맡긴 일 (t4) ----------
import { createHolds, parseHoldArgv, sendHold } from './hold.mjs';

// 가짜 q: ls --json 은 snap.json 을 내고, 그 밖의 명령은 args 를 calls.log 에 적고 exit 파일의 코드로 끝난다.
function fakeQ() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2hold-'));
  const bin = path.join(dir, 'q');
  fs.writeFileSync(bin, `#!/bin/sh
if [ "$1" = ls ]; then cat "${dir}/snap.json"; exit 0; fi
echo "$Q_FROM $*" >> "${dir}/calls.log"
echo "did $*"
exit $(cat "${dir}/exit" 2>/dev/null || echo 0)
`, { mode: 0o755 });
  const setSnap = (items) => fs.writeFileSync(path.join(dir, 'snap.json'), JSON.stringify({ machine: 'm1', queues: [{ name: 'dotagents', items }] }));
  const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  return { dir, bin, setSnap, calls, file: path.join(dir, 'holds.json') };
}
const prCard = (head, state = 'success') => ({ id: '350', state: 'inbox', pr: 'https://github.com/o/r/pull/9', result_hash: 'r1',
  ci: { pr: 'https://github.com/o/r/pull/9', head, state } });
function rig(f) {
  const events = [], news = [], notes = [];
  const holds = createHolds({ file: f.file, qBin: f.bin, machine: 'm1', emit: (e, x) => events.push({ e, ...x }),
    agent: { news: async (t) => news.push(t), note: (c, ev) => notes.push([c, ev.type]) } });
  return { holds, events, news, notes };
}

test('hold: CI 초록 + head 같음 → q pr --run 실행 (q2d 라우팅 통해 등록)', async () => {
  const f = fakeQ();
  f.setSnap([prCard('2a3e62fdeadbeef', 'pending')]);
  const { holds, events, notes } = rig(f);
  const sock = path.join(f.dir, 's.sock');
  // q2d 의 hold 라우팅과 같은 모양: cmd 'hold' → holds.command(args)
  const d = createDaemon({ sock, onCommand: (m) => (m.cmd === 'hold' ? holds.command(m.args) : null) });
  await d.start();
  const h = await sendHold(parseHoldArgv(['add', 'm1/dotagents/350', 'merge', '--said', '350 CI 초록이면 머지해']), { sock });
  assert.equal(h.head, '2a3e62f'); assert.equal(h.cond, 'ci_green'); assert.equal(h.status, 'waiting');
  await assert.rejects(sendHold(parseHoldArgv(['add', 'm2/dotagents/350', 'merge', '--said', 'x']), { sock }), /m2 기기 카드다/);
  await holds.tick(); // CI 도는 중 → 기다림
  assert.deepEqual(f.calls(), []);
  f.setSnap([prCard('2a3e62fdeadbeef', 'success')]);
  await holds.tick();
  assert.deepEqual(f.calls(), ['owner pr dotagents/350 --run']);
  assert.equal(holds.holds[0].status, 'done');
  assert.ok(events.some((x) => x.e === 'hold_done' && x.card === 'dotagents/350'));
  assert.deepEqual(notes.map((n) => n[1]), ['q2.hold_added', 'q2.hold_done']);
  await holds.tick(); assert.equal(f.calls().length, 1); // 다시 실행하지 않는다
  const ls = await sendHold({ op: 'ls', all: true }, { sock });
  assert.equal(ls[0].status, 'done');
  await d.stop();
  assert.equal(createHolds({ file: f.file, qBin: f.bin, machine: 'm1' }).holds[0].status, 'done'); // 기록이 남는다
});

test('hold: head 바뀜 → 실행하지 않고 멈춤 + hold_paused + 에이전트 깨움', async () => {
  const f = fakeQ();
  f.setSnap([prCard('2a3e62fdeadbeef', 'pending')]);
  const { holds, events, news } = rig(f);
  await holds.add({ card: 'dotagents/350', action: 'merge', said: '머지해' });
  f.setSnap([prCard('9bc1234cafe', 'success')]); // 새 커밋, CI 초록
  await holds.tick();
  assert.deepEqual(f.calls(), []);
  assert.equal(holds.holds[0].status, 'paused');
  const ev = events.find((x) => x.e === 'hold_paused');
  assert.ok(ev); assert.equal(ev.card, 'dotagents/350'); assert.match(ev.text, /head 바뀜 2a3e62f → 9bc1234/);
  assert.equal(news.length, 1); assert.match(news[0], /dotagents\/350/); assert.match(news[0], /주인에게 다시 물어라/);
  await holds.tick(); assert.deepEqual(f.calls(), []); // 멈춘 건은 다시 보지 않는다
});

test('hold: PR 없는 카드 q ok 맡김 — 결과 해시 바뀜 → 멈춤, 같으면 실행', async () => {
  const f = fakeQ();
  const card = (hash) => ({ id: '410', state: 'inbox', pr: null, result_hash: hash, ci: null });
  f.setSnap([card('aaa111')]);
  const { holds, events } = rig(f);
  const h = await holds.add({ card: 'dotagents/410', action: 'ok', said: '410 확인해' });
  assert.equal(h.cond, 'now'); assert.equal(h.hash, 'aaa111');
  f.setSnap([card('bbb222')]);
  await holds.tick();
  assert.deepEqual(f.calls(), []);
  assert.equal(holds.holds[0].status, 'paused');
  assert.match(events.find((x) => x.e === 'hold_paused').text, /결과 바뀜 aaa111 → bbb222/);
  // 같은 해시면 q ok 를 부른다. 거절(exit 1)이면 실행하지 않은 것으로 hold_refused.
  const h2 = await holds.add({ card: 'dotagents/410', action: 'ok', said: '다시: 확인해' });
  fs.writeFileSync(path.join(f.dir, 'exit'), '1');
  await holds.tick();
  assert.equal(holds.holds.find((x) => x.id === h2.id).status, 'refused');
  assert.ok(events.some((x) => x.e === 'hold_refused'));
  const h3 = await holds.add({ card: 'dotagents/410', action: 'answer', text: '응 그렇게', said: '답해' });
  fs.writeFileSync(path.join(f.dir, 'exit'), '0');
  await holds.tick();
  assert.equal(holds.holds.find((x) => x.id === h3.id).status, 'done');
  assert.deepEqual(f.calls(), ['owner ok dotagents/410', 'owner answer dotagents/410 응 그렇게']);
});


// ---------- 사이드바 ----------
import { cols } from '../q/tui.mjs';
import { createSidebar, runAction, execQ, rowLine, titleOf, turnText, whenOf } from './sidebar.mjs';
const T0 = 1_800_000_000_000;
const sbMachines = () => [
  { name: 'homeserv', link: { state: 'live', at: T0 - 1000 }, unread: ['myrepo/410'], snap: { queues: [
    { name: 'myrepo', stems: [{ branch: 'stem/가계부-알림-고치기', kind: '줄기', topic: '가계부 알림 고치기', count: 3, ids: ['030', '040', '050'] }], items: [
      { id: '050', state: 'inbox', short: '알림 끄기 버튼', ci: { state: 'pending', since: T0 - 3 * 60e3 } },
      { id: '040', state: 'inbox', short: '예산 초과경고·한도 저장' },
      { id: '030', state: 'done', short: '영수증 사진 자동' },
      { id: '010', state: 'done', short: '숨는 끝 카드' }] },
    { name: 'myrepo', stems: [], items: [
      { id: '410', state: 'todo', running: true, short: '지출 분류·AI 추천기' },
      { id: '420', state: 'todo', title: '알림 글에 금액과 날짜를 붙인다 아주 긴 제목이 잘린다' }] },
    { name: 'empty', stems: [], items: [{ id: '001', state: 'done', title: 'x' }] }] } },
  { name: 'studio-mac-2', link: { state: 'sleep', since: T0 - 2 * 3600e3 }, holds: [{ card: 'studio-mac-2/dotagents/350', status: 'waiting' }], snap: { queues: [
    { name: 'dotagents', items: [{ id: '350', state: 'inbox', short: 'test_ci 5개 실패' }] }] } },
];
const to040 = (sb) => { for (let i = 0; i < 9 && sb.selected.card !== 'myrepo/040'; i++) sb.key('j'); };

test('사이드바: 상태로 묶은 목록 — 맨 위 상태 한 줄, # 묶음, 「제목 @큐/번호 꼬리」 줄, 나무 기호 없음 (snapshot)', () => {
  const sb = createSidebar({ machines: sbMachines(), now: () => T0, decide: true });
  assert.deepEqual(sb.render({ width: 60 }), [
    '▌내 차례 2. 일꾼 1명이 일하는 중.                           ',
    '                                                            ',
    ' # 내 차례                                                  ',
    ' test_ci 5개 실패 @dotagents/350 studio-mac-2 · 맡김        ',
    ' 예산 초과경고·한도 저장 @myrepo/040                        ',
    '                                                            ',
    ' # 작업 중                                                  ',
    ' 지출 분류·AI 추천기 @myrepo/410                            ',
    '                                                            ',
    ' # 기다림                                                   ',
    ' 알림 끄기 버튼 @myrepo/050 ci 기다림                       ',
    ' 알림 글에 금액과 날짜를 붙인다 아주 긴 제목이 … @myrepo/420',
    '                                                            ',
    ' # 줄기                                                     ',
    ' 줄기 가계부 알림 고치기 · 카드 2장 @myrepo                 ',
    '>                                                           ',
  ]);
  const ls = sb.render({ width: 60 });
  for (const l of ls) assert.doesNotMatch(l, /[▾▸│]/, l);
  // j 는 상태 줄 → 카드만 밟는다(묶음 머리줄·빈 줄은 건너뛴다). Enter 는 그 카드 대화. 한글 ㅓ 도 j 다.
  const opened = [];
  const sb2 = createSidebar({ machines: sbMachines(), onOpen: (x) => opened.push(x), decide: true });
  assert.equal(sb2.selected.kind, 'decide');
  sb2.key('j'); assert.equal(sb2.selected.card, 'dotagents/350');
  sb2.key('ㅓ'); sb2.key({ name: 'enter' });
  assert.deepEqual(opened, [{ machine: 'homeserv', card: 'myrepo/040' }]);   // 끝난 030 은 숨는다
  sb2.key('k'); sb2.key('k'); assert.equal(sb2.selected.kind, 'decide');
  // 새 큐 읽기 뒤에도 같은 카드에 머문다.
  to040(sb2); sb2.update(sbMachines().reverse()); assert.equal(sb2.selected.card, 'myrepo/040');
});

test('sidebar m → y calls q pr <card> --run with Q_FROM=owner', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2sb-'));
  const log = path.join(dir, 'calls'), qBin = path.join(dir, 'q');
  fs.writeFileSync(qBin, `#!/bin/sh\necho "$Q_FROM $*" >> "${log}"\necho "$2 머지함: https://x/pull/1"\n`, { mode: 0o755 });
  const sent = [];
  const sb = createSidebar({ machines: sbMachines(), run: (machine, req) => { sent.push({ machine, req });
    return runAction(req, { exec: (args, o) => execQ(args, { ...o, qBin }) }); } });
  to040(sb);
  assert.equal(sb.key('m'), null); assert.equal(sb.mode, 'confirm');
  assert.match(sb.render({ width: 34 }).at(-1), /040 반영할까요\?  한다 · ❯안 한다/);
  const r = await sb.key('y');
  assert.deepEqual(sent, [{ machine: 'homeserv', req: { action: 'merge', card: 'myrepo/040', queue: 'myrepo', title: '예산 초과경고·한도 저장' } }]);
  assert.equal(fs.readFileSync(log, 'utf8'), 'owner pr myrepo/040 --run\n');
  assert.ok(r.ok); assert.equal(sb.mode, 'list');
  assert.match(sb.status, /q pr myrepo\/040 --run → myrepo\/040 머지함/);
  // n 은 아무것도 부르지 않는다. 할 일 카드(410)의 m 도 부르지 않는다.
  sb.key('m'); assert.equal(sb.key('n'), null); sb.key('j'); assert.equal(sb.selected.card, 'myrepo/410'); sb.key('m'); sb.key('y');
  assert.equal(sent.length, 1);
  fs.rmSync(dir, { recursive: true });
});

test('sidebar actions are written to events.jsonl under the card ID', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2sb-'));
  const eventsPath = path.join(dir, 'events.jsonl');
  const agent = createAgent({ eventsPath, sessionDir: path.join(dir, 'agent') }); // pi 는 띄우지 않는다
  const calls = [];
  const exec = async (args, { input } = {}) => { calls.push({ args, input });
    return args[0] === 'add' ? { code: 0, stdout: 'myrepo/130 를 할 일에 넣었다: /x\n', stderr: '' }
      : args[0] === 'ok' ? { code: 1, stdout: '', stderr: '판정 게이트: 주의 1\n' } : { code: 0, stdout: 'myrepo/040 에 말을 보냈다.\n', stderr: '' }; };
  const sb = createSidebar({ machines: sbMachines(), run: (m, req) => runAction(req, { exec, note: agent.note }) });
  to040(sb);
  sb.key('o'); await sb.key('y');                      // 거절도 남는다
  sb.key('F'); for (const ch of 'B로 해') sb.key(ch); sb.key('backspace'); sb.key('해'); await sb.key('enter');
  sb.key('a'); sb.key({ name: 'paste', text: '새 일\n자세히' }); await sb.key('enter'); // 카드에서 a 는 그 큐에 새 작업
  assert.deepEqual(calls.map((c) => c.args), [['ok', 'myrepo/040'], ['answer', 'myrepo/040', 'B로 해'],
    ['add', '--queue', 'myrepo', '--title', '새 일']]);
  assert.match(calls[2].input, /^# 새 일\n\n새 일\n자세히\n$/);
  const recs = readEvents(eventsPath);
  assert.deepEqual(recs.map((r) => [r.seq, r.card, r.src, r.event.type, r.event.action]), [
    [1, 'myrepo/040', 'q2', 'q2.sidebar', 'ok'], [2, 'myrepo/040', 'q2', 'q2.sidebar', 'answer'],
    [3, 'myrepo/130', 'q2', 'q2.sidebar', 'add']]);
  assert.match(recs[0].event.text, /사이드바 확인: q ok myrepo\/040 → 실패: 판정 게이트/);
  assert.equal(readEvents(eventsPath, { card: 'myrepo/040' }).length, 2);
  fs.rmSync(dir, { recursive: true });
});

// ---------- 카드 대화 (t6) ----------
import { replay, chatReducer, initialChat, groupBubbles } from './bubbles.mjs';
import { createChatStore, renderChat, viewLabel, IMG_MARK, parseImgMark } from './chat.mjs';

// Recorded from real `pi --mode json --tools bash` (2026-12-11), usage/system noise trimmed.
const PI_REC = `{"type":"agent_start"}
{"type":"turn_start"}
{"type":"message_start","message":{"role":"user","content":[{"type":"text","text":"Run the bash command 'echo hi' once, then reply with exactly: done"}]}}
{"type":"message_end","message":{"role":"user","content":[{"type":"text","text":"Run the bash command 'echo hi' once, then reply with exactly: done"}]}}
{"type":"message_start","message":{"role":"assistant","content":[],"stopReason":"pending"}}
{"type":"message_end","message":{"role":"assistant","content":[{"type":"toolCall","id":"toolu_01HpzSzTCRUgKwDRsy6zVsiK","name":"bash","arguments":{"command":"echo hi","timeout":null}}],"stopReason":"toolUse"}}
{"type":"tool_execution_start","toolCallId":"toolu_01HpzSzTCRUgKwDRsy6zVsiK","toolName":"bash","args":{"command":"echo hi","timeout":null}}
{"type":"tool_execution_end","toolCallId":"toolu_01HpzSzTCRUgKwDRsy6zVsiK","toolName":"bash","result":{"content":[{"type":"text","text":"hi\\n"}]},"isError":false,"durationMs":5}
{"type":"message_start","message":{"role":"toolResult","content":[{"type":"text","text":"hi\\n"}],"toolCallId":"toolu_01HpzSzTCRUgKwDRsy6zVsiK","toolName":"bash","isError":false}}
{"type":"message_end","message":{"role":"toolResult","content":[{"type":"text","text":"hi\\n"}],"toolCallId":"toolu_01HpzSzTCRUgKwDRsy6zVsiK","toolName":"bash","isError":false}}
{"type":"turn_end","message":{"role":"assistant","content":[{"type":"toolCall","id":"toolu_01HpzSzTCRUgKwDRsy6zVsiK","name":"bash","arguments":{"command":"echo hi","timeout":null}}],"stopReason":"toolUse"}}
{"type":"turn_start"}
{"type":"message_start","message":{"role":"assistant","content":[],"stopReason":"pending"}}
{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"stopReason":"stop"}}
{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"stopReason":"stop"}}
{"type":"agent_end","willRetry":false}
{"type":"agent_settled","aborted":false}`.split('\n').map(l => JSON.parse(l));

let SEQ = 0;
const rec = (card, event, src = 'pi') => ({ seq: ++SEQ, ts: 't', card, src, event });
const user = (text) => ({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text }] } });
const said = (text) => ({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } });
const texts = (s) => s.bubbles.filter(b => b.kind === 'user' || b.kind === 'agent').map(b => b.text);

test('t6: recorded pi events -> bubbles', () => {
  const s = replay(PI_REC.map(e => rec('dotagents/1', e)), 'dotagents/1');
  assert.deepEqual(s.bubbles.map(b => b.kind), ['user', 'tool', 'agent']);
  const [u, t, a] = s.bubbles;
  assert.match(u.text, /echo hi/);
  assert.deepEqual([t.name, t.args.command, t.status, t.output], ['bash', 'echo hi', 'completed', 'hi\n']);
  assert.equal(a.text, 'done');
  // thought (folded), ask, compaction, context injection, news, live streaming
  let x = initialChat('c');
  for (const e of [
    { type: 'message_start', message: { role: 'assistant', content: [] } },
    { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: '생각' } },
  ]) x = chatReducer(x, { seq: null, card: 'c', src: 'pi', event: e });
  assert.equal(x.live.text, '생각');
  x = chatReducer(x, rec('c', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop',
    content: [{ type: 'thinking', thinking: 'hmm\nok' }, { type: 'text', text: '답' }] } }));
  assert.equal(x.live, null);
  x = chatReducer(x, rec('c', { type: 'extension_ui_request', id: 'u1', method: 'select', title: '허용?', options: ['Allow', 'Block'] }));
  x = chatReducer(x, rec('c', { type: 'extension_ui_request', id: 'u2', method: 'notify', message: 'noise' }));
  x = chatReducer(x, rec('c', { type: 'compaction_start', reason: 'threshold' }));
  x = chatReducer(x, rec('c', { type: 'compaction_end', reason: 'threshold', result: { summary: 'S', tokensBefore: 150000, estimatedTokensAfter: 32000 } }));
  x = chatReducer(x, rec('c', user('[맥락] 지금부터 카드 c 대화입니다.')));
  x = chatReducer(x, rec('c', { type: 'q2.news', text: 'c 머지됨' }, 'q2'));
  x = chatReducer(x, rec('c', user('[관제 소식] c 머지됨')));
  assert.deepEqual(x.bubbles.map(b => b.kind), ['thought', 'agent', 'ask', 'compaction', 'context', 'news']);
  assert.deepEqual([x.bubbles[3].status, x.bubbles[3].tokensAfter], ['done', 32000]);
  const plain = renderChat(x, { width: 40, color: false });
  // 대화만: 에이전트 말·묻기·소식은 보이고, 생각·압축·맥락 주입은 안 보인다.
  assert.ok(plain.some(l => l.startsWith('• ')) && plain.includes('• 답') && plain.some(l => l.includes('허용?')));
  assert.ok(!plain.some(l => l.includes('생각') || l.includes('압축') || l.includes('맥락')));
  // consecutive tools fold
  let f = initialChat('c');
  for (const id of ['a', 'b']) {
    f = chatReducer(f, rec('c', { type: 'tool_execution_start', toolCallId: id, toolName: 'bash', args: { command: id } }));
    f = chatReducer(f, rec('c', { type: 'tool_execution_end', toolCallId: id, toolName: 'bash', result: { content: [] }, isError: false }));
  }
  assert.equal(groupBubbles(f.bubbles)[0].kind, 'fold');
  assert.equal(renderChat(f, { color: false }).length, 0, 'tools are not conversation');
  assert.ok(renderChat(f, { color: false, tools: true })[0].includes('도구 2개: bash×2'));
});

function logFile(records) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2chat-'));
  const file = path.join(dir, 'events.jsonl');
  fs.writeFileSync(file, records.map(r => JSON.stringify(r) + '\n').join(''));
  return file;
}
const storeOn = (file, inject) => createChatStore({ load: (card, after) => readEvents(file, { card, after }), inject });

test('t6: card A -> B -> A does not mix conversations; 열기만 해서는 에이전트에 아무것도 보내지 않는다', () => {
  SEQ = 0;
  const file = logFile([rec('q/1', user('A 질문')), rec('q/2', user('B 질문')), rec('q/1', said('A 답'))]);
  const injected = [];
  const st = storeOn(file, (card, text) => injected.push([card, text]));
  assert.deepEqual(texts(st.open('q/1')), ['A 질문', 'A 답']);
  assert.ok(st.ingest(rec('q/1', said('A 추가'))));
  assert.deepEqual(texts(st.open('q/2')), ['B 질문']);
  assert.equal(st.ingest(rec('q/1', said('A 뒤에 옴'))), false); // not the current view
  st.ingest(rec('q/2', said('B 답')));
  assert.deepEqual(texts(st.open('q/1')), ['A 질문', 'A 답', 'A 추가', 'A 뒤에 옴']);
  assert.deepEqual(texts(st.state('q/2')), ['B 질문', 'B 답']);
  assert.deepEqual(injected, [], '열기는 보기만 한다. 에이전트는 주인이 말할 때만 돈다');
  assert.ok(!st.render({ color: false }).some(l => l.includes('B ')));
});

test('t6: _global events show only in 전체', () => {
  SEQ = 0;
  const file = logFile([rec('_global', { type: 'q2.agent_start', pid: 9, restarts: 0 }, 'q2'),
    rec('_global', user('전체 질문')), rec('q/1', user('카드 질문'))]);
  const injected = [];
  const st = storeOn(file, (c) => injected.push(c));
  assert.equal(viewLabel('_global'), '전체');
  const g = st.open('_global');
  assert.deepEqual(texts(g), ['전체 질문']);
  assert.ok(!g.bubbles.some(b => b.kind === 'system'), 'agent start is not a chat line');
  st.ingest(rec('_global', { type: 'q2.news', text: '전체 소식' }, 'q2'));
  assert.deepEqual(texts(st.open('q/1')), ['카드 질문']);
  assert.ok(!st.state('q/1').bubbles.some(b => b.kind === 'system' || b.kind === 'news'));
  assert.equal(st.state('_global').bubbles.at(-1).kind, 'news');
  assert.deepEqual(injected, []);
});

test('t6: _stem/ events show only in the stem conversation', () => {
  SEQ = 0;
  const file = logFile([rec('_stem/q2', user('줄기 질문')), rec('q2/5', user('카드 질문')), rec('_global', user('전체'))]);
  const injected = [];
  const st = storeOn(file, (c, t) => injected.push(t));
  assert.equal(viewLabel('_stem/q2'), '작업 묶음 q2');
  assert.deepEqual(texts(st.open('_stem/q2')), ['줄기 질문']);
  st.ingest(rec('_stem/q2', said('줄기 답')));
  assert.deepEqual(texts(st.open('q2/5')), ['카드 질문']);
  assert.deepEqual(texts(st.open('_global')), ['전체']);
  assert.deepEqual(texts(st.state('_stem/q2')), ['줄기 질문', '줄기 답']);
  assert.deepEqual(injected, []);
});

test('t6: reconnect resumes after the last seq without duplicates', () => {
  SEQ = 0;
  const first = [rec('q/1', user('하나')), rec('q/1', said('둘')), rec('q/2', user('딴 카드'))];
  const file = logFile(first);
  const st = storeOn(file);
  st.open('q/1'); st.open('q/2'); st.open('q/1');
  assert.equal(st.lastSeq, 3);
  // disconnected: daemon keeps logging
  const later = [rec('q/1', user('셋')), rec('q/2', said('딴 답')), rec('q/1', said('넷'))];
  fs.appendFileSync(file, later.map(r => JSON.stringify(r) + '\n').join(''));
  const m = st.attachMsg();
  assert.deepEqual([m.type, m.after, m.card], ['attach', 3, 'q/1']);
  const missed = readEvents(file, { after: m.after });
  assert.deepEqual(missed.map(r => r.seq), [4, 5, 6]);
  // an overlapping replay (seq 2..6) must not duplicate
  for (const r of readEvents(file, { after: 1 })) st.ingest(r);
  assert.deepEqual(texts(st.state('q/1')), ['하나', '둘', '셋', '넷']);
  assert.deepEqual(texts(st.state('q/2')), ['딴 카드', '딴 답']);
  assert.equal(st.attachMsg().after, 6);
});

// ---------- q2d 연결 (에이전트·감시·맡긴 일·사이드바·다시 붙기) ----------
import { createQ2d } from './q2d.mjs';

test('q2d wires agent, feed, holds, sidebar; attach after replays', async () => {
  const f = fakePi();
  const sock = path.join(f.dir, 's.sock');
  const qsnap = JSON.stringify({ machine: 'm1', queues: [{ name: 'dotagents', items: [{ id: '350', state: 'inbox' }] }] });
  const execs = [];
  const q = createQ2d({ sock, eventsPath: f.events, read: async () => qsnap,
    agentOpts: { piBin: f.bin, sessionDir: path.join(f.dir, 'agent') }, feedOpts: { logPath: path.join(f.dir, '.events.jsonl') },
    holdsOpts: { file: path.join(f.dir, 'holds.json'), machine: 'm1', read: async () => qsnap },
    exec: async (args) => { execs.push(args); return { code: 0, stdout: 'did\n', stderr: '' }; } });
  await q.start();
  await until(() => q.agent.pid);
  const a = client(sock); await a.ready;
  a.send({ type: 'attach' }); await a.next(m => m.type === 'attached');
  // 큐 감시: 첫 읽기가 앱에 snapshot 으로 간다
  assert.equal((await a.next(m => m.event === 'snapshot')).snap.queues[0].name, 'dotagents');
  // focus → 그 뒤 pi 사건은 그 카드
  a.send({ type: 'cmd', id: 1, cmd: 'focus', card: 'dotagents/350' });
  assert.deepEqual((await a.next(m => m.id === 1)).result, { focus: 'dotagents/350' });
  q.agent.send({ type: 'message_end', n: 1 });
  assert.equal((await a.next(m => m.event === 'record' && m.record.event.n === 1)).record.card, 'dotagents/350');
  // inject → 그 카드로 prompt (가짜 pi 가 메아리)
  a.send({ type: 'cmd', id: 2, cmd: 'inject', card: 'dotagents/360', args: { text: '[맥락] 360' } });
  assert.equal((await a.next(m => m.id === 2)).result.type, 'prompt');
  const echo = await a.next(m => m.event === 'record' && m.record.event.type === 'prompt' && m.record.event.message === '[맥락] 360');
  assert.equal(echo.record.card, 'dotagents/360');
  // hold → holds.command, sidebar → q 실행 + 카드 대화에 한 줄
  a.send({ type: 'cmd', id: 3, cmd: 'hold', args: { op: 'ls' } });
  assert.deepEqual((await a.next(m => m.id === 3)).result, []);
  a.send({ type: 'cmd', id: 4, cmd: 'sidebar', args: { action: 'ok', card: 'dotagents/350' } });
  assert.equal((await a.next(m => m.id === 4)).result.ok, true);
  assert.deepEqual(execs, [['ok', 'dotagents/350']]);
  assert.equal((await a.next(m => m.event === 'record' && m.record.event.type === 'q2.sidebar')).record.card, 'dotagents/350');
  a.send({ type: 'cmd', id: 5, cmd: 'nope' });
  assert.match((await a.next(m => m.id === 5 && m.type === 'error')).error, /모르는 명령/);
  // 다시 붙기: 큐 모습을 먼저 받고(목록이 바로 뜬다), after 뒤 기록만 다시 받는다
  const all = readEvents(f.events);
  const b = client(sock); await b.ready;
  b.send({ type: 'attach', after: all.at(-3).seq });
  await b.next(m => m.type === 'attached');
  assert.equal((await b.next(m => m.event === 'snapshot' || m.event === 'record')).event, 'snapshot');
  const got = [await b.next(m => m.event === 'record'), await b.next(m => m.event === 'record')];
  assert.deepEqual(got.map(m => m.record.seq), all.slice(-2).map(r => r.seq));
  assert.equal(await Promise.race([b.next(m => m.event === 'record'), new Promise(r => setTimeout(() => r(false), 100))]), false);
  a.s.end(); b.s.end();
  const pid = q.agent.pid;
  await q.stop();
  assert.equal(q.agent.pid, null);
  assert.throws(() => process.kill(pid, 0));
  assert.ok(!fs.existsSync(sock));
  fs.rmSync(f.dir, { recursive: true });
});

// ---------- 다시 붙기 리플레이 · 맡긴 일 모달 · 아침 요약 (r2) ----------
import { createApp } from './q2.mjs';
import { LOCAL, sockTransport } from './machines.mjs';
import { MORNING_PROMPT } from './q2d.mjs';

const q2dRig = (f, extra = {}) => {
  const qsnap = JSON.stringify({ machine: 'm1', queues: [{ name: 'dotagents', items: [prCard('abc1234', 'pending')] }] });
  const sock = path.join(f.dir, 's.sock');
  const q = createQ2d({ sock, eventsPath: f.events, read: async () => qsnap,
    agentOpts: { piBin: f.bin, sessionDir: path.join(f.dir, 'agent') }, feedOpts: { logPath: path.join(f.dir, '.events.jsonl') },
    holdsOpts: { file: path.join(f.dir, 'holds.json'), machine: 'm1', read: async () => qsnap, pollMs: 3_600_000 },
    exec: async () => ({ code: 0, stdout: '', stderr: '' }), ...extra });
  return { q, sock };
};
// 앱 → q2d 로 가는 줄을 엿보는 로컬 전송.
const spyTransport = (sock, writes) => (onLine, onClose) => {
  const t = sockTransport(sock)(onLine, onClose);
  return { write: (x) => { writes.push(JSON.parse(x)); t.write(x); }, close: t.close };
};

test('sc1: 앱은 after:lastSeq 로 붙고 q2d 가 그 뒤 기록을 다시 보낸다', async () => {
  const f = fakePi();
  const { q, sock } = q2dRig(f, { morning: false });
  await q.start();
  await until(() => q.agent.pid);
  q.agent.focus('dotagents/350');
  q.agent.send({ type: 'message_end', n: 1 }); q.agent.send({ type: 'message_end', n: 2 });
  await until(() => piRecs(f.events).length === 2);
  const writes = [];
  const app = createApp({ machineNames: [], retryMs: 20, transports: { [LOCAL]: spyTransport(sock, writes) } });
  app.start();
  // 처음 붙기: after 0 → 닫혀 있던 동안의 기록까지 전부 받는다
  const last1 = readEvents(f.events).at(-1).seq;
  await until(() => app.chat.lastSeq === last1);
  assert.deepEqual(writes[0], { type: 'attach', after: 0 });
  assert.ok(app.data.get(LOCAL).unread.has('dotagents/350'));
  // 앱을 닫은 사이 생긴 기록 → 다시 열면 after = 본 데까지
  app.stop();
  q.agent.send({ type: 'message_end', n: 3 });
  await until(() => piRecs(f.events).length === 3);
  app.start();
  const last2 = readEvents(f.events).at(-1).seq;
  await until(() => app.chat.lastSeq === last2);
  assert.deepEqual(writes.filter(w => w.type === 'attach').map(w => w.after), [0, last1]);
  app.stop(); await q.stop();
  fs.rmSync(f.dir, { recursive: true });
});

test('sc9: q2d snapshot 에 맡긴 일(tasks)이 실리고 모달이 맡긴 일을 보여 준다', async () => {
  const f = fakePi();
  const { q, sock } = q2dRig(f, { morning: false });
  await q.start();
  const a = client(sock); await a.ready;
  a.send({ type: 'attach' }); await a.next(m => m.type === 'attached');
  assert.deepEqual((await a.next(m => m.event === 'snapshot')).snap.tasks, []);
  const app = createApp({ machineNames: [], transports: { [LOCAL]: sockTransport(sock) } });
  app.start();
  await until(() => app.data.get(LOCAL).snap.queues.length === 1);
  a.send({ type: 'cmd', id: 1, cmd: 'hold', args: { op: 'add', card: 'm1/dotagents/350', action: 'merge', said: 'CI 초록이면 머지해' } });
  assert.equal((await a.next(m => m.id === 1)).result.id, 'h1');
  const snap = (await a.next(m => m.event === 'snapshot' && m.snap.tasks.length)).snap;
  assert.deepEqual(snap.tasks.map(t => [t.id, t.qcard, t.status]), [['h1', 'dotagents/350', 'waiting']]);
  assert.equal(snap.queues[0].items[0].tasks[0].id, 'h1');
  // 앱: 사이드바 맡긴 일 표시 + 카드 위 i → 모달 「맡긴 일」
  await until(() => app.data.get(LOCAL).holds.length === 1);
  assert.ok(app.sidebar.select(LOCAL, 'dotagents/350'));
  assert.equal(app.sidebar.selected.hold.id, 'h1');
  assert.equal(app.modalKey('i'), true);
  const out = app.modal.render({ now: Date.now() });
  const line = out.split('\n').find(l => l.includes('맡긴 일'));
  assert.match(line, /h1 merge · CI 초록이면 · head abc1234 · waiting/);
  assert.doesNotMatch(out, /맡긴 일\s+없음/);
  // 취소하면 다시 보내진 snapshot 에서 빠진다
  a.send({ type: 'cmd', id: 2, cmd: 'hold', args: { op: 'cancel', id: 'h1' } });
  await a.next(m => m.id === 2);
  await until(() => app.data.get(LOCAL).holds.length === 0);
  app.stop(); a.s.end(); await q.stop();
  fs.rmSync(f.dir, { recursive: true });
});

test('sc10: 첫 큐 모습 뒤 아침 요약을 _global 에 한 번 묻는다', async () => {
  const f = fakePi();
  const { q } = q2dRig(f);
  await q.start();
  const morning = () => readEvents(f.events).filter(r => r.src === 'pi' && r.event.type === 'prompt' && r.event.message === MORNING_PROMPT);
  await until(() => morning().length === 1);
  assert.deepEqual(morning().map(r => r.card), ['_global']);
  await q.feed.tick({ force: true }); await q.feed.tick({ force: true });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(morning().length, 1);
  await q.stop();
  // morning:false 면 묻지 않는다
  const g = fakePi();
  const { q: q2 } = q2dRig(g, { morning: false });
  await q2.start(); await until(() => q2.agent.pid);
  await q2.feed.tick({ force: true });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(readEvents(g.events).filter(r => r.event?.message === MORNING_PROMPT).length, 0);
  await q2.stop();
  fs.rmSync(f.dir, { recursive: true }); fs.rmSync(g.dir, { recursive: true });
});

test('chat: ``` 펜스 안 그림은 접지 않고 그대로, 펜스 기호는 안 보인다', async () => {
  const { renderChat, splitFigures } = await import('./chat.mjs');
  const text = '남은 일이에요.\n```\n● 1 서버 출력      ← 지금\n○ 2 **PR** → main\n```\n마감은 20:00이에요.';
  assert.deepEqual(splitFigures(text).map((x) => x.fig), [false, true, false]);
  const lines = renderChat({ bubbles: [{ kind: 'agent', id: 'a1', text }], live: null }, { width: 30, color: false });
  assert.ok(lines.includes('  ● 1 서버 출력      ← 지금'), 'figure line kept verbatim (spaces, no wrap)');
  assert.ok(lines.includes('  ○ 2 **PR** → main'), 'markdown untouched inside figure');
  assert.ok(!lines.some((l) => l.includes('```')));
  assert.ok(lines.includes('  마감은 20:00이에요.'));
  const narrow = renderChat({ bubbles: [{ kind: 'agent', id: 'a2', text: '```\n' + 'x'.repeat(50) + '\n```' }], live: null }, { width: 20, color: false });
  assert.equal(narrow.filter((l) => l.includes('x')).length, 1, 'long figure line is clipped, not wrapped');
});

test('chat: 접힌 둘째 줄은 폭 0 표시로 시작해 복사 때 한 줄로 되돌릴 수 있다', async () => {
  const { renderChat } = await import('./chat.mjs');
  const lines = renderChat({ bubbles: [{ kind: 'agent', id: 'a1', text: '가나다라마바사 아자차카타파하\n둘째 문단' }], live: null }, { width: 16, color: false });
  assert.ok(lines[0].startsWith('• ') && !lines[0].includes('\u200b'));
  assert.ok(lines.slice(1, -1).every((l) => l.startsWith('  \u200b')), 'wrapped line marked');
  assert.equal(lines.slice(0, -1).map((l) => l.replace(/^(• | {2})\u200b?/, '')).join(''), '가나다라마바사 아자차카타파하', 'joining after the marker restores the original line');
  assert.ok(lines.includes('  둘째 문단'), 'new paragraph not marked');
});

test('cardbox: i 카드 판은 q watch 첫 화면과 같은 다섯 가지 · 오른쪽 테두리가 맞는다 · A/B 답 꼴', async () => {
  const { renderCardBox, pickText, purposeOf } = await import('./cardbox.mjs');
  const { cols } = await import('../q/tui.mjs');
  const it = { id: '440', state: 'inbox', kind: 'question', title: '가계부 앱을 시험 서버에 올린다', pr: 'https://github.com/o/r/pull/39', review: 1,
    questions: [{ label: '점검 결과', prompt: '점검 스크립트 둘을 돌리고 나온 글을 붙여 줘.', options: [{ key: 'A', label: '돌렸다', desc: '붙인다', rec: true }, { key: 'B', label: '못 돌린다' }] }] };
  const box = { cardbox: true, it, card: 'myrepo/440', machine: '로컬', local: true, body: '## 목적\n가계부 앱은 아직 내 노트북에서만 돈다.\n\n## 할 일\n- x', expanded: false, scroll: 0 };
  assert.equal(purposeOf(box.body), '가계부 앱은 아직 내 노트북에서만 돈다.');
  const lines = renderCardBox(box, { width: 60, height: 20 });
  assert.equal(lines.length, 20);
  assert.ok(lines.every((l) => cols(l) === 60), 'every row is exactly the box width (right border aligned)');
  const text = lines.join('\n');
  for (const want of ['▶ 작업 440 · Esc 닫기', '가계부 앱을 시험 서버에 올린다', '하던 일  가계부 앱은 아직 내 노트북에서만', '점검 스크립트 둘을 돌리고 나온 글을 붙여 줘.', '❯ A  돌렸다', '붙인다 · 추천', 'B  못 돌린다', '↑↓ 고르기', '직접 쓰기  답을 내가 적어요'])
    assert.ok(text.includes(want), want);
  assert.equal(pickText(it, 'B'), '- 점검 결과: B · 못 돌린다');
  assert.equal(pickText(it, 'C'), null);
  box.expanded = true;
  const full = renderCardBox(box, { width: 60, height: 16, progress: ['상태    나에게'] }).join('\n');
  assert.ok(full.includes('진행') && full.includes('본문') && full.includes('할 일'));
});

test('sidebar dot: 「나에게」 카드라도 일꾼이 답하는 중·말 대기면 일꾼 차례(노랑 ●), 판정 중이면 기다림', async () => {
  const { dotOf, rowLine } = await import('./sidebar.mjs');
  const base = { id: '440', state: 'inbox', kind: 'question', title: 't' };
  assert.equal(dotOf(base), 'me');
  assert.equal(dotOf({ ...base, talking: true }), 'work');
  assert.equal(dotOf({ ...base, queued: 1 }), 'work');
  assert.equal(dotOf({ ...base, kind: 'result', judge: { stage: 'review', since: Date.now(), live: true } }), 'wait');
  const line = rowLine({ kind: 'card', group: 'work', it: { ...base, talking: true }, card: 'q/440' }, { width: 40, color: true });
  assert.ok(!line.includes('답하는 중'), line);  // 묶음(# 작업 중)이 말한다. 꼬리표는 없다
});

test('일하는 중 보낸 주인 말은 대기 중으로 바로 보이고, 읽히면 대화로 옮겨진다', () => {
  let x = initialChat('c');
  const go = (e) => { x = chatReducer(x, rec('c', e)); };
  go({ type: 'agent_start' });
  go({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'gh run watch 1' } });
  go({ type: 'queue_update', steering: [], followUp: ['[대화 c] 너가해', '[맥락] 지금부터 카드 c 대화입니다.'] });
  let lines = renderChat(x, { width: 60, color: false }).join('\n');
  assert.match(lines, /하는 중… bash gh run watch 1/);
  assert.match(lines, /❯ 너가해\n {2}대기 중/);
  assert.doesNotMatch(lines, /\[맥락\]/);
  go({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'bash', result: { content: [] } });
  go({ type: 'queue_update', steering: [], followUp: [] });
  go(user('[대화 c] 너가해'));
  go({ type: 'agent_end' });
  go({ type: 'agent_settled' });
  lines = renderChat(x, { width: 60, color: false }).join('\n');
  assert.doesNotMatch(lines, /대기 중|하는 중/);
  assert.match(lines, /^❯ 너가해$/m);
});

test('다른 카드로 태그된 queue_update·agent_settled 도 대기 줄을 비운다', () => {
  const store = createChatStore({ load: () => [] });
  store.open('a');
  store.ingest(rec('a', { type: 'agent_start' }));
  store.ingest(rec('a', { type: 'queue_update', steering: [], followUp: ['[대화 a] 한마디'] }));
  assert.deepEqual(store.state('a').queued, ['한마디']);
  store.open('_global');
  store.ingest(rec('_global', { type: 'queue_update', steering: [], followUp: [] }));
  assert.deepEqual(store.state('a').queued, []);
  store.ingest(rec('_global', { type: 'agent_settled' }));
  assert.equal(store.state('a').busy, false);
});

// ---------- 목록 한눈에 (dotagents/480) ----------
const L_T = new Date(2026, 11, 15, 12, 0).getTime();   // 지역 시각 12/15 12:00
const at = (h, m) => new Date(2026, 11, 15, h, m).getTime();
const lsMachines = () => [{ name: '로컬', link: { state: 'live', at: L_T }, snap: { queues: [
  { name: 'dotagents', stems: [], items: [
    { id: '460', state: 'todo', running: true, title: '러너가 이어 갈 카드가 정할 것에 안 뜸', short: '이어 갈 카드 정할 것서 빼기', mtime: at(11, 40) },
    { id: '470', state: 'inbox', kind: 'result', title: 'q add 동시 실행이 깨짐', ci: { state: 'pending', since: L_T }, mtime: at(11, 30) },
    { id: '480', state: 'done', title: '끝난 카드', mtime: at(9, 0) }] },
  { name: 'myrepo', stems: [{ branch: 'stem/영수증-읽기', topic: '영수증 읽기 카드', ids: ['520'], exportable: true }], items: [
    { id: '520', state: 'done', title: '영수증 카드', mtime: at(9, 5) },
    { id: '530', state: 'todo', running: true, title: '첫 달 지출 합계 보기', mtime: new Date(2026, 11, 14, 10, 58).getTime() }] }] } },
  { name: 'homeserv', link: { state: 'live', at: L_T }, snap: { queues: [
    { name: 'mock', items: [{ id: '160', state: 'todo', running: true, title: '기기 간 캔버스 동기화', mtime: at(11, 12) }] }] } }];

test('목록: 진행 중 3장이면 상태 줄이 맨 위 한 번만 「내 차례 없음. 일꾼 3명이 일하는 중.」이다', () => {
  const sb = createSidebar({ machines: lsMachines(), now: () => L_T, decide: true });
  const ls = sb.render({ width: 80 });
  assert.equal(ls[0].trim(), '▌내 차례 없음. 일꾼 3명이 일하는 중.');
  assert.equal(ls.filter((l) => /일꾼 \d명|진행 중 \d|정할 것 (\d|없음)/.test(l)).length, 1, ls.join('\n'));
  assert.equal(ls.at(-1).trim(), '>');                                    // 맨 아래는 입력줄뿐이다
  // 내 차례가 생기면 「내 차례 N.」이다. 그릴 때마다 다시 센다.
  const ms = lsMachines(); delete ms[0].snap.queues[0].items[1].ci;
  sb.update(ms);
  assert.equal(sb.render({ width: 80 })[0].trim(), '▌내 차례 1. 일꾼 3명이 일하는 중.');
  let n = 0;
  const sb2 = createSidebar({ machines: lsMachines(), now: () => L_T, decide: () => ({ n: n, work: 3 }) });
  n = 2; assert.equal(sb2.render({ width: 80 })[0].trim(), '▌내 차례 2. 일꾼 3명이 일하는 중.');
  assert.deepEqual(turnText({ n: 0, work: 0 }), ['내 차례 없음.', '일하는 일꾼 없음.']);
  // 빈 목록에서 시작해 큐를 읽어도 깨지지 않는다.
  const sb3 = createSidebar(); sb3.update(lsMachines()); assert.equal(sb3.selected.card, 'dotagents/460');
});

test('목록: 줄마다 「HH:MM 제목 @큐/번호 꼬리」, 묶음 순서 · 새것 먼저 · ▾▸│ 없음 · 다른 기기는 꼬리에 이름', () => {
  const sb = createSidebar({ machines: lsMachines(), now: () => L_T, decide: true });
  assert.deepEqual(sb.render({ width: 80 }).map((l) => l.trimEnd()), [
    '▌내 차례 없음. 일꾼 3명이 일하는 중.',
    '',
    ' # 작업 중',
    ' 11:40 러너가 이어 갈 카드가 정할 것에 안 뜸 @dotagents/460',
    ' 11:12 기기 간 캔버스 동기화 @mock/160 homeserv',
    ' 12/14 첫 달 지출 합계 보기 @myrepo/530',
    '',
    ' # 기다림',
    ' 11:30 q add 동시 실행이 깨짐 @dotagents/470 ci 기다림',
    '',
    ' # 운영 반영만 남음',
    ' 09:05 영수증 읽기 카드 @myrepo',
    '>',
  ]);
  for (const l of sb.render({ width: 80 })) assert.doesNotMatch(l, /[▾▸│●○]/);
  for (const r of sb.rows.filter((x) => x.kind === 'card')) assert.match(rowLine(r, { width: 80, now: L_T }), /^ \d\d[:/]\d\d \S.* @[\w.-]+\/\d+( |$)/);
  assert.equal(whenOf(at(7, 5), L_T), '07:05');
  assert.equal(whenOf(new Date(2026, 0, 3, 23, 0).getTime(), L_T), '01/03');
});

test('목록: short 가 있어도 title 을 쓴다. title 이 없을 때만 short', () => {
  const r = { kind: 'card', card: 'dotagents/460', it: { id: '460', state: 'todo', title: '러너가 이어 갈 카드가 정할 것에 안 뜸', short: '이어 갈 카드 정할 것서 빼기' } };
  const l = rowLine(r, { width: 80 });
  assert.ok(l.includes('러너가 이어 갈 카드가 정할 것에 안 뜸') && !l.includes('빼기'), l);
  assert.equal(titleOf({ short: '짧은 것' }), '짧은 것');
});

test('목록: 진행 중인 줄기도 「# 줄기」에 한 줄이고, 반영이 안 남았어도 Enter 로 그 줄기 대화를 연다', () => {
  const ms = [{ name: '로컬', snap: { queues: [{ name: 'mock', stems: [
    { branch: 'stem/account-sync', topic: 'account-sync', ids: ['160', '170'] },
    { branch: 'stem/옛것', topic: '옛것', ids: ['100'] }], items: [
    { id: '160', state: 'todo', running: true, title: '기기 간 캔버스 동기화', mtime: at(11, 12) },
    { id: '170', state: 'inbox', kind: 'result', title: '화면', mtime: at(11, 40) },
    { id: '180', state: 'todo', title: '다른 일', mtime: at(10, 0) },
    { id: '100', state: 'done', title: '끝', mtime: at(9, 0) }] }] } }];
  const opened = [];
  const sb = createSidebar({ machines: ms, now: () => L_T, decide: true, onOpen: (x) => opened.push(x) });
  const ls = sb.render({ width: 80 }).map((l) => l.trimEnd());
  const i = ls.indexOf(' # 줄기');
  assert.ok(i > 0, ls.join('\n'));
  assert.equal(ls[i + 1], ' 11:40 줄기 account-sync · 카드 2장 @mock');
  assert.ok(!ls.some((l) => l.includes('옛것')));                          // 다 끝나고 반영도 안 남은 줄기는 없다
  assert.ok(ls.indexOf(' # 기다림') < i);                                    // 내 차례·작업 중·기다림 다음, 운영 반영만 남음 앞
  assert.ok(sb.select('로컬', '_stem/account-sync'));
  sb.key('enter');
  assert.deepEqual(opened, [{ machine: '로컬', card: '_stem/account-sync' }]);
  // 줄기 줄에서 a 는 그 줄기에 새 작업이다.
  sb.key('a'); assert.equal(sb.pending.topic, 'account-sync');
});

test('목록: 빈 묶음은 머리줄이 없다', () => {
  const sb = createSidebar({ machines: lsMachines(), now: () => L_T, decide: true });
  const heads = (s) => s.rows.filter((r) => r.kind === 'group').map((r) => r.label);
  assert.deepEqual(heads(sb), ['작업 중', '기다림', '운영 반영만 남음']);
  assert.ok(!sb.render({ width: 80 }).some((l) => l.includes('# 내 차례')));
  sb.update([{ name: '로컬', snap: { queues: [{ name: 'q', items: [{ id: '1', state: 'inbox', kind: 'result', title: '결과', mtime: L_T }] }] } }]);
  assert.deepEqual(heads(sb), ['내 차례']);
  // 내 차례 카드만 제목이 굵고, 초록은 @번호에만 쓴다.
  const c = sb.render({ width: 80, color: true }).find((l) => l.includes('@q/1'));
  assert.ok(c.includes('\x1b[1m결과\x1b[0m') && c.includes('\x1b[32m@q/1\x1b[0m'), JSON.stringify(c));
  sb.update([{ name: '로컬', snap: { queues: [] } }]);
  assert.deepEqual(heads(sb), []);
  assert.deepEqual(sb.rows.map((r) => r.kind), ['decide']);
  const w = sb.render({ width: 80, color: true }).find((l) => l.includes('@dotagents/460')) ?? '';
  assert.equal(w, '');
  const sb2 = createSidebar({ machines: lsMachines(), now: () => L_T, decide: true });
  const g = sb2.render({ width: 80, color: true });
  const greens = g.flatMap((l) => [...l.matchAll(/\x1b\[32m([^\x1b]*)/g)].map((m) => m[1]));
  assert.ok(greens.length && greens.every((x) => x.startsWith('@')), greens.join(','));
  assert.ok(!g.find((l) => l.includes('@mock/160')).includes('\x1b[1m'));   // 내 차례가 아니면 굵지 않다
});

test('목록: 폰 폭 40칸에서는 꼬리를 먼저, 그다음 시각을 뺀다. 제목은 꼬리보다 먼저 잘리지 않는다', () => {
  const r = (title, extra = {}) => ({ kind: 'card', card: 'dotagents/470', group: 'wait', at: at(11, 30),
    it: { id: '470', state: 'inbox', kind: 'result', title, ci: { state: 'pending', since: L_T }, ...extra } });
  // 다 들어가면 다 보인다.
  assert.equal(rowLine(r('add 깨짐'), { width: 40, now: L_T }), ' 11:30 add 깨짐 @dotagents/470 ci 기다림');
  // 꼬리를 빼면 들어간다: 제목은 다 보이고 꼬리가 빠진다.
  let l = rowLine(r('q add 동시 깨짐'), { width: 40, now: L_T });
  assert.equal(cols(l), 40);
  assert.equal(l.trimEnd(), ' 11:30 q add 동시 깨짐 @dotagents/470');
  // 시각까지 빼야 들어가면 시각을 뺀다. 제목은 여전히 다 보인다.
  l = rowLine(r('q add 동시 실행 깨짐'), { width: 40, now: L_T });
  assert.equal(l.trimEnd(), ' q add 동시 실행 깨짐 @dotagents/470');
  // 그래도 넘치면 그때 제목을 자른다. @번호는 남는다.
  l = rowLine(r('q add 를 여러 창에서 동시에 부르면 큐 파일이 깨진다'), { width: 40, now: L_T });
  assert.equal(cols(l), 40);
  assert.match(l, /^ q add .*… @dotagents\/470$/);
});

// 실제 터미널(tmux)에서 q2 를 띄워 머리줄 「m 말하기  ? 도움말」을 키와 마우스로 눌러 본다. tmux 가 없으면 건너뛴다.
const hasTmux = (() => { try { return Boolean(execFileSync('tmux', ['-V'], { encoding: 'utf8' })); } catch { return false; } })();
test('q2 화면: 머리줄 「m 말하기  ? 도움말」 — m·? 키와 그 글자 클릭이 같은 일을 하고 테두리 단추는 없다 (tmux)', { skip: !hasTmux && 'tmux 없음' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2tty-')), sock = path.join(dir, 's.sock'), name = `q2t${process.pid}`;
  const now = Date.now();
  const snap = { queues: [{ name: 'dotagents', items: [
    { id: '460', state: 'todo', running: true, title: '러너가 이어 갈 카드', mtime: now },
    { id: '470', state: 'todo', running: true, title: 'q add 동시 실행', mtime: now },
    { id: '630', state: 'todo', running: true, title: '목록 한눈에', mtime: now }] }] };
  const prompts = [];
  const srv = net.createServer((c) => { c.setEncoding('utf8'); c.on('data', (d) => { for (const l of d.split('\n').filter(Boolean)) {
    const m = JSON.parse(l);
    if (m.type === 'attach') c.write(JSON.stringify({ type: 'event', event: 'snapshot', snap }) + '\n');
    if (m.cmd === 'prompt') prompts.push(m);
  } }); });
  await new Promise((r) => srv.listen(sock, r));
  const tm = (...a) => execFileSync('tmux', ['-L', name, ...a], { encoding: 'utf8' });
  const screen = () => tm('capture-pane', '-p', '-t', name);
  const wait = async (re, ms = 5000) => { const t = Date.now(); for (;;) { const s = screen(); if (re.test(s)) return s; if (Date.now() - t > ms) assert.fail(`화면에 ${re} 없음:\n${s}`); await new Promise((r) => setTimeout(r, 50)); } };
  const keys = (k) => tm('send-keys', '-t', name, '-l', k);
  const click = (x, y) => { keys(`\x1b[<0;${x};${y}M`); keys(`\x1b[<0;${x};${y}m`); };
  try {
    tm('-f', '/dev/null', 'new-session', '-d', '-s', name, '-x', '80', '-y', '20',
      `env HOME=${dir} Q2_SOCK=${sock} TERM=xterm-256color ${process.execPath} ${path.join(import.meta.dirname, 'q2.mjs')}`);
    let s = await wait(/내 차례 없음\. 일꾼 3명이 일하는 중\./);
    const lines = s.split('\n');
    assert.match(lines[0], /^ q2\/로컬 ● +m 말하기  e 끝난 줄기  \? 도움말 ?$/);
    assert.equal(s.match(/일꾼 \d명/g).length, 1);
    assert.doesNotMatch(s, /[┌┐└┘│▾▸]|지금 정할 것이 없어요/);
    assert.match(s, /^ \d\d:\d\d 러너가 이어 갈 카드 @dotagents\/460/m);
    // ? 키 → 도움말. Esc 로 닫는다.
    keys('?'); await wait(/목록 묶음/); keys('\x1b'); await wait(/^(?![\s\S]*목록 묶음)[\s\S]*내 차례 없음/);
    // m 키 → 말하기(전체 대화의 입력칸). 보낸 말은 전체 대화로 간다.
    keys('m'); await wait(/전체 · 로컬/); keys('안녕'); keys('\r');
    await until(() => prompts.length === 1);
    assert.equal(prompts[0].card, undefined); assert.equal(prompts[0].args.text, '안녕');
    keys('\x1b'); await wait(/m 말하기  e 끝난 줄기  \? 도움말/);
    // 머리줄 글자 클릭: 「? 도움말」 → 도움말, 「m 말하기」 → 말하기.
    const head = screen().split('\n')[0];
    const colOf = (c) => [...head.slice(0, head.indexOf(c))].reduce((n, ch) => n + (ch.codePointAt(0) > 0x1100 ? 2 : 1), 0) + 1;
    click(colOf('?'), 1);
    await wait(/목록 묶음/); keys('\x1b'); await wait(/^(?![\s\S]*목록 묶음)[\s\S]*내 차례 없음/);
    click(colOf('m 말하기'), 1);   // 「m 말하기」 의 m
    await wait(/전체 · 로컬/);
  } finally {
    try { tm('kill-server'); } catch {}
    srv.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('카드·줄기 대화에서 보낸 주인 말은 [대화 카드 · 줄기 토픽] 머리를 달고 pi 로 간다. 전체 대화는 머리가 없다', async () => {
  const f = fakePi();
  const sock = path.join(f.dir, 's.sock');
  const qsnap = JSON.stringify({ machine: 'm1', queues: [{ name: 'budget', stems: [{ branch: 'stem/월별-요약', topic: '월별 요약', ids: ['440', '480'] }],
    items: [{ id: '480', state: 'inbox' }, { id: '500', state: 'todo' }] }] });
  const q = createQ2d({ sock, eventsPath: f.events, read: async () => qsnap, morning: false,
    agentOpts: { piBin: f.bin, sessionDir: path.join(f.dir, 'agent') }, feedOpts: { logPath: path.join(f.dir, '.events.jsonl') },
    holdsOpts: { file: path.join(f.dir, 'holds.json'), machine: 'm1', read: async () => qsnap, pollMs: 3_600_000 },
    exec: async () => ({ code: 0, stdout: '', stderr: '' }) });
  await q.start();
  await until(() => q.agent.pid);
  const a = client(sock); await a.ready;
  a.send({ type: 'attach' }); await a.next(m => m.type === 'attached');
  await a.next(m => m.event === 'snapshot');
  const said = async (id, card, text) => {
    a.send({ type: 'cmd', id, cmd: 'prompt', ...(card ? { card } : {}), args: { text } });
    await a.next(m => m.id === id);
    return (await a.next(m => m.event === 'record' && m.record.event.type === 'prompt')).record.event.message;
  };
  assert.equal(await said(1, 'budget/480', '다시 브리핑'), '[대화 budget/480 · 줄기 월별 요약] 다시 브리핑');
  assert.equal(await said(2, 'budget/500', '어때'), '[대화 budget/500] 어때');
  assert.equal(await said(3, '_stem/월별-요약', '내보내'), '[대화 줄기 월별-요약] 내보내');
  assert.equal(await said(4, null, '브리핑'), '브리핑');
  a.s.end();
  await q.stop();
  fs.rmSync(f.dir, { recursive: true });
});

test('[대화 …] 머리는 대화 그림과 대기 줄에서 보이지 않는다', () => {
  let x = initialChat('c');
  x = chatReducer(x, rec('c', { type: 'queue_update', steering: [], followUp: ['[대화 c · 줄기 t] 다시 브리핑'] }));
  assert.deepEqual(x.queued, ['다시 브리핑']);
  x = chatReducer(x, rec('c', user('[대화 c · 줄기 t] 다시 브리핑')));
  assert.deepEqual(x.queued, []);
  assert.equal(x.bubbles.at(-1).text, '다시 브리핑');
});

test('대기 중인 주인 말은 보낸 대화에 보인다 — 머리 없는 말은 전체, [대화 카드 …] 는 그 카드, [대화 줄기 T] 는 그 줄기', () => {
  const store = createChatStore({ load: () => [] });
  for (const c of ['_global', 'budget/490', '_stem/월별-요약']) store.open(c);
  store.ingest(rec('budget/490', { type: 'agent_start' }));
  store.ingest(rec('budget/490', { type: 'queue_update', steering: [], followUp: ['[맥락] 지금부터 카드 budget/510 대화입니다.', '아까 확인해 줘', '[대화 budget/490 · 줄기 월별 요약] 너가해', '[대화 줄기 월별-요약] 내보내', '[관제 소식] - budget/490 새 결과'] }));
  assert.deepEqual(store.state('_global').queued, ['아까 확인해 줘']);
  assert.deepEqual(store.state('budget/490').queued, ['너가해']);
  assert.deepEqual(store.state('_stem/월별-요약').queued, ['내보내']);
  store.open('_global');
  assert.match(store.render({ width: 60, color: false }).join('\n'), /❯ 아까 확인해 줘\n {2}대기 중/);
  store.ingest(rec('_global', user('아까 확인해 줘')));
  assert.deepEqual(store.state('_global').queued, []);
});

// ---------- 결정 판 (dotagents/390) ----------
const DP_T = 1_800_000_000_000;
const DP_PLAIN = { id: '760', state: 'inbox', kind: 'result', title: '지출 목록을 날짜순으로 보인다', pr: 'https://github.com/o/r/pull/48', review: 1,
  ci: { state: 'success', total: 3 }, summary: '지출 목록을 날짜순으로 바꿨다\n시험 출력: /x/760-test.txt\n못 한 것 없음' };
const DP_PLAIN_BODY = '## 결과 · 2027-03-02 10:00\n\n지출 목록을 날짜순으로 바꿨다\n시험 출력: /x/760-test.txt\n못 한 것 없음\nPR: https://github.com/o/r/pull/48\n\n## 목적\n날짜순';
const DP_Q = { id: '720', state: 'inbox', kind: 'question', title: '가계부 앱을 시험 서버에 올린다', pr: 'https://github.com/o/r/pull/39', review: 1,
  questions: [{ label: '점검 결과', prompt: '점검 스크립트 둘을 돌리고 나온 글을 붙여 줘.', options: [{ key: 'A', label: '돌렸다', desc: '붙인다', rec: true }, { key: 'B', label: '못 돌린다' }] }] };
const DP_Q_BODY = '## 질문 · 2027-03-02\n\n### 점검 결과\n…\n\n## 목적\n가계부 앱은 아직 내 노트북에서만 돈다.';
const DP_IT = { id: '700', state: 'inbox', kind: 'result', title: '줄기 stem/월별-요약 를 main 에 넣는다', pr: 'https://github.com/example-org/budget-app/pull/42',
  review: 1, ci: { state: 'success', total: 2 }, summary: '월별 요약 줄기를 main 에 맞춰 충돌을 풀었다\n시험 출력: /Users/x/700-test-all-a1b2c3d.txt\n못 한 것 없음' };
const DP_BODY = ['## 결과 · 2027-03-02 18:00', '', '월별 요약 줄기를 main 에 맞춰 충돌을 풀었다', '시험 출력: /Users/x/700-test-all-a1b2c3d.txt', '못 한 것 없음',
  'PR: https://github.com/example-org/budget-app/pull/42', '머지: squash · 줄기를 커밋 하나로 넣는다',
  '눌러 볼 것: PR #42 Files 의 docs/summary.md 에 표 두 개가 다 있는지',
  '가정: 기록이 없는 달은 어떻게 보일까 → 빈 표 대신 「기록 없음」 한 줄을 보인다 · 다른 선택지: 0원 줄을 채운 표',
  '```', '가정: 펜스 안 줄은 항목이 아니다', '```',
  '가정: 환불은 어느 달에 셀까 → 돈을 돌려받은 달에서 뺀다', '완료 조건:', '- [x] main 충돌 풀기 · 요약 화면 충돌만',
  '', '## 결과 · 2027-03-01', '눌러 볼 것: 옛 결과 줄은 항목이 아니다', '', '## 목적', '월별 요약'].join('\n');
const dpBox = (it = DP_IT, body = DP_BODY) => ({ cardbox: true, it: { ...it }, card: `myrepo/${it.id}`, machine: '로컬', local: true, body, expanded: false, scroll: 0 });

test('결정 판: 질문 카드 첫 화면은 견본과 같고, 숫자 키를 먹지 않는다', async () => {
  const { renderCardBox, decideKey } = await import('./cardbox.mjs');
  const before = JSON.parse(fs.readFileSync(new URL('./testdata/cardbox-before.json', import.meta.url), 'utf8'));
  for (const width of [40, 72]) {
    assert.deepEqual(renderCardBox(dpBox(DP_Q, DP_Q_BODY), { width, height: 20, now: DP_T }), before[`question-${width}`], `question-${width}`);
    assert.equal(decideKey(dpBox(DP_Q, DP_Q_BODY), '1'), false);
  }
  // 끝난 카드·진행 중 카드도 결정 판이 아니다.
  assert.equal(decideKey(dpBox({ ...DP_IT, state: 'done' }), '1'), false);
});

test('결정 판: 맨 위가 묻는 말이고, 답 셋에 고르면 일어날 일이 붙는다. 개발 말(PR·squash)은 없다', async () => {
  const { briefLines, primaryOf } = await import('./cardbox.mjs');
  const ls = briefLines(dpBox(), 72, { now: DP_T });
  const i = ls.indexOf('운영에 내보낼까요?');
  assert.ok(i > 0, ls.join('\n'));
  // 읽는 순서: 제목 → 한 일·시험·못 한 것 → 물음 → 답.
  assert.equal(ls[0], '줄기 stem/월별-요약 를 main 에 넣는다');
  const f = ls.indexOf('한 일    월별 요약 줄기를 main 에 맞춰 충돌을 풀었다');
  assert.ok(f > 0 && f < i, ls.join('\n'));
  assert.deepEqual(ls.slice(f + 1, f + 3), ['시험     통과', '못 한 것 없음']);
  assert.deepEqual(ls.slice(i + 1, i + 3), ['❯ 내보내기          바로 나가요', '  고쳐 달라고 하기  적어서 보내요']);
  assert.ok(!ls.some((l) => /나중에/.test(l)), '묶음 밖에서는 「나중에」가 없다');
  assert.ok(briefLines({ ...dpBox(), deck: { i: 0, n: 2 } }, 72, { now: DP_T }).includes('  나중에            뒤로 미뤄요'));
  const top = ls.slice(0, i + 3).join('\n');
  assert.ok(!/PR #|squash|▶ m|CI |myrepo\/700/.test(top), top);
  // 시험이 실패했거나 검토에서 걸린 것이 있으면 그대로 말한다.
  assert.ok(briefLines(dpBox({ ...DP_IT, ci: { state: 'failure', total: 2 } }), 72, { now: DP_T }).includes('시험     실패'));
  assert.ok(briefLines(dpBox({ ...DP_IT, caution_n: 2 }), 72, { now: DP_T }).includes('시험     통과 · 검토에서 걸린 것 2개'));
  // 운영에 바로 나가지 않는 곳(작업 묶음 가지·test)이면 「합치기」다.
  assert.deepEqual(primaryOf(dpBox({ ...DP_IT, base: 'stem/q2-결정-판' })), { key: 'm', ask: '합쳐도 될까요?', label: '합치기', effect: '운영에는 아직 안 나가요' });
  assert.ok(briefLines(dpBox({ ...DP_IT, base: 'stem/q2-결정-판' }), 72, { now: DP_T }).includes('합칠 곳  stem/q2-결정-판'));
  assert.equal(primaryOf(dpBox({ ...DP_IT, land_to: 'prod', land_deploy: true })).label, '내보내기');
  assert.equal(primaryOf(dpBox({ ...DP_IT, land_to: 'test', land_deploy: false })).label, '합치기');
  // PR 이 없는 결과는 「확인」이다.
  assert.deepEqual(primaryOf(dpBox({ ...DP_IT, pr: null })), { key: 'o', ask: '확인하고 끝낼까요?', label: '확인', effect: '끝으로 보내요' });
  // 항목이 없는 결과 카드와 다른 기기 카드(본문 없음)도 같은 꼴이다.
  const plain = briefLines(dpBox(DP_PLAIN, DP_PLAIN_BODY), 72, { now: DP_T });
  assert.ok(plain.includes('운영에 내보낼까요?') && plain.includes('한 일    지출 목록을 날짜순으로 바꿨다') && plain.includes('❯ 내보내기          바로 나가요'), plain.join('\n'));
  assert.ok(!plain.some((l) => /눌러 볼 곳|정한 것/.test(l)));
  const remote = briefLines({ ...dpBox(), body: null, local: false, machine: 'homeserv' }, 72, { now: DP_T });
  assert.ok(remote.includes('운영에 내보낼까요?') && remote.includes('❯ 내보내기          바로 나가요'), remote.join('\n'));
});

test('결정 판: 볼 것은 읽기만 하는 목록이고, 담당 에이전트가 혼자 정한 것은 접혀 있다가 g 로 편다', async () => {
  const { briefLines, decisionItems, decideKey } = await import('./cardbox.mjs');
  assert.deepEqual(decisionItems(DP_BODY).map((x) => [x.kind, x.text, x.alt ?? null]), [
    ['check', 'PR #42 Files 의 docs/summary.md 에 표 두 개가 다 있는지', null],
    ['assume', '기록이 없는 달은 어떻게 보일까 → 빈 표 대신 「기록 없음」 한 줄을 보인다', '0원 줄을 채운 표'],
    ['assume', '환불은 어느 달에 셀까 → 돈을 돌려받은 달에서 뺀다', null]]);
  const box = dpBox();
  let ls = briefLines(box, 80, { now: DP_T });
  const i = ls.indexOf('눌러 볼 곳 (안 봐도 돼요)');
  assert.ok(i > 0, ls.join('\n'));
  assert.equal(ls[i + 1], ' · PR #42 Files 의 docs/summary.md 에 표 두 개가 다 있는지');
  assert.ok(ls.includes('  ▸ 담당 에이전트가 정한 것 2개'));
  assert.ok(!ls.some((l) => l.includes('기록이 없는') || l.includes('○') || l.includes('안 봄')), ls.join('\n'));
  assert.equal(decideKey(box, 'g'), true);
  ls = briefLines(box, 80, { now: DP_T });
  assert.ok(ls.includes('❯ ▾ 담당 에이전트가 정한 것 2개'));
  assert.ok(ls.includes(' · 기록이 없는 달은 어떻게 보일까 → 빈 표 대신 「기록 없음」 한 줄을 보인다'));
  assert.ok(ls.includes('   다른 선택지: 0원 줄을 채운 표'));
  decideKey(box, 'ㅎ'); assert.ok(!briefLines(box, 80, { now: DP_T }).some((l) => l.includes('기록이 없는')));
  // 가정이 없으면 g 를 먹지 않는다.
  assert.equal(decideKey(dpBox(DP_PLAIN, DP_PLAIN_BODY), 'g'), false);
  // 줄기 PR 카드의 「가정한 것:」 목록과 「눌러 볼 것:」 뒤 목록 줄도 항목이다.
  const land = '## 결과\n\n줄기를 넣는다\n\n가정한 것:\n- myrepo/710 빈 달 → 기록 없음 · 다른 선택지: 0원 표\n- myrepo/730 환불 → 받은 달\n\n## 목적\nx';
  assert.deepEqual(decisionItems(land).map((x) => [x.text, x.alt]), [['myrepo/710 빈 달 → 기록 없음', '0원 표'], ['myrepo/730 환불 → 받은 달', null]]);
  assert.deepEqual(decisionItems('## 결과\n눌러 볼 것:\n1. 화면을 연다\n2. 저장을 누른다\n완료 조건:\n- [x] a').map((x) => x.text), ['화면을 연다', '저장을 누른다']);
});

test('결정 판: 1 은 그 카드의 반영·확인, 2 는 한 줄 쓰기, 3 은 묶음에서만 나중에다', async () => {
  const { briefLines, decideKey } = await import('./cardbox.mjs');
  const { createModal } = await import('./modal.mjs');
  const modal = createModal(); const box = dpBox(); modal.open(box);
  assert.equal(modal.handleKey('1'), 'go');
  assert.equal(decideKey(box, '3'), false);
  assert.equal(decideKey({ ...dpBox(), deck: { i: 0, n: 2 } }, '3'), 'skip');
  assert.equal(decideKey(box, 'enter'), 'go', 'Enter 는 선 답(처음은 첫 답)을 고른다');
  assert.equal(modal.handleKey('2'), true);
  assert.equal(box.decide.editing, true);
  assert.equal(modal.handleKey('enter'), true, '빈 말은 보내지 않는다');
  // 쓰는 중 글자는 그 줄에 쓴다. 숫자·m·e 도 글자다.
  for (const ch of '빈 달 표 1m') modal.handleKey(ch === ' ' ? 'space' : ch);
  assert.ok(briefLines(box, 80, { now: DP_T }).includes('    ❯ 빈 달 표 1m▏'), briefLines(box, 80, { now: DP_T }).join('\n'));
  modal.handleKey('backspace'); modal.handleKey('backspace'); modal.handleKey('backspace');
  assert.equal(modal.handleKey('enter'), 'send');
  assert.equal(modal.handleKey('escape'), true); assert.equal(box.decide.editing, false); assert.ok(modal.isOpen, 'Esc 는 쓰기만 끝낸다');
  assert.ok(briefLines(box, 80, { now: DP_T }).includes('    ❯ 빈 달 표'), '쓴 말은 남는다');
  // 닫으면 쓴 말은 사라진다(새 상자는 새로 시작).
  modal.close(); assert.equal(dpBox().decide, undefined);
});

test('결정 판: 고칠 것을 쓰고 Enter → q say <카드> 한 번 · 쓴 말 그대로 · 머지 없음 (가짜 q)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2dp-'));
  const log = path.join(dir, 'calls'), qBin = path.join(dir, 'q');
  fs.writeFileSync(qBin, `#!/bin/sh\necho "ARGS $Q_FROM $*" >> "${log}"\ncat >> "${log}"\necho "$2 에 말을 보냈다."\n`, { mode: 0o755 });
  const app = createApp({ machineNames: [], transports: { [LOCAL]: () => ({ send() {}, close() {}, on() {} }) } });
  // 앱의 run 은 q2d 로 보낸다. 여기서는 q2d 의 sidebar 명령(runAction)을 가짜 q 로 바로 부른다.
  const sent = [];
  app.links.set(LOCAL, { send: (m) => { sent.push(m); if (m.cmd === 'sidebar') runAction(m.args, { exec: (args, o) => execQ(args, { ...o, qBin }) }).then((r) => sent.push(r)); return true; }, start() {}, stop() {} });
  const box = dpBox(); box.machine = LOCAL; app.modal.open(box);
  const k = (x) => app.modal.handleKey(x);
  k('2');
  for (const ch of '기록 없는 달도 0원 표로 보여 주세요') k(ch === ' ' ? 'space' : ch);
  assert.equal(k('enter'), 'send');
  const r = await app.redo(box);
  assert.ok(r.ok); assert.equal(app.modal.isOpen, false, '보내면 카드 판을 닫는다');
  for (let i = 0; i < 50 && sent.length < 2; i++) await new Promise((res) => setTimeout(res, 20));
  const calls = sent.filter((m) => m.cmd === 'sidebar');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.action, 'say');
  const got = fs.readFileSync(log, 'utf8');
  assert.equal((got.match(/^ARGS /gm) ?? []).length, 1, 'q 는 한 번만');
  assert.match(got, /^ARGS owner say myrepo\/700\n/);
  assert.ok(!/ pr |--run|merge/.test(got.split('\n')[0]), '머지 명령은 부르지 않는다');
  assert.ok(got.includes('고쳐 주세요.\n기록 없는 달도 0원 표로 보여 주세요'), got);
  // 쓴 말이 없으면 redo 는 아무것도 보내지 않는다.
  assert.equal(await app.redo(dpBox()), null);
  fs.rmSync(dir, { recursive: true });
});

test('결정 판: 40칸 폭에서 모든 줄이 폭 안에 든다', async () => {
  const { briefLines, renderCardBox, decideKey } = await import('./cardbox.mjs');
  const { cols } = await import('../q/tui.mjs');
  const box = { ...dpBox({ ...DP_IT, base: 'stem/아주-긴-줄기-가지-이름이-여기에-온다' }), deck: { i: 0, n: 3 } };
  decideKey(box, 'g'); decideKey(box, '2');
  for (const ch of '아주 긴 말을 써서 입력 줄이 여러 줄로 접히는지 본다') decideKey(box, ch === ' ' ? 'space' : ch);
  for (const st of ['edit', 'done']) {
    if (st === 'done') decideKey(box, 'esc');
    const inner = briefLines(box, 36, { now: DP_T });
    for (const l of inner) assert.ok(cols(l) <= 36, `${cols(l)}칸 > 36: ${l}`);
    const rows = renderCardBox(box, { width: 40, height: 50, now: DP_T });
    assert.ok(rows.every((l) => cols(l) === 40));
    // 잘리지 않는다(… 는 키 줄 말고 없다).
    assert.ok(rows.slice(1, -3).every((l) => !l.includes('…')), rows.join('\n'));
  }
  const text = renderCardBox(box, { width: 40, height: 50, now: DP_T }).join('\n');
  assert.ok(text.includes('합쳐도 될까요?') && text.includes('다른 선택지') && text.includes('나중에'));
});

test('q 가 낸 글(명령 결과·자동 기록)도 화면에는 PO 말로 보인다', async () => {
  const { boardOf } = await import('./modal.mjs');
  const r = await runAction({ action: 'say', card: 'q/1', text: 'x' }, { exec: async () => ({ code: 0, stdout: 'q/1 은 일꾼이 일하는 중이다. 줄기를 나에게\n', stderr: '' }) });
  assert.equal(r.text, '사이드바 다시: q say q/1 → q/1 은 담당 에이전트가 일하는 중이다. 작업 묶음을 내 확인 필요');
  const b = boardOf([{ name: 'm', link: { state: 'live' }, snap: { queues: [], auto: [{ at: 0, queue: 'dotagents', id: '1', did: '줄기 PR 기록을 지움 · 내보낼 수 있음' }] } }]);
  const auto = b.sections.find((s) => s.label === '자동으로 한 일').lines[0];
  assert.match(auto, /dotagents\/1 작업 묶음 PR 기록을 지움 · 운영에 반영할 수 있음$/);
});

test('작업 제목·경로·사람이 쓴 글은 PO 말로 바꾸지 않는다 — 정해진 q 문구만 바뀐다', async () => {
  const { boardOf } = await import('./modal.mjs');
  const { poText } = await import('./sidebar.mjs');
  // 새 작업 「줄기 정리」: q add 결과 한 줄의 경로(제목 슬러그)가 그대로다.
  const add = await runAction({ action: 'add', queue: 'dotagents', card: '_global', text: '줄기 정리\n자세히' },
    { exec: async () => ({ code: 0, stdout: 'dotagents/421 를 할 일에 넣었다: /Users/x/.queue/dotagents/todo/421-줄기-정리.md\n', stderr: '' }) });
  assert.equal(add.text, '사이드바 새 작업: q add --queue dotagents --title "줄기 정리" → dotagents/421 를 할 일에 넣었다: /Users/x/.queue/dotagents/todo/421-줄기-정리.md');
  // 실패 메시지가 제목을 그대로 옮겨도 제목은 그대로, 정해진 말은 바뀐다.
  const fail = await runAction({ action: 'add', queue: 'dotagents', card: '_global', text: '일꾼 목록' },
    { exec: async () => ({ code: 1, stdout: '', stderr: '제목 「일꾼 목록」 이 나에게 이미 있다\n' }) });
  assert.match(fail.text, /→ 실패: 제목 「일꾼 목록」 이 내 확인 필요 이미 있다$/);
  // 카드 조작: 고른 카드의 제목을 req.title 로 받아 지킨다.
  const ok = await runAction({ action: 'ok', card: 'dotagents/7', title: '줄기 정리' },
    { exec: async () => ({ code: 0, stdout: 'dotagents/7 줄기 정리 를 끝으로 보냈다. 일꾼은 쉰다\n', stderr: '' }) });
  assert.match(ok.text, /→ dotagents\/7 줄기 정리 를 끝으로 보냈다\. 담당 에이전트는 쉰다$/);
  // 정해진 q 문구는 계속 바뀐다: 「나에게」 상태·줄기 PR·일꾼.
  assert.equal(poText('나에게 3/5 · 일꾼이 일하는 중'), '내 확인 필요 3/5 · 담당 에이전트가 일하는 중');
  // 경로·가지 이름 안의 말은 그대로다.
  assert.equal(poText('dotagents 줄기 PR 기록을 지움 · stem/줄기-정리'), 'dotagents 작업 묶음 PR 기록을 지움 · stem/줄기-정리');
  assert.equal(poText('일꾼 목록 줄기가 나에게', ['일꾼 목록']), '일꾼 목록 작업 묶음이 내 확인 필요');
  // 자동 기록: 그 카드 제목은 그대로다.
  const b = boardOf([{ name: 'm', link: { state: 'live' }, snap: { queues: [], auto: [{ at: 0, queue: 'dotagents', id: '9', title: '줄기 정리', did: '줄기 정리 를 나에게 옮김' }] } }]);
  assert.match(b.sections.find((s) => s.label === '자동으로 한 일').lines[0], /dotagents\/9 줄기 정리 를 내 확인 필요 옮김$/);
});

test('사이드바 o·m 은 고른 작업의 제목을 req.title 로 넘긴다', async () => {
  const sent = [];
  const sb = createSidebar({ machines: sbMachines(), run: async (machine, req) => { sent.push(req); return { ok: true, text: '됨' }; } });
  to040(sb);
  sb.key('o'); await sb.key('y');
  assert.equal(sent.length, 1);
  assert.ok(sent[0].title, '제목이 넘어간다');
  assert.equal(sent[0].title, '예산 초과경고·한도 저장', '제목이 없으면 짧은 제목');
});

// ---------- 대화창에서 숫자 키로 고르기 ----------
import { choicesOf, pickOf, pickKey, pickHint } from './chat.mjs';
import { chatReducer as pickReduce, initialChat as pickInit } from './bubbles.mjs';

const PICK_TEXT = `720은 PR #39 의 typecheck 가 초록이에요.
#39를 test에 머지할까요?
1 머지해요 (추천)
  → 시험 서버에 새 빌드가 배포돼요
2 지금은 두기
  → PR 은 열린 채 남아요`;
const agentSaid = (text, extra = []) => {
  let s = pickInit('_global'), seq = 0;
  const pi = (event) => { s = pickReduce(s, { seq: ++seq, ts: 1, card: '_global', src: 'pi', event }); };
  pi({ type: 'agent_start' });
  pi({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  pi({ type: 'agent_settled' });
  for (const e of extra) pi(e);
  return s;
};

test('대화 고르기: 선택지 꼴로 끝나는 답에서 2~4개를 뽑는다. 꼴이 아닌 답·펜스 안 번호 줄에서는 뽑지 않는다', () => {
  assert.deepEqual(choicesOf(PICK_TEXT), [
    { n: 1, label: '머지해요', effect: '시험 서버에 새 빌드가 배포돼요', rec: true },
    { n: 2, label: '지금은 두기', effect: 'PR 은 열린 채 남아요', rec: false }]);
  // 「1.」「1)」 꼴과 결과 줄 없는 선택지도 받는다.
  assert.deepEqual(choicesOf('어느 쪽?\n1. A안\n2) B안\n3 C안').map((c) => [c.n, c.label, c.effect]), [[1, 'A안', ''], [2, 'B안', ''], [3, 'C안', '']]);
  assert.deepEqual(choicesOf('머지했어요. main q-test 도 초록이에요.'), []);
  assert.deepEqual(choicesOf('순서예요.\n```\n1 PR 올리기\n2 머지\n```'), []);            // 펜스 안
  assert.deepEqual(choicesOf('할 일이에요.\n1 하나만'), []);                                // 1개
  assert.deepEqual(choicesOf('골라요\n1 a\n2 b\n3 c\n4 d\n5 e'), []);                        // 5개
  assert.deepEqual(choicesOf('골라요\n1 a\n3 b'), []);                                       // 번호가 이어지지 않음
  assert.deepEqual(choicesOf('1 머지해요\n2 두기\n그럼 이만.'), []);                         // 맨 끝이 아님
});

test('대화 고르기: 입력줄이 빈 채 숫자 키면 그 선택지 글을 채우고, 글이 있으면 숫자는 글자다', () => {
  const s = agentSaid(PICK_TEXT);
  assert.equal(pickOf(s).length, 2);
  assert.equal(pickKey(s, '', '1'), '1 머지해요');
  assert.equal(pickKey(s, '', '2'), '2 지금은 두기');
  assert.equal(pickKey(s, '', '3'), null);            // 없는 번호
  assert.equal(pickKey(s, '3번 카드', '1'), null);     // 글이 있으면 채우지 않는다
  assert.equal(pickKey(s, '', 'a'), null);
});

test('대화 고르기: 주인이 말을 보낸 뒤·에이전트가 도는 중·새 답 뒤에는 앞 선택지를 고를 수 없다', () => {
  const user = { type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: '잠깐' }] } };
  assert.deepEqual(pickOf(agentSaid(PICK_TEXT, [user])), []);
  assert.deepEqual(pickOf(agentSaid(PICK_TEXT, [{ type: 'agent_start' }])), []);
  const later = agentSaid(PICK_TEXT, [{ type: 'agent_start' }, { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '머지했어요.' }] } }, { type: 'agent_settled' }]);
  assert.deepEqual(pickOf(later), []);
  assert.equal(pickKey(later, '', '1'), null);
});

test('대화 고르기: 선택지가 있을 때만 안내가 「1·2 고르기」를 보이고 40칸에 든다', () => {
  const hint = pickHint(pickOf(agentSaid(PICK_TEXT)));
  assert.match(hint, /^↑↓ 나 1·2 고르기/);
  assert.ok([...hint].reduce((w, ch) => w + (ch.codePointAt(0) > 0x2e7f ? 2 : 1), 0) <= 36, hint);
  assert.equal(pickHint([]), '');
  assert.match(pickHint(choicesOf('골라요\n1 a\n2 b\n3 c\n4 d')), /^↑↓ 나 1~4 고르기/);
});

// ---------- 폰(좁은 화면·터치)에서 고르기와 결정 판 ----------
import { pickButtons, strWidth, renderChat as mobRenderChat } from './chat.mjs';

test('폰 · 대화 고르기: 채운 선택지는 다른 숫자로 바꿀 수 있고, 직접 쓴 글은 바꾸지 않는다', () => {
  const s = agentSaid(PICK_TEXT);
  assert.equal(pickKey(s, '1 머지해요', '2'), '2 지금은 두기');
  assert.equal(pickKey(s, '2 지금은 두기', '1'), '1 머지해요');
  assert.equal(pickKey(s, '1 머지해요 근데', '2'), null);
  assert.equal(pickKey(s, '다른 말', '2'), null);
});

test('폰 · 대화 고르기: 선택지마다 글이 든 단추가 나오고 폭에 든다. 직접 쓰는 중에는 단추가 없다', () => {
  const s = agentSaid(PICK_TEXT);
  assert.deepEqual(pickButtons(s, '', 40), [['1 머지해요 (추천)', '1'], ['2 지금은 두기', '2']]);
  assert.deepEqual(pickButtons(s, '1 머지해요', 40).map((b) => b[1]), ['1', '2']);   // 채운 뒤에도 바꿔 누를 수 있다
  assert.deepEqual(pickButtons(s, '직접 쓰는 중', 40), []);
  const long = agentSaid('고를까요?\n1 아주아주아주 길고 길고 길고 길고 길고 길고 긴 선택지 글이에요\n2 짧은 것');
  for (const [label] of pickButtons(long, '', 30)) assert.ok(strWidth(label) <= 26, label);
  assert.match(pickButtons(long, '', 30)[0][0], /…$/);
});

test('폰 · 대화 고르기: 좁은 폭에서 접힌 선택지 줄은 글 시작 칸에 맞춰 들여 쓴다', () => {
  const s = agentSaid('머지할까요?\n1 620 담당 에이전트에게 나눠 달라고 하기\n  → PR 을 화면별로 쪼개서 다시 올려요\n2 두기');
  const ls = mobRenderChat(s, { width: 30, color: false });
  const i = ls.findIndex((l) => l.startsWith('  1 620'));
  assert.ok(i >= 0, ls.join('\n'));
  assert.match(ls[i + 1], /^ {4}\u200b ?\S/, ls.join('\n'));            // 「1 」 아래가 아니라 글 아래
  const j = ls.findIndex((l) => l.startsWith('    → PR'));
  assert.match(ls[j + 1], /^ {6}\u200b ?\S/, ls.join('\n'));            // 「→ 」 뒤 글 아래
  for (const l of ls) assert.ok(strWidth(l.replace(/\u200b/g, '')) <= 30, l);
  // 선택지가 아닌 보통 줄은 지금처럼 접는다.
  const plainLs = mobRenderChat(agentSaid('가나다라마바사 아자차카타파하 가나다라마바사 아자차카타파하'), { width: 20, color: false });
  assert.match(plainLs[1], /^ {2}\u200b/);
});

test('폰 · 결정 판: 답 줄을 누르면 그 숫자 키와 같다. 묻는 말·볼 것 줄은 눌러도 아무 일이 없다', async () => {
  const { briefLines, decideState, decideTap } = await import('./cardbox.mjs');
  const box = { ...dpBox(), deck: { i: 0, n: 2 } };
  const ls = briefLines(box, 36, { now: DP_T }), d = decideState(box);
  const row = (key) => d.rows.find((r) => r.key === key);
  assert.ok(ls[row('1').from].startsWith('❯ 내보내기'), ls.join('\n'));
  assert.equal(decideTap(box, row('1').from), 'go');
  assert.equal(decideTap(box, row('3').from), 'skip');
  assert.equal(decideTap(box, 0), false);                                        // 제목
  assert.equal(decideTap(box, ls.indexOf('운영에 내보낼까요?')), false);          // 묻는 말
  assert.equal(decideTap(box, ls.findIndex((l) => l.startsWith(' · PR #42'))), false);   // 볼 것
  assert.equal(decideTap(box, row('g').from), true); assert.equal(d.open, true);  // 담당 에이전트가 정한 것 펴기
  assert.equal(decideTap(box, row('2').from), true); assert.equal(d.editing, true);
  briefLines(box, 36, { now: DP_T });
  assert.equal(decideTap(box, row('1').from), false, '쓰는 중에는 다른 답을 눌러도 나가지 않는다');
});

test('폰 · 결정 판: 화면이 낮아도 쓰는 줄이 보이고, 넘치면 내려 보라고 알린다. 커서 자리를 낸다', async () => {
  const { renderCardBox, decideKey } = await import('./cardbox.mjs');
  const box = dpBox();
  decideKey(box, 'g');
  const first = renderCardBox(box, { width: 40, height: 10, now: DP_T });
  assert.equal(box.over, true);
  assert.ok(first.some((l) => /줄 더 · j 나 ▼ 로 내려요/.test(l)), first.join('\n'));
  assert.equal(box.caret, null);
  decideKey(box, '2');                                                    // 고쳐 달라고 하기. 쓰는 줄은 첫 화면 밖이다.
  for (const ch of '빈 달') decideKey(box, { name: ch, text: ch });
  const ls = renderCardBox(box, { width: 40, height: 10, now: DP_T });
  const note = ls.findIndex((l) => l.includes('❯ 빈 달▏'));
  assert.ok(note > 0 && note < ls.length - 3, ls.join('\n'));
  assert.equal(ls.length, 10);
  // 커서: 상자 줄 번호(0 이 위 테두리)와 칸(0 이 왼쪽 테두리). 「▏」 자리다.
  assert.equal(box.caret.row, note);
  assert.equal(strWidth(ls[note].slice(0, ls[note].indexOf('▏'))), box.caret.col);
  // 넉넉한 높이면 넘치지 않는다.
  const tall = dpBox(); renderCardBox(tall, { width: 72, height: 40, now: DP_T });
  assert.equal(tall.over, false);
});

// ---------- 「정할 것」 메뉴: 내 확인이 필요한 작업만 한 장씩 ----------
import { decideList, DECIDE } from './decide.mjs';

const DM_T = 1_800_000_000_000;
const dmMachines = () => [
  { name: LOCAL, link: { state: 'live', at: DM_T }, snap: { queues: [
    { name: 'web', items: [
      { id: '030', state: 'inbox', kind: 'result', title: '영수증 사진 버튼', pr: 'https://github.com/o/r/pull/12', at: DM_T - 60e3, mtime: DM_T - 60e3, result_hash: 'h30' },
      { id: '010', state: 'inbox', kind: 'result', title: '오래된 결과', at: DM_T - 9 * 3600e3, mtime: DM_T - 9 * 3600e3, result_hash: 'h10' },
      { id: '020', state: 'inbox', kind: 'question', title: '방식을 묻는다', at: DM_T - 30e3, mtime: DM_T - 30e3, questions: [{ label: '방식', prompt: '어느 쪽?', options: [{ key: 'A', label: '가' }, { key: 'B', label: '나' }] }] },
      { id: '040', state: 'inbox', kind: 'result', title: 'CI 도는 중', ci: { state: 'pending', since: DM_T } },
      { id: '050', state: 'todo', running: true, title: '진행 중' },
      { id: '060', state: 'done', title: '끝' }] }] } },
];
const dmCards = (ms, o) => decideList(ms, o).map((x) => x.card);

test('정할 것: 내 차례 카드만 모은다. 질문이 먼저, 결과는 오래 기다린 순서다. 「나중에」는 맨 뒤로 간다', () => {
  assert.deepEqual(dmCards(dmMachines()), ['web/020', 'web/010', 'web/030']);          // CI 도는 040·진행 중 050·끝 060 은 없다
  assert.deepEqual(dmCards(dmMachines(), { skipped: [`${LOCAL}|web/020`] }), ['web/010', 'web/030', 'web/020']);
  assert.deepEqual(dmCards([]), []);
});

test('정할 것: 러너가 이어 갈 카드(q ls runner_next: resume·merge)는 기다림 점이고 정할 것에 안 뜬다. 없으면 주인 차례다 (dotagents/460)', async () => {
  const { dotOf } = await import('./sidebar.mjs');
  const res = { id: '500', state: 'inbox', kind: 'result', top: '답', title: '그림', pr: 'https://github.com/o/r/pull/2358', result_hash: 'h', talking: false, queued: 0 };
  assert.equal(dotOf(res), 'me');
  assert.equal(dotOf({ ...res, runner_next: 'resume' }), 'wait');
  assert.equal(dotOf({ ...res, runner_next: 'merge' }), 'wait');
  assert.equal(dotOf({ ...res, runner_next: null }), 'me', 'Q_AUTO=0·모델 없음·두 번째 멈춤은 q 가 null 을 낸다');
  const ms = dmMachines();
  ms[0].snap.queues[0].items.push({ ...res, at: DM_T - 10 * 3600e3, runner_next: 'resume' }, { ...res, id: '510', at: DM_T - 10 * 3600e3, runner_next: 'merge' });
  assert.deepEqual(dmCards(ms), ['web/020', 'web/010', 'web/030'], '러너가 이어 갈 500·510 은 없다');
  ms[0].snap.queues[0].items.at(-2).runner_next = null;
  assert.deepEqual(dmCards(ms), ['web/020', 'web/500', 'web/010', 'web/030']);
});

test('정할 것: 목록 맨 위 상태 줄이 「내 차례 N.」이고 처음부터 골라져 있다. Enter 는 정할 것을 연다', () => {
  const opened = [];
  const sb = createSidebar({ machines: dmMachines(), decide: true, onOpen: (x) => opened.push(x), now: () => DM_T });
  const ls = sb.render({ width: 40 });
  assert.equal(ls[0], '▌내 차례 3. 일꾼 1명이 일하는 중.       ');
  assert.equal(ls[2].trim(), '# 내 차례');
  assert.equal(sb.selected.kind, 'decide');
  assert.deepEqual(sb.key('enter'), { decide: true });
  assert.deepEqual(opened, [{ machine: null, card: DECIDE }]);
  sb.key('j'); assert.equal(sb.selected.kind, 'card');
  sb.key('k'); assert.equal(sb.selected.kind, 'decide');
  // 새 큐 읽기 뒤에도 그 줄에 남는다.
  const none = [{ name: LOCAL, link: { state: 'live', at: DM_T }, snap: { queues: [{ name: 'web', items: [{ id: '050', state: 'todo', running: true, title: '진행 중' }] }] } }];
  sb.update(none);
  assert.equal(sb.selected.kind, 'decide');
  assert.equal(sb.render({ width: 40 })[0].trimEnd(), '▌내 차례 없음. 일꾼 1명이 일하는 중.');
  // decide 를 주지 않으면 상태 줄 없이 묶음부터다.
  assert.equal(createSidebar({ machines: dmMachines(), now: () => DM_T }).render({ width: 34 })[0].trim(), '# 내 차례');
  assert.equal(createSidebar({ machines: dmMachines(), now: () => DM_T }).selected.kind, 'card');   // 머리줄이 아니라 첫 카드에 선다
});

const dmApp = () => {
  let feed = null; const writes = [];
  const app = createApp({ machineNames: [], now: () => DM_T, transports: { [LOCAL]: (onLine) => { feed = onLine; return { write: (x) => writes.push(JSON.parse(x)), close() {} }; } } });
  app.start();
  const snap = (ms) => feed(JSON.stringify({ type: 'event', event: 'snapshot', snap: ms[0].snap }));
  return { app, writes, snap };
};

test('정할 것: 들어가면 한 장씩 뜬다. n 다음 · p 이전 · s 나중에. 「나중에」는 큐 명령을 보내지 않는다', () => {
  const { app, writes, snap } = dmApp();
  snap(dmMachines());
  assert.equal(app.decideCount(), 3);
  app.openDecide();
  assert.deepEqual([app.modal.card.card, app.modal.card.deck], ['web/020', { i: 0, n: 3 }]);
  assert.equal(app.sidebar.selected.card, 'web/020');                       // 목록도 그 카드에 선다(m·o·a 가 그 카드에 간다)
  app.decideStep(1); assert.equal(app.modal.card.card, 'web/010');
  app.decideStep(-1); assert.equal(app.modal.card.card, 'web/020');
  const sent = writes.filter((w) => w.type === 'cmd').length;
  app.decideSkip();                                                          // 020 을 맨 뒤로
  assert.deepEqual([app.modal.card.card, app.modal.card.deck], ['web/010', { i: 0, n: 3 }]);
  app.decideStep(-1); assert.equal(app.modal.card.card, 'web/020');          // 맨 뒤에 있다
  assert.equal(writes.filter((w) => w.type === 'cmd').length, sent);
  // 상자 머리가 「정할 것 3 / 3」이다.
  assert.match(app.modal.render({ width: 40, height: 20 }).split('\n')[0], /정할 것 3 \/ 3/);
  // Esc 로 닫으면 묶음에서 나온다.
  app.modalKey('escape');
  assert.equal(app.modal.isOpen, false);
  assert.equal(app.decideResume(true), false);
});

test('정할 것: 한 장을 처리하면 다음 장이 뜨고, 마지막 장 뒤에는 「정할 것」 줄로 돌아와 빈 상태를 알린다', () => {
  const { app, snap } = dmApp();
  const ms = dmMachines();
  snap(ms);
  app.openDecide();
  // 반영·확인·답은 판을 닫고 목록의 확인/입력으로 간다. 끝나면 다음 장이다.
  app.decideHold(); app.modal.close();
  assert.equal(app.decideResume(true), true);
  assert.equal(app.modal.card.card, 'web/010');
  assert.equal(app.decideCount(), 2);                                        // 처리한 020 은 큐가 바뀌기 전에도 빠진다
  // 상태 줄은 목록의 「# 내 차례」와 같은 수를 센다(처리한 장도 큐가 바뀔 때까지 목록에 남는다).
  const mineRows = app.sidebar.rows.filter((r) => r.kind === 'card' && r.group === 'me').length;
  assert.match(app.sidebar.render({ width: 60 })[0], new RegExp(`내 차례 ${mineRows}\\.`));
  // 취소했으면 같은 장을 다시 연다.
  app.decideHold(); app.modal.close();
  app.decideResume(false);
  assert.deepEqual([app.modal.card.card, app.modal.card.deck], ['web/010', { i: 0, n: 2 }]);
  // 큐가 바뀌어 지금 장이 사라지면(다른 데서 처리) 다음 장으로 넘어간다.
  ms[0].snap.queues[0].items = ms[0].snap.queues[0].items.filter((it) => !['010', '020'].includes(it.id));
  snap(ms);
  assert.deepEqual([app.modal.card.card, app.modal.card.deck], ['web/030', { i: 0, n: 1 }]);
  // 마지막 장을 처리하면 판이 닫히고 「정할 것」 줄에 선다.
  app.decideHold(); app.modal.close(); app.decideResume(true);
  assert.equal(app.modal.isOpen, false);
  assert.equal(app.sidebar.selected.kind, 'decide');
  assert.equal(app.sidebar.status, '');                                         // 맨 아래 상태 줄은 없다. 맨 위 줄이 말한다
  assert.match(app.sidebar.render({ width: 40 })[0], /내 차례 없음\. 일꾼 1명이 일하는 중\./);
  // 같은 결과가 그대로면 다시 세지 않고, 새 결과가 오면 다시 센다.
  assert.equal(app.decideCount(), 0);
  ms[0].snap.queues[0].items.find((it) => it.id === '030').result_hash = 'h30-2';
  snap(ms);
  assert.equal(app.decideCount(), 1);
});

test('정할 것: 정할 것이 없을 때 들어가면 판을 열지 않고 빈 상태를 알린다. 40칸에 든다', () => {
  const { app, snap } = dmApp();
  snap([{ name: LOCAL, snap: { queues: [{ name: 'web', items: [{ id: '050', state: 'todo', running: true, title: '진행 중' }, { id: '060', state: 'done', title: '끝', mtime: DM_T - 3600e3 }] }] } }]);
  assert.equal(app.openDecide(), null);
  assert.equal(app.modal.isOpen, false);
  assert.equal(app.sidebar.status, '');
  assert.match(app.sidebar.render({ width: 40 })[0], /^▌내 차례 없음\. 일꾼 1명이 일하는 중\./);
  assert.ok(app.sidebar.render({ width: 40 }).every((l) => cols(l) === 40));
  const { app: a2, snap: s2 } = dmApp();
  s2(dmMachines()); a2.openDecide();
  for (const l of a2.modal.render({ width: 39, height: 20 }).split('\n')) assert.ok(strWidth(l) <= 39, l);
});

test('결정 판: 첫 번째 답의 확인 줄은 판에서 물은 말 그대로다. 보내는 명령에는 그 말이 실리지 않는다', async () => {
  const sent = [];
  const sb = createSidebar({ machines: sbMachines(), run: async (machine, req) => { sent.push(req); return { ok: true, text: '됨' }; } });
  to040(sb);
  sb.confirmAs('안 먹는다'); sb.key('m'); sb.confirmAs('운영에 내보낼까요?');
  assert.match(sb.render({ width: 60 }).at(-1), /^040 운영에 내보낼까요\?  한다 · ❯안 한다/);
  await sb.key('y');
  assert.deepEqual(Object.keys(sent[0]).includes('ask'), false);
  assert.equal(sent[0].action, 'merge');
  sb.key('o');
  assert.match(sb.render({ width: 60 }).at(-1), /^040 확인할까요\?  한다 · ❯안 한다/);
});

// ---------- 방향키와 Enter 로 고르기 ----------
test('방향키: 결정 판은 첫 답에 서 있고 ↑↓ 로 옮겨 Enter 로 고른다. 선 줄에 「❯」가 붙는다', async () => {
  const { briefLines, decideKey, decideState } = await import('./cardbox.mjs');
  const box = { ...dpBox(), deck: { i: 0, n: 2 } };
  const at = () => briefLines(box, 72, { now: DP_T }).filter((l) => l.startsWith('❯ '));
  assert.deepEqual(at(), ['❯ 내보내기          바로 나가요']);
  assert.equal(decideKey(box, 'enter'), 'go');                                // 첫 답: 내보내기(확인을 한 번 더 거친다)
  assert.equal(decideKey(box, 'down'), true); assert.deepEqual(at(), ['❯ 고쳐 달라고 하기  적어서 보내요']);
  assert.equal(decideKey(box, 'down'), true); assert.deepEqual(at(), ['❯ 나중에            뒤로 미뤄요']);
  assert.equal(decideKey(box, 'enter'), 'skip');
  decideKey(box, 'down'); assert.deepEqual(at(), ['❯ ▸ 담당 에이전트가 정한 것 2개']);
  assert.equal(decideKey(box, 'enter'), true); assert.equal(decideState(box).open, true);   // 펴기
  decideKey(box, 'down'); assert.equal(decideState(box).cur, 3, '맨 아래에서 더 내려가지 않는다');
  decideKey(box, 'up'); decideKey(box, 'up');
  assert.equal(decideKey(box, 'enter'), true); assert.equal(decideState(box).editing, true);   // 고쳐 달라고 하기 → 쓰기
  // 쓰는 중에는 ↑↓ 가 답을 옮기지 않는다.
  decideKey(box, 'up'); assert.equal(decideState(box).cur, 1);
  // 다른 답 줄은 두 칸 들여 쓴다(줄 머리가 맞는다).
  assert.ok(briefLines(dpBox(), 72, { now: DP_T }).includes('  고쳐 달라고 하기  적어서 보내요'));
});

test('방향키: 질문 카드는 추천 답에 서 있고 ↑↓·Enter 로 고른다. 「직접 쓰기」와 묶음의 「나중에」도 줄이다', async () => {
  const { briefLines, decideKey, decideTap, decideState } = await import('./cardbox.mjs');
  const it = { ...DP_Q, questions: [{ label: '말투', prompt: '어느 말투로 쓸까?', options: [{ key: 'A', label: '부드럽게' }, { key: 'B', label: '짧게', rec: true }] }] };
  const box = { ...dpBox(it, DP_Q_BODY), deck: { i: 0, n: 2 } };
  const ls = () => briefLines(box, 72, { now: DP_T });
  assert.ok(ls().includes('❯ B  짧게       추천'), ls().join('\n'));
  assert.ok(ls().includes('  A  부드럽게') && ls().includes('     직접 쓰기  답을 내가 적어요') && ls().includes('     나중에     뒤로 미뤄요'), ls().join('\n'));
  assert.equal(decideKey(box, 'enter'), 'key:B');
  decideKey(box, 'up'); assert.equal(decideKey(box, 'enter'), 'key:A');
  decideKey(box, 'down'); decideKey(box, 'down'); assert.equal(decideKey(box, 'enter'), 'key:a');
  decideKey(box, 'down'); assert.equal(decideKey(box, 'enter'), 'key:s');
  // 글자 키는 지금처럼 앱이 받는다.
  assert.equal(decideKey(box, 'A'), false);
  // 묶음 밖에서는 「나중에」가 없다.
  assert.ok(!briefLines(dpBox(it, DP_Q_BODY), 72, { now: DP_T }).some((l) => l.includes('나중에')));
  // 폰: 답 줄을 누르면 그 줄에 서고 그 답이다.
  const d = decideState(box), row = d.rows.find((r) => r.key === 'A');
  assert.equal(decideTap(box, row.from), 'key:A'); assert.equal(d.cur, 0);
});

test('방향키: 확인 줄은 「안 한다」에 서 있다. ←→ 로 옮겨 Enter 로 정한다. y·n 도 먹는다', async () => {
  const sent = [];
  const mk = () => { const sb = createSidebar({ machines: sbMachines(), run: async (m, req) => { sent.push(req); return { ok: true, text: '됨' }; } }); to040(sb); return sb; };
  let sb = mk(); sb.key('m');
  assert.match(sb.render({ width: 60 }).at(-1), /^040 반영할까요\?  한다 · ❯안 한다/);
  sb.key('enter');                                                             // 서 있는 곳이 「안 한다」
  assert.equal(sb.mode, 'list'); assert.equal(sent.length, 0); assert.equal(sb.status, '취소했어요');
  sb = mk(); sb.key('m'); sb.key('left');
  assert.match(sb.render({ width: 60 }).at(-1), /❯한다 · 안 한다/);
  await sb.key('enter');
  assert.equal(sent.length, 1); assert.equal(sent[0].action, 'merge');
  sb = mk(); sb.key('o'); sb.key('right'); sb.key('right');                    // 오른쪽 끝은 「안 한다」
  sb.key('enter'); assert.equal(sent.length, 1);
  sb = mk(); sb.key('o'); await sb.key('y'); assert.equal(sent.length, 2);
  // 좁은 목록(32칸)에서도 서 있는 답이 보인다.
  sb = mk(); sb.key('m'); sb.confirmAs('운영에 내보낼까요?');
  const foot = sb.render({ width: 32 }).at(-1);
  assert.ok(foot.includes('❯안 한다') && strWidth(foot) <= 32, foot);
});

test('방향키: 대화에서 고를 것이 있으면 ↑↓ 가 선택지를 차례로 채운다. 직접 쓰는 중에는 안 먹는다', async () => {
  const { pickCycle } = await import('./chat.mjs');
  const s = agentSaid(PICK_TEXT);
  assert.equal(pickCycle(s, '', 1), '1 머지해요');
  assert.equal(pickCycle(s, '1 머지해요', 1), '2 지금은 두기');
  assert.equal(pickCycle(s, '2 지금은 두기', 1), '2 지금은 두기');
  assert.equal(pickCycle(s, '2 지금은 두기', -1), '1 머지해요');
  assert.equal(pickCycle(s, '', -1), '2 지금은 두기');
  assert.equal(pickCycle(s, '직접 쓰는 중', 1), null);
  assert.equal(pickCycle(agentSaid('그냥 답'), '', 1), null);
});

// ---------- 묻는 까닭 그림: 물음 위에 지금 어디인지와 고르면 어디로 가는지 ----------
test('까닭 그림: 결과 카드는 물음 위에 「만듦 ─ 시험 ─ 내 확인 ┄ 운영」 길을 그리고, 선 답에 따라 가리키는 곳이 바뀐다', async () => {
  const { briefLines, decideKey, whyArt } = await import('./cardbox.mjs');
  const { cols } = await import('../q/tui.mjs');
  const box = { ...dpBox(), deck: { i: 0, n: 2 } };
  const art = () => whyArt(box, 36);
  let a = art();
  assert.deepEqual(a, [
    '앞 단계가 끝나서 내 차례예요',
    '✓ 만듦 ─ ✓ 시험 ─ ● 확인 ▶ ● 운영',
    '       정하면 바로 나가요 ─╯']);
  assert.equal(cols(a[2]) - 1, cols('✓ 만듦 ─ ✓ 시험 ─ ● 확인 ▶ '), '꺾쇠가 「운영」 점 바로 아래다');
  // 물음 바로 위에 온다.
  const ls = briefLines(box, 36, { now: DP_T });
  assert.equal(ls.indexOf('운영에 내보낼까요?'), ls.indexOf(a[2]) + 2, ls.join('\n'));   // 그림 · 빈 줄 · 물음
  decideKey(box, 'down'); a = art();                                           // 고쳐 달라고 하기 → 만듦으로 돌아간다
  assert.deepEqual(a.slice(1), ['● 만듦 ─ ✓ 시험 ─ ● 확인 ┄ ○ 운영', '╰─ 담당 에이전트가 다시 만들어요']);
  decideKey(box, 'down'); a = art();                                           // 나중에 → 내 확인에 머문다
  assert.deepEqual(a.slice(1), ['✓ 만듦 ─ ✓ 시험 ─ ● 확인 ┄ ○ 운영', '                  ╰─ 여기서 기다려요']);
  assert.equal(a[2].indexOf('╰'), cols('✓ 만듦 ─ ✓ 시험 ─ '), '꺾쇠가 「내 확인」 점 바로 아래다');
  decideKey(box, 'down'); a = art();                                           // 담당 에이전트가 정한 것
  assert.equal(a[2], '╰─ 만들면서 혼자 정한 것 2개');
  for (const l of [...art(), ...briefLines(box, 36, { now: DP_T })]) assert.ok(cols(l) <= 36, l);
  // 시험이 아직 안 읽혔거나 실패면 그 점이 다르다. 운영에 바로 안 나가면 끝 점이 「합침」, PR 이 없으면 「끝」이다.
  assert.match(whyArt(dpBox({ ...DP_IT, ci: { state: 'failure', total: 2 } }), 36)[1], /✗ 시험/);
  assert.match(whyArt(dpBox({ ...DP_IT, ci: null }), 36)[1], /○ 시험/);
  assert.match(whyArt(dpBox({ ...DP_IT, base: 'stem/x' }), 36)[1], /▶ ● 합침$/);
  assert.match(whyArt(dpBox({ ...DP_IT, base: 'stem/x' }), 36)[2], /정하면 합쳐요 ─╯$/);
  assert.match(whyArt(dpBox({ ...DP_IT, pr: null }), 36)[1], /▶ ● 끝$/);
  // 폭이 모자라면 그림을 빼고 까닭 한 줄만 남긴다.
  assert.deepEqual(whyArt(dpBox(), 30), ['앞 단계가 끝나서 내 차례예요']);
});

test('까닭 그림: 질문 카드는 「만드는 중 ─ 물음 ┄ 이어서」 길이고, 답을 고르면 이어서 가고 나중에는 멈춰 있다', async () => {
  const { briefLines, decideKey, whyArt } = await import('./cardbox.mjs');
  const { cols } = await import('../q/tui.mjs');
  const box = { ...dpBox(DP_Q, DP_Q_BODY), deck: { i: 0, n: 2 } };
  assert.deepEqual(whyArt(box, 36), [
    '담당 에이전트가 멈추고 기다려요',
    '● 만드는 중 ─ ● 물음 ▶ ● 이어 감',
    '  이 답으로 이어 가요 ─╯']);
  const ls = briefLines(box, 36, { now: DP_T });
  assert.equal(ls.findIndex((l) => l.startsWith('점검 스크립트 둘을')), ls.indexOf('  이 답으로 이어 가요 ─╯') + 2, ls.join('\n'));
  decideKey(box, 'down'); decideKey(box, 'down');                              // 직접 쓰기
  assert.equal(whyArt(box, 36)[2], '  쓴 답으로 이어 가요 ─╯');
  decideKey(box, 'down');                                                      // 나중에
  assert.deepEqual(whyArt(box, 36).slice(1), ['● 만드는 중 ─ ● 물음 ┄ ○ 이어 감', '              ╰─ 계속 멈춰 있어요']);
  for (const l of briefLines(box, 36, { now: DP_T })) assert.ok(cols(l) <= 36, l);
  // 끝난 카드·진행 중 카드에는 그림이 없다.
  assert.deepEqual(whyArt(dpBox({ ...DP_IT, state: 'done' }), 36), []);
});

test('질문 카드: 답을 고르면 바로 보낸다(입력줄을 거치지 않는다). 질문이 여럿이면 지금처럼 입력줄에 채운다', async () => {
  const { sendsNow, pickText } = await import('./cardbox.mjs');
  const sent = [];
  const machines = [{ name: LOCAL, link: { state: 'live' }, snap: { queues: [{ name: 'web', items: [{ ...DP_Q, id: '720' }] }] } }];
  const sb = createSidebar({ machines, run: async (m, req) => { sent.push(req); return { ok: true, text: '됨' }; } });
  sb.key('j'); sb.key('j');
  assert.equal(sb.selected.card, 'web/720');
  const r = await sb.answerNow(pickText(DP_Q, 'A'));
  assert.equal(r.ok, true);
  assert.equal(sb.mode, 'list');
  assert.deepEqual(sent.map((x) => [x.action, x.card, x.text]), [['answer', 'web/720', '- 점검 결과: A · 돌렸다']]);
  // 빈 답은 보내지 않는다.
  assert.equal(await sb.answerNow('  '), null); assert.equal(sent.length, 1);
  // 질문 하나짜리만 바로 보낸다.
  assert.equal(sendsNow(DP_Q), true);
  assert.equal(sendsNow({ ...DP_Q, questions: [DP_Q.questions[0], { label: '둘째', prompt: '또?', options: [{ key: 'A', label: 'x' }] }] }), false);
});

test('까닭 그림·답 줄: 폰 40칸 화면(상자 안 35칸)에서 그림이 빠지지 않고 답 줄이 한 줄에 든다', async () => {
  const { briefLines, whyArt } = await import('./cardbox.mjs');
  const { cols } = await import('../q/tui.mjs');
  assert.equal(whyArt({ ...dpBox(), deck: { i: 0, n: 2 } }, 35).length, 3);
  assert.equal(whyArt({ ...dpBox(DP_Q, DP_Q_BODY), deck: { i: 0, n: 2 } }, 35).length, 3);
  const ls = briefLines({ ...dpBox(), deck: { i: 0, n: 2 } }, 35, { now: DP_T });
  const i = ls.indexOf('운영에 내보낼까요?');
  assert.deepEqual(ls.slice(i + 1, i + 4), ['❯ 내보내기          바로 나가요', '  고쳐 달라고 하기  적어서 보내요', '  나중에            뒤로 미뤄요']);
  for (const l of ls) assert.ok(cols(l) <= 35, l);
});

test('대화의 기록 줄(내가 누른 것): 왼쪽 여백 없이 「· 」로 시작하고, 접힌 줄에는 점을 다시 찍지 않는다. q 명령은 보이지 않는다', () => {
  let s = initialChat('demo/010');
  s = chatReducer(s, { seq: 1, ts: 1, card: 'demo/010', src: 'q2', event: { type: 'q2.sidebar', action: 'merge', cmd: 'q pr demo/010 --run', code: 0, text: '사이드바 반영: q pr demo/010 --run → demo/010 을 머지했고 끝으로 보냈어요 아주 긴 결과 한 줄이 여기에 이어진다' } });
  s = chatReducer(s, { seq: 2, ts: 2, card: 'demo/010', src: 'q2', event: { type: 'q2.sidebar', action: 'say', cmd: 'q say demo/010', code: 0, text: '사이드바 다시: q say demo/010 → 보냈어요' } });
  const ls = renderChat(s, { width: 40, color: false });
  assert.equal(ls[0], '· 내보내기 → demo/010 을 머지했고 끝으로');
  assert.match(ls[1], /^ {2}\u200b/);                                   // 접힌 줄은 글 아래로 들여 쓴다
  assert.ok(ls.includes('· 고쳐 달라고 하기 → 보냈어요'), ls.join('\n'));
  assert.ok(!ls.some((l) => /사이드바|q pr|q say/.test(l)), ls.join('\n'));
  assert.equal(ls.filter((l) => l.startsWith('·')).length, 2);
});

test('폰 · 단추 줄: 선택지 단추는 다른 단추와 한 줄에 섞이지 않는다', async () => {
  const { barLines } = await import('./chat.mjs');
  const run = () => {};
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const items = [['1 q2 가 둘러봐요 (추천)', run], ['2 제가 직접 봐요', run], ['\n'], ['‹ 목록', run], ['현황', run], ['줄바꿈', run], ['보내기', run]];
  const { lines, hits } = barLines(items, 40);
  const text = lines.map(strip);
  assert.deepEqual(text, ['  1 q2 가 둘러봐요 (추천) ', '  2 제가 직접 봐요 ', '  ‹ 목록   현황   줄바꿈   보내기 ']);
  assert.equal(hits.length, 6);                                   // 줄 나눔 표시는 단추가 아니다
  assert.deepEqual(hits.map((h) => h.row), [0, 1, 2, 2, 2, 2]);
  // 선택지가 없으면 지금과 같다.
  assert.deepEqual(barLines(items.slice(3), 40).lines.map(strip), ['  ‹ 목록   현황   줄바꿈   보내기 ']);
});

test('q2d: chief 가 턴 중(agent_start)이면 사고 소식을 쌓고 agent_settled 뒤 한 번에 넣는다. 다시 뜨면 넘긴 줄을 또 넣지 않는다', async () => {
  const f = fakePi();
  const logPath = path.join(f.dir, '.events.jsonl');
  const rig = () => q2dRig(f, { morning: false, feedOpts: { logPath, tailMs: 1e9 } });
  const { q } = rig();
  await q.start(); await until(() => q.agent.pid);
  await q.feed.tick({ force: true });
  const news = () => readEvents(f.events).filter((r) => r.event.type === 'q2.news');
  q.agent.send({ type: 'agent_start' });
  await until(() => piRecs(f.events).some((r) => r.event.type === 'agent_start'));
  fs.appendFileSync(logPath, JSON.stringify({ at: new Date().toISOString(), who: 'runner', q: 'dotagents', id: '350', kind: 'ci', to: 'failure', head: 'abc1234' }) + '\n');
  await q.feed.tick();
  assert.deepEqual(news(), [], '턴 중에는 넣지 않는다');
  q.agent.send({ type: 'agent_settled' });
  await until(() => news().length === 1);
  assert.deepEqual(news()[0].event.seqs, [1]);
  assert.equal(news()[0].card, 'dotagents/350');
  await q.stop();
  const { q: again } = rig();
  await again.start(); await until(() => again.agent.pid);
  await again.feed.tick({ force: true });
  assert.equal(news().length, 1);
  await again.stop();
  fs.rmSync(f.dir, { recursive: true });
});

test('feed: 잠깐 주인 차례였다가 1틱 안에 풀리는 카드는 깨우지 않는다. settleMs 넘게 이어지면 한 번 깨운다', async () => {
  let t = 1_000_000;
  const free = sampleWith('630', { chief_asked: false, check: null });
  const r = feedRig({ settleMs: 90_000, now: () => t });
  const f = r.make(); await f.start();
  // 러너가 확인함을 쓰고 머지하기 전 10초: 주인 차례였다가 기다림으로 돌아간다
  r.setSnap(free); await f.tick({ force: true });
  t += 10_000; r.setSnap(SAMPLE); await f.tick({ force: true });
  t += 120_000; await f.tick({ force: true });
  assert.deepEqual(r.sent, []);
  // 이번에는 이어진다
  r.setSnap(free); await f.tick({ force: true });
  t += 60_000; await f.tick({ force: true });
  assert.deepEqual(r.sent, [], '90초가 안 됐다');
  t += 31_000; await f.tick();
  assert.equal(r.sent.length, 1, '기다리던 카드는 주기를 기다리지 않고 다시 읽어 깨운다');
  assert.match(r.sent[0].text, /myrepo\/630 주인 차례/);
  t += 300_000; await f.tick({ force: true });
  assert.equal(r.sent.length, 1);
  f.stop(); fs.rmSync(r.dir, { recursive: true });
});

test('폰 · 세로 단추: 같은 폭으로 쌓고 오른쪽 끝에서 한 칸 띄운다. gap 은 사이 빈 줄, box 는 3줄 테두리이고 세 줄 모두 누를 수 있다', async () => {
  const { sideColumn, strWidth } = await import('./chat.mjs');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const ran = [];
  const items = ['‹ 목록', '작업 보기', '줄바꿈', '보내기'].map((l) => [l, () => ran.push(l)]);
  const col = sideColumn(items);
  assert.deepEqual(col.cells.map(strip), ['  ‹ 목록     ', '  작업 보기  ', '  줄바꿈     ', '  보내기     ']);
  assert.ok(col.cells.every((c) => strWidth(strip(c)) === col.width), '칸마다 폭이 같다');
  assert.deepEqual(col.hits.map((h) => h.row), [0, 1, 2, 3]);
  col.hits[3].run();
  assert.deepEqual(ran, ['보내기']);
  const spaced = sideColumn([...items.slice(0, 2), ['\n'], ...items.slice(2)], { gap: true });
  assert.deepEqual(spaced.hits.map((h) => h.row), [0, 2, 4, 6], '줄 나눔 표시는 단추가 아니다');
  const boxed = sideColumn(items.slice(0, 2), { box: true, gap: true });
  assert.deepEqual(boxed.cells.map(strip), [' ╭───────────╮ ', ' │ ‹ 목록    │ ', ' ╰───────────╯ ', ' '.repeat(15), ' ╭───────────╮ ', ' │ 작업 보기 │ ', ' ╰───────────╯ ']);
  assert.ok(boxed.cells.every((c) => strWidth(strip(c)) === boxed.width));
  assert.deepEqual(boxed.hits.map((h) => h.row), [0, 1, 2, 4, 5, 6]);
  boxed.hits[5].run();
  assert.deepEqual(ran, ['보내기', '작업 보기']);
  assert.deepEqual(sideColumn([]), { width: 0, cells: [], hits: [] });
});

test('내보내기(m): draft PR 이면 올린 뒤 같은 누름에서 머지까지 한다 — 다시 정할 것에 올라오지 않는다', async () => {
  const calls = [], outs = ['dotagents/470 PR 올림: https://github.com/o/r/pull/165\n', 'dotagents/470 머지함 (squash): https://github.com/o/r/pull/165\n'];
  const r = await runAction({ action: 'merge', card: 'dotagents/470' },
    { exec: async (args) => { calls.push(args.join(' ')); return { code: 0, stdout: outs[calls.length - 1], stderr: '' }; } });
  assert.deepEqual(calls, ['pr dotagents/470 --run', 'pr dotagents/470 --run']);
  assert.equal(r.ok, true);
  assert.match(r.text, /머지함 \(squash\)/);
  // 올린 뒤 머지가 막히면 실패로 알린다(올린 것은 남는다).
  calls.length = 0;
  const f = await runAction({ action: 'merge', card: 'dotagents/470' },
    { exec: async (args) => { calls.push(args.join(' ')); return calls.length === 1 ? { code: 0, stdout: outs[0], stderr: '' } : { code: 1, stdout: '', stderr: 'q: 할 일이 없다: CI 가 아직이다\n' }; } });
  assert.equal(calls.length, 2);
  assert.equal(f.ok, false);
  assert.match(f.text, /실패: q: 할 일이 없다/);
  // 이미 머지할 수 있는 PR 은 한 번만 부른다.
  calls.length = 0;
  await runAction({ action: 'merge', card: 'dotagents/470' }, { exec: async (args) => { calls.push(args.join(' ')); return { code: 0, stdout: outs[1], stderr: '' }; } });
  assert.equal(calls.length, 1);
});

// 한글 자판에서 누른 목록 키: 낱자(ㅓ)와 조합된 글자(어)를 영문 키로 돌린다.
test('keysOfHangul: 두벌식 낱자·음절을 누른 영문 키로 돌린다. 한글이 아니면 null', async () => {
  const { keysOfHangul } = await import('./sidebar.mjs');
  assert.equal(keysOfHangul('ㅓ'), 'j');
  assert.equal(keysOfHangul('ㅏ'), 'k');
  assert.equal(keysOfHangul('ㅑ'), 'i');
  assert.equal(keysOfHangul('ㅇ'), 'd');
  assert.equal(keysOfHangul('어'), 'dj');
  assert.equal(keysOfHangul('ㅘ'), 'hk');
  assert.equal(keysOfHangul('닭'), 'ekfr');
  assert.equal(keysOfHangul('ㄲ'), 'R');
  assert.equal(keysOfHangul('ㅓㅓ'), 'jj');
  assert.equal(keysOfHangul('j'), null);
  assert.equal(keysOfHangul('\r'), null);
});

// 입력줄은 목록과 대화가 같은 꼴을 쓴다: 「> 」 뒤 글과 커서 칸, 이어지는 줄은 두 칸 들여 쓴다.
test('promptLines: 목록과 대화의 입력줄이 같은 「> 」 꼴이다. 커서 칸 · 넘친 줄 · 고를 것 안내', async () => {
  const { promptLines } = await import('./chat.mjs');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  assert.deepEqual(promptLines('', { width: 40 }).lines.map(strip), ['>  ']);
  assert.deepEqual(promptLines('', { width: 40 }).caret, { row: 0, col: 2 });
  const two = promptLines('안녕\n다음 줄', { width: 40 });
  assert.deepEqual(two.lines.map(strip), ['> 안녕', '  다음 줄 ']);
  assert.deepEqual(two.caret, { row: 1, col: 9 });
  assert.deepEqual(promptLines('', { width: 40, hint: '1~3 고르기' }).lines.map(strip), ['>   1~3 고르기']);
  const many = promptLines('a\nb\nc\nd', { width: 40, max: 2 });
  assert.deepEqual(many.lines.map(strip), ['  … 위 2줄 · 모두 4줄', '  c', '  d ']);
  assert.deepEqual(many.caret, { row: 2, col: 3 });
  assert.equal(promptLines('', { width: 40, color: false }).lines[0].trimEnd(), '>');
  // 목록 맨 아래 줄도 같은 것을 쓴다.
  const sb = createSidebar({ machines: lsMachines(), now: () => L_T, decide: true });
  assert.equal(strip(sb.render({ width: 80, color: true }).at(-1)).trimEnd(), '>');
});

// 끝난 줄기 보기(e): 다 끝나고 내보낼 것도 없는 줄기만 날짜별로(최근 날짜가 위) 묶는다. Enter 로 그 줄기 대화를 열어 다시 살린다.
test('목록 e: 끝난 줄기만 날짜 묶음으로 최근이 위 · Enter 는 줄기 대화 · a 는 그 줄기에 새 작업 · e·Esc 로 돌아온다', () => {
  const ms = lsMachines();
  ms[0].snap.queues[0].stems = [
    { branch: 'stem/q2-문구', topic: 'q2 문구', ids: ['410', '420'], count: 2, exportable: false, ended: at(10, 30) },
    { branch: 'stem/진행중', topic: '진행 중 줄기', ids: ['460'], count: 1, exportable: false, ended: null },
    { branch: 'release/agent-backend', topic: '배치 아님', ids: [], count: 1, exportable: false, ended: at(9, 0) }];
  ms[0].snap.queues[1].stems.push({ branch: 'stem/정기지출-개편', topic: '정기 지출 개편', ids: ['130'], count: 4, exportable: false, ended: new Date(2026, 11, 13, 18, 5).getTime() },
    { branch: 'batch/20261209-rex', topic: 'Herdr → Rex', ids: ['230'], count: 10, exportable: false });
  const opened = [];
  const sb = createSidebar({ machines: ms, now: () => L_T, decide: true, onOpen: (x) => opened.push(x) });
  assert.equal(sb.view, 'live');
  sb.key('e');
  assert.equal(sb.view, 'ended');
  assert.deepEqual(sb.render({ width: 80 }).map((l) => l.trimEnd()), [
    ' 끝난 줄기 3개. Enter 대화 · a 새 작업으로 다시 살려요',
    '',
    ' # 오늘 12/15',
    '▌10:30 q2 문구 · 카드 2장 @dotagents',
    '',
    ' # 12/13 (일)',
    ' 18:05 정기 지출 개편 · 카드 4장 @myrepo',
    '',
    ' # 날짜 모름',
    ' Herdr → Rex · 카드 10장 @myrepo',
    '>',
  ]);
  sb.key('j');
  assert.equal(sb.selected.card, '_stem/정기지출-개편');
  assert.deepEqual(sb.key('enter'), { open: '_stem/정기지출-개편', machine: '로컬' });
  assert.deepEqual(opened.at(-1), { machine: '로컬', card: '_stem/정기지출-개편' });
  sb.key('a');
  assert.deepEqual([sb.mode, sb.pending.topic, sb.pending.queue], ['input', '정기 지출 개편', 'myrepo']);
  sb.key('esc');
  sb.key('esc');
  assert.equal(sb.view, 'live');
  sb.key('e'); sb.key('e');
  assert.equal(sb.view, 'live');
  assert.ok(sb.rows.every((r) => r.card !== '_stem/q2-문구'), '진행 목록에는 끝난 줄기가 없다');
});

// 그림: 주인 말 속 그림 파일 경로는 pi 에 images 로 같이 가고, 대화칸에는 그림 자리(칸)가 잡힌다.
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
test('그림: 글 속 경로를 찾고(없는 파일·그림 아닌 것은 뺀다) pi prompt 에 images 로 붙인다', async () => {
  const { imagePaths, imageContent, cellsOf } = await import('./img.mjs');
  const f = fakePi();
  const png = path.join(f.dir, 'rex-clipboard-A.png');
  fs.writeFileSync(png, PNG_1x1);
  assert.deepEqual(imagePaths(`${png} 이거 봐 ${png} /없는/그림.png ${f.bin}`), [png]);
  assert.deepEqual(imageContent(png), { type: 'image', data: PNG_1x1.toString('base64'), mimeType: 'image/png' });
  assert.deepEqual(cellsOf({ w: 1200, h: 600 }, { maxCols: 60, maxRows: 16 }), { cols: 60, rows: 15 });
  assert.deepEqual(cellsOf({ w: 400, h: 1600 }, { maxCols: 60, maxRows: 16 }), { cols: 8, rows: 16 });
  const sock = path.join(f.dir, 's.sock');
  const qsnap = JSON.stringify({ machine: 'm1', queues: [] });
  const q = createQ2d({ sock, eventsPath: f.events, read: async () => qsnap, morning: false,
    agentOpts: { piBin: f.bin, sessionDir: path.join(f.dir, 'agent') }, feedOpts: { logPath: path.join(f.dir, '.events.jsonl') },
    holdsOpts: { file: path.join(f.dir, 'holds.json'), machine: 'm1', read: async () => qsnap, pollMs: 3_600_000 },
    exec: async () => ({ code: 0, stdout: '', stderr: '' }) });
  await q.start();
  await until(() => q.agent.pid);
  const a = client(sock); await a.ready;
  a.send({ type: 'attach' }); await a.next(m => m.type === 'attached');
  a.send({ type: 'cmd', id: 1, cmd: 'prompt', args: { text: `${png} 이 화면 어때` } });
  const echo = await a.next(m => m.event === 'record' && m.record.event.type === 'prompt');
  assert.equal(echo.record.event.message, `${png} 이 화면 어때`);
  assert.deepEqual(echo.record.event.images, [{ type: 'image', data: PNG_1x1.toString('base64'), mimeType: 'image/png' }]);
  a.send({ type: 'cmd', id: 2, cmd: 'prompt', args: { text: '그림 없음' } });
  const plain = await a.next(m => m.event === 'record' && m.record.event.type === 'prompt' && m.record.event.message === '그림 없음');
  assert.equal(plain.record.event.images, undefined);
  a.s.end(); await q.stop();
  // 대화칸: images 를 켜면 주인 말 아래에 그림 자리를 잡는다(첫 줄은 표시, 나머지는 빈 줄). 끄면 글만 있다.
  const st = { bubbles: [{ kind: 'user', id: 'u', text: `${png} 이 화면 어때` }], live: null };
  const on = renderChat(st, { width: 40, color: false, images: true });
  const mark = on.findIndex((l) => l.startsWith(IMG_MARK));
  assert.ok(mark > 0, on.join('\n'));
  assert.deepEqual(parseImgMark(on[mark]), { path: png, cols: 4, rows: 2 });
  assert.ok(!renderChat(st, { width: 40, color: false }).some((l) => l.startsWith(IMG_MARK)));
  assert.equal(on[0], '❯ [그림 1] 이 화면 어때');
  fs.rmSync(f.dir, { recursive: true });
});

// 코드가 바뀌면 다시 뜬다: .mjs 가 바뀌고 quietMs 동안 더 안 바뀌면 한 번 알린다. 다른 파일·같은 내용은 알리지 않는다.
test('watchCode: .mjs 가 바뀌면 조용해진 뒤 한 번만 알린다 · 다른 파일은 무시', async () => {
  const { watchCode } = await import('./reload.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q2w-'));
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'x');
  const hits = [];
  const w = watchCode({ dirs: [dir], quietMs: 150, onChange: () => hits.push(Date.now()) });
  fs.writeFileSync(path.join(dir, 'note.md'), 'y');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(hits.length, 0, '.mjs 가 아니면 다시 뜨지 않는다');
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'xx');
  await new Promise((r) => setTimeout(r, 50));
  fs.writeFileSync(path.join(dir, 'b.mjs'), 'z');
  await until(() => hits.length === 1, 2000);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(hits.length, 1, '연달아 저장해도 한 번');
  w.close(); fs.rmSync(dir, { recursive: true });
});

import { lightRow, bgIsLight } from './theme.mjs';
test('밝은 바탕: 옅은 글자색을 짙은 색으로 바꾸고 다른 SGR 은 둔다', () => {
  assert.equal(lightRow('\x1b[90m# 줄기\x1b[0m'), '\x1b[38;2;100;100;100m# 줄기\x1b[0m');
  assert.equal(lightRow('\x1b[1;33m답\x1b[0m'), '\x1b[1;38;2;165;90;0m답\x1b[0m');
  assert.equal(lightRow('\x1b[97m▌\x1b[0m'), '\x1b[30m▌\x1b[0m');
  assert.equal(lightRow('\x1b[38;5;215mx\x1b[0m'), '\x1b[38;2;190;90;0mx\x1b[0m');
  assert.equal(lightRow('\x1b[48;2;232;232;232m띠\x1b[0m\x1b[1m굵게\x1b[7m \x1b[0m'), '\x1b[48;2;232;232;232m띠\x1b[0m\x1b[1m굵게\x1b[7m \x1b[0m');
  assert.equal(lightRow('\x1b[3;5H글'), '\x1b[3;5H글');
});
test('OSC 11 대답으로 바탕 밝기를 안다', () => {
  assert.equal(bgIsLight('\x1b]11;rgb:f5f5/f3f3/fafa\x1b\\'), true);
  assert.equal(bgIsLight('\x1b]11;rgb:1e1e/1e1e/2e2e\x07'), false);
  assert.equal(bgIsLight('x'), null);
});

// ---------- 막힌 줄기 빼기 (agent-env/520) ----------
import { buildRows as b520, endedRows as e520, cardParts as cp520, commandOf as co520 } from './sidebar.mjs';
const snap520 = (stems) => [{ name: 'mac', snap: { queues: [{ name: 'skills', items: [{ id: '010', state: 'done', title: '검사기' }], stems }] } }];
test('520 막힌 줄기는 「운영 반영만 남음」에 까닭과 함께 보이고, 끝난 줄기 보기에는 없다', () => {
  const st = { branch: 'stem/handover-guide', topic: '검사기', ids: ['010'], count: 1, exportable: false, blocked: '리포 보관됨', ended: 1 };
  const rows = b520(snap520([st]));
  const r = rows.find((x) => x.kind === 'stem');
  assert.equal(r.group, 'land');
  assert.match(cp520(r).tail, /리포 보관됨 · X 빼기/);
  assert.equal(e520(snap520([st])).n, 0);
  // q ls 가 뺀 줄기를 보내지 않으면 줄도 없다. 내보낼 수도 막히지도 않은 줄기는 끝난 줄기다.
  assert.equal(b520(snap520([])).some((x) => x.kind === 'stem'), false);
  assert.equal(b520(snap520([{ ...st, blocked: undefined }])).some((x) => x.kind === 'stem'), false);
  assert.match(cp520(b520(snap520([{ ...st, blocked: undefined, exportable: true, failed: { error: 'x' } }])).find((x) => x.kind === 'stem')).tail, /내보내기 실패/);
});
test('520 운영 반영만 남은 줄기에서 X → y 면 q land <큐> <가지> --drop "<까닭>" 을 부른다. 다른 키는 그만둔다', async () => {
  const st = { branch: 'stem/handover-guide', topic: '검사기', ids: ['010'], count: 1, exportable: false, blocked: '리포 보관됨', ended: 1 };
  const sent = [];
  const sb = createSidebar({ machines: snap520([st]), run: async (m, req) => { sent.push([m, req]); return { ok: true, text: '됨' }; } });
  assert.ok(sb.select('mac', '_stem/handover-guide'));
  sb.key('X');
  assert.equal(sb.mode, 'confirm');
  assert.match(sb.render({ width: 80 }).at(-1), /작업 묶음을 뺄까요\? \(리포 보관됨\)/);
  sb.key('n');
  assert.equal(sb.mode, 'list');
  assert.equal(sent.length, 0);
  sb.key({ name: 'ㅌ', text: 'ㅌ' });
  await sb.key('y');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'mac');
  assert.deepEqual(co520(sent[0][1]).args, ['land', 'skills', 'stem/handover-guide', '--drop', '리포 보관됨']);
  // 카드 줄에서는 X 가 아무것도 하지 않는다.
  const sb2 = createSidebar({ machines: [{ name: 'mac', snap: { queues: [{ name: 'a', items: [{ id: '001', state: 'inbox', kind: 'result', title: 't' }] }] } }], run: async () => ({ ok: true }) });
  sb2.select('mac', 'a/001'); sb2.key('X');
  assert.equal(sb2.mode, 'list');
});
