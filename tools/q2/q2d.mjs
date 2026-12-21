// q2d: per-device daemon. Unix socket, line-delimited JSON, many clients.
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { C, S, encode, parseLine } from './proto.mjs';
import { createAgent, readEvents, DEFAULTS as AGENT_DEFAULTS } from './agent.mjs';
import { createFeed } from './feed.mjs';
import { createHolds } from './hold.mjs';
import { runAction, execQ } from './sidebar.mjs';
import { imagePaths, imageContent } from './img.mjs';
import { GLOBAL } from './tagger.mjs';

export const DEFAULT_SOCK = path.join(os.homedir(), '.q2', 'q2d.sock');

export function createDaemon({ sock = DEFAULT_SOCK, onCommand, onAttach } = {}) {
  const clients = new Map(); // id -> {socket, attached, buf}
  let nextId = 1;
  const send = (c, m) => { if (!c.socket.destroyed) c.socket.write(encode(m)); };
  const broadcast = (m, { onlyAttached = true } = {}) => {
    for (const c of clients.values()) if (!onlyAttached || c.attached) send(c, m);
  };
  const emit = (event, extra = {}) => broadcast({ type: S.EVENT, event, ...extra });

  async function handle(id, c, m) {
    switch (m.type) {
      case C.ATTACH:
        c.attached = true;
        send(c, { type: S.ATTACHED, clientId: id, clients: [...clients.values()].filter(x => x.attached).length });
        emit('client.attached', { clientId: id });
        if (onAttach) try { await onAttach(m, { clientId: id, send: (x) => send(c, x) }); }
        catch (e) { send(c, { type: S.ERROR, error: String(e.message || e) }); }
        break;
      case C.DETACH:
        c.attached = false;
        send(c, { type: S.DETACHED });
        emit('client.detached', { clientId: id });
        break;
      case C.PING: send(c, { type: S.PONG }); break;
      case C.CMD:
        try {
          const result = onCommand ? await onCommand(m, { clientId: id, emit }) : undefined;
          send(c, { type: S.ACK, id: m.id, ...(result !== undefined ? { result } : {}) });
        } catch (e) { send(c, { type: S.ERROR, id: m.id, error: String(e.message || e) }); }
        break;
      default: send(c, { type: S.ERROR, id: m.id, error: `unknown type ${m.type}` });
    }
  }

  const server = net.createServer((socket) => {
    const id = nextId++;
    const c = { socket, attached: false, buf: '' };
    clients.set(id, c);
    socket.setEncoding('utf8');
    socket.on('data', (d) => {
      c.buf += d;
      let i;
      while ((i = c.buf.indexOf('\n')) >= 0) {
        const line = c.buf.slice(0, i).trim(); c.buf = c.buf.slice(i + 1);
        if (!line) continue;
        const { msg, error } = parseLine(line);
        if (error) send(c, { type: S.ERROR, error }); else handle(id, c, msg);
      }
    });
    const gone = () => {
      if (!clients.delete(id)) return;
      if (c.attached) emit('client.detached', { clientId: id });
    };
    socket.on('close', gone);
    socket.on('error', gone);
  });

  return {
    server, clients, emit, broadcast,
    async start() {
      fs.mkdirSync(path.dirname(sock), { recursive: true });
      // 다른 q2d 가 이 소켓에서 듣고 있으면 뜨지 않는다. 둘이 뜨면 q tick 을 두 번 돌린다. 주인 없는 소켓 파일만 치운다.
      const alive = await new Promise((res) => {
        const t = net.connect(sock);
        t.once('connect', () => { t.destroy(); res(true); });
        t.once('error', () => res(false));
      });
      if (alive) throw new Error(`다른 q2d 가 이미 돈다: ${sock}`);
      try { fs.unlinkSync(sock); } catch {}
      await new Promise((res, rej) => { server.once('error', rej); server.listen(sock, res); });
      try { fs.chmodSync(sock, 0o600); } catch {}
    },
    async stop() {
      for (const c of clients.values()) c.socket.destroy();
      await new Promise((r) => server.close(r));
      try { fs.unlinkSync(sock); } catch {}
    },
  };
}

// q ls --json 출력 → 앱 사이드바가 먹는 snap({queues}).
export function toSnap(raw) {
  const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (Array.isArray(o)) return { queues: o };
  return o?.snap ?? (Array.isArray(o?.queues) ? o : { queues: [] });
}

// 맡긴 일 한 건 → 모달 「맡긴 일」 줄.
const taskDesc = (h) => `${h.id} ${h.action}${h.cond === 'ci_green' ? ` · CI 초록이면 · head ${h.head}` : ''}${h.why ? ` · ${h.why}` : ''}`;

// snap + holds.ls() → snap.tasks(전부) 와 카드마다 item.tasks(그 카드 것). 모달은 card.tasks 를 읽는다.
export function withTasks(snap, list = []) {
  const tasks = list.map((h) => ({ id: h.id, card: h.card, qcard: h.qcard, action: h.action, status: h.status, desc: taskDesc(h) }));
  const queues = (snap?.queues ?? []).map((q) => ({ ...q, items: (q.items ?? []).map((it) => {
    const t = tasks.filter((x) => x.qcard === `${q.name}/${it.id}`);
    return t.length ? { ...it, tasks: t } : it;
  }) }));
  return { ...snap, queues, tasks };
}

export const MORNING_PROMPT = '[아침 요약] 주인이 앱을 열었다. 닫혀 있던 사이 바뀐 것 중 주인이 알아야 할 것만 2~4줄로 말해라. 현황판·카드 상자·자동 목록은 쓰지 마라(현황은 앱 모달이 보여 준다). 주인 차례인 카드가 있으면 카드 ID와 할 일 한 줄. 조사하지 말고 q ls/q brief 로 본 것만.';

// §6-1: 데몬 + 에이전트 + 큐 소식 + 맡긴 일 + 사이드바 조작을 잇는다.
// opts: {sock, agent?, agentOpts, eventsPath, read, feedOpts, holdsOpts, exec, onError, morning?:false}
export function createQ2d(opts = {}) {
  const { sock = DEFAULT_SOCK, onError = (e) => console.error(`q2d: ${e?.message || e}`) } = opts;
  const eventsPath = opts.eventsPath ?? opts.agentOpts?.eventsPath ?? AGENT_DEFAULTS.eventsPath;
  let d = null, raw = null, morningSent = opts.morning === false;
  const emit = (event, extra) => d?.emit(event, extra);
  // 에이전트가 큐를 바꾸는 q 명령(say·answer·ok·pr·add·check·reserve)을 마치면 30초를 기다리지 않고 큐를 다시 읽는다.
  const Q_WRITE = /(^|[\s;&|(])q\s+(say|answer|ok|pr|add|check|reserve|done|skip)\b/;
  const qWrites = new Map();   // toolCallId -> true
  let soon = null;
  const refreshSoon = () => { clearTimeout(soon); soon = setTimeout(() => { feed.tick({ force: true }); }, 1500); soon.unref?.(); };
  // chief 가 턴 중인가. 턴이 끝나면 쌓인 소식을 한 번에 넣는다.
  let turning = false;
  const agent = opts.agent ?? createAgent({ ...opts.agentOpts, eventsPath, onEvent: (record) => {
    emit('record', { record });
    const ev = record?.event;
    if (ev?.type === 'tool_execution_start' && Q_WRITE.test(String(ev.args?.command ?? ''))) qWrites.set(ev.toolCallId, true);
    if (ev?.type === 'tool_execution_end' && qWrites.delete(ev.toolCallId)) refreshSoon();
    if (ev?.type === 'agent_start') turning = true;
    // agent_end 뒤에도 이어 할 일이 남을 수 있다. pi 가 더 하지 않는다는 표시는 agent_settled 다.
    if (ev?.type === 'agent_settled' || ev?.type === 'q2.agent_exit') { turning = false; queueMicrotask(() => feed.flush().catch(onError)); }
  } });
  const readQ = opts.read ?? (() => new Promise((res, rej) => execFile('q', ['ls', '--json', '--watch'],
    { maxBuffer: 32 << 20, timeout: 25_000 }, (e, out) => (e ? rej(e) : res(out)))));
  // 앱이 받는 큐 모습: q ls + 맡긴 일.
  // 대화 머리: 카드는 「큐/번호 · 줄기 토픽」(줄기 식구면), 줄기 대화는 「줄기 토픽」.
  const scopeOf = (card) => {
    if (card.startsWith('_stem/')) return `줄기 ${card.slice(6)}`;
    const [qn, id] = card.split('/');
    const st = (raw?.queues ?? []).find((x) => x.name === qn)?.stems?.find((x) => (x.ids ?? []).map(String).includes(String(id)));
    return st ? `${card} · 줄기 ${st.topic ?? st.branch}` : card;
  };
  const snapNow = async () => (raw ? withTasks(raw, await holds.command({ op: 'ls' })) : null);
  const pushSnap = async () => { try { const snap = await snapNow(); if (snap) emit('snapshot', { snap }); } catch (e) { onError(e); } };
  // 큐 소식: 전이 로그를 따라 읽고, 새 줄이 오거나 주기가 돌면 큐 모습을 다시 읽어 앱에 보낸다.
  const feed = createFeed({ agent, onError, busy: () => turning, statePath: path.join(path.dirname(eventsPath), 'feed.json'), ...opts.feedOpts,
    read: async () => {
      const out = await readQ();
      try { raw = toSnap(out); } catch (e) { onError(e); }
      await pushSnap();
      // 아침 요약: 데몬이 뜬 뒤 첫 큐 모습을 본 다음 한 번, 카드 없이(_global) 에이전트에게 묻는다.
      if (raw && !morningSent) {
        morningSent = true;
        try { await agent.prompt(MORNING_PROMPT, { cards: [GLOBAL] }); } catch (e) { onError(e); }
      }
      return out;
    } });
  // 맡긴 일이 바뀌면(등록·멈춤·실행…) 큐 모습을 다시 보내 모달이 새 상태를 본다.
  const holds = createHolds({ agent, onError, ...opts.holdsOpts, emit: (kind, extra) => { emit(kind, extra); pushSnap(); } });
  const exec = opts.exec ?? execQ;

  async function onCommand(m) {
    const a = m.args ?? {};
    const card = m.card ?? a.card;
    switch (m.cmd) {
      case 'focus': agent.focus(card ?? null); return { focus: card ?? null };
      case 'inject': case 'prompt': {   // 카드 대화에 말 넣기(맥락 주입·주인 말)
        // 주인 말(prompt)은 카드가 없으면 「전체」 대화다. 앞서 보던 카드에 붙지 않게 한다.
        const to = card || (m.cmd === 'prompt' ? '_global' : null);
        if (to) agent.focus(to === '_global' ? null : to);
        let text = String(a.text ?? m.text ?? '');
        if (!text.trim()) throw new Error('text 가 비었다');
        // 주인 말에는 어느 대화에서 보냈는지 머리를 단다. 에이전트는 「브리핑」 같은 말을 그 카드·줄기 범위로 읽는다.
        // 주인 말 속 그림 파일 경로(붙여 넣은 그림)는 pi 에 그림으로 같이 보낸다. 글의 경로는 그대로 둔다.
        const images = m.cmd === 'prompt' ? imagePaths(text).map(imageContent).filter(Boolean) : [];
        if (m.cmd === 'prompt' && to !== '_global') text = `[대화 ${scopeOf(to)}] ${text}`;
        return agent.prompt(text, { ...(to ? { cards: [to] } : {}), ...(images.length ? { images } : {}) });
      }
      case 'hold': return holds.command(a);
      case 'sidebar': { const r = await runAction(a, { exec, note: agent.note }); refreshSoon(); return r; }
      default: throw new Error(`모르는 명령: ${m.cmd}`);
    }
  }
  // 다시 붙은 앱: 마지막 큐 모습을 먼저 주고, after 뒤 기록을 다시 보낸다.
  //   기록은 수만 줄(백 MB 넘게)일 수 있다. 큐 모습을 뒤에 보내면 앱 목록이 그동안 비어 있다.
  async function onAttach(m, { send }) {
    const snap = await snapNow();
    if (snap) send({ type: S.EVENT, event: 'snapshot', snap });
    if (m.after != null) {
      for (const record of readEvents(eventsPath, { after: Number(m.after) || 0 })) send({ type: S.EVENT, event: 'record', record });
    }
  }
  d = createDaemon({ sock, onCommand, onAttach });

  // launchd·systemd 의 q-tick 타이머를 대신해 1분마다 q tick 을 띄운다. Q2D_TICK=1 인 기기에서만 돈다.
  let tickTimer = null;
  const tickLog = path.join(os.homedir(), '.queue', '.tick.log');
  const tick = () => {
    let fd;
    try { fd = fs.openSync(tickLog, 'a'); } catch { fd = 'ignore'; }
    const child = spawn('q', ['tick'], { stdio: ['ignore', fd, fd], detached: true });
    if (typeof fd === 'number') child.on('spawn', () => fs.closeSync(fd));
    child.on('error', onError);
    child.unref();
  };

  return {
    daemon: d, agent, feed, holds,
    async start() {
      await d.start(); agent.start(); feed.start().catch(onError); holds.start();
      if (process.env.Q2D_TICK === '1') { tick(); tickTimer = setInterval(tick, 60_000); tickTimer.unref?.(); }
    },
    async stop() { clearInterval(tickTimer); clearTimeout(soon); feed.stop(); holds.stop(); await agent.stop(); await d.stop(); },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === 'attach') {
    // ssh <기기> q2d attach: 소켓을 stdio 로 잇는다.
    const s = net.connect(process.argv[3] || DEFAULT_SOCK);
    process.stdin.pipe(s); s.pipe(process.stdout);
    s.on('close', () => process.exit(0));
    s.on('error', (e) => { console.error(`q2d attach: ${e.message}`); process.exit(1); });
  } else {
    const q = createQ2d();
    await q.start();
    console.error(`q2d listening on ${DEFAULT_SOCK}`);
    let closing = false;
    const bye = () => { if (closing) return; closing = true; q.stop().then(() => process.exit(0), () => process.exit(1)); };
    process.on('SIGINT', bye); process.on('SIGTERM', bye);
    // 코드(tools/q2·tools/q)가 바뀌면 스스로 끈다. launchd(KeepAlive)·systemd 가 새 코드로 다시 띄우고, 대화는 세션 파일로 이어진다.
    const { watchCode } = await import('./reload.mjs');
    watchCode({ dirs: [import.meta.dirname, path.join(import.meta.dirname, '../q')], onChange: () => { console.error('q2d: 코드가 바뀌어 다시 뜬다'); bye(); } });
  }
}
