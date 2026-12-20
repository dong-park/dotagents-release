// q2 agent: keeps `pi --mode rpc --continue --session-dir ~/.q2/agent` alive and logs its
// events with seq + card ID to ~/.q2/events.jsonl.
//
// Record shape (one JSON per line):
//   {seq, ts, card, src: 'pi'|'q2', event}
// An event tagged with several cards is written once per card (same event, own seq).
// Streaming deltas (message_update, tool_execution_update) and pi UI chatter
// (extension_ui_request notify/setStatus/setWidget/setTitle) go to onEvent with seq null
// and are not written; message_end / tool_execution_end carry the full content.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTagger, GLOBAL } from './tagger.mjs';

const HOME_Q2 = path.join(os.homedir(), '.q2');
export const DEFAULTS = Object.freeze({
  piBin: 'pi',
  sessionDir: path.join(HOME_Q2, 'agent'),
  eventsPath: path.join(HOME_Q2, 'events.jsonl'),
  soulPath: path.join(path.dirname(fileURLToPath(import.meta.url)), 'q2-soul.md'),
  // reads and short investigations are the agent's own; repo code edits stay with queue workers (soul).
  extraArgs: ['--tools', 'read,grep,find,ls,bash,edit,write'],
});

const TRANSIENT = new Set(['message_update', 'tool_execution_update']);
const UI_NOISE = new Set(['notify', 'setStatus', 'setWidget', 'setTitle']);
const isTransient = (ev) => TRANSIENT.has(ev?.type)
  || (ev?.type === 'extension_ui_request' && UI_NOISE.has(ev.method));

function lastSeq(file) {
  let data;
  try { data = fs.readFileSync(file, 'utf8'); } catch { return 0; }
  const lines = data.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    try { const s = JSON.parse(lines[i]).seq; if (Number.isInteger(s)) return s; } catch {}
  }
  return 0;
}

// Records with seq > after (for an app that re-attaches). card filters to one card ID.
export function readEvents(file = DEFAULTS.eventsPath, { after = 0, card } = {}) {
  let data;
  try { data = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of data.split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r.seq > after && (!card || r.card === card)) out.push(r); } catch {}
  }
  return out;
}

export function createAgent(opts = {}) {
  const o = { ...DEFAULTS, restartDelayMs: 1000, maxRestartDelayMs: 30000, stableMs: 30000, ...opts };
  const tagger = o.tagger || createTagger({ queues: o.queues });
  const onEvent = o.onEvent || (() => {});
  fs.mkdirSync(path.dirname(o.eventsPath), { recursive: true });
  fs.mkdirSync(o.sessionDir, { recursive: true });
  let seq = lastSeq(o.eventsPath);
  let child = null, stopping = false, timer = null, delay = o.restartDelayMs, startedAt = 0;
  let restarts = 0, nextId = 1;
  const outbox = []; // commands written while pi is down

  function record(src, event, cards, { persist = true } = {}) {
    const recs = [];
    for (const card of cards.length ? cards : [GLOBAL]) {
      const r = { seq: persist ? ++seq : null, ts: new Date().toISOString(), card, src, event };
      if (persist) fs.appendFileSync(o.eventsPath, JSON.stringify(r) + '\n');
      recs.push(r);
      onEvent(r);
    }
    return recs;
  }

  function onPiLine(line) {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line.trim()) return;
    let ev;
    try { ev = JSON.parse(line); } catch { ev = { type: 'raw', text: line }; }
    record('pi', ev, tagger.tag(ev), { persist: !isTransient(ev) });
  }

  function scheduleRestart() {
    if (stopping || timer) return;
    // stayed up long enough -> reset backoff; else double it (crash loop)
    if (Date.now() - startedAt >= o.stableMs) delay = o.restartDelayMs;
    const wait = delay;
    delay = Math.min(delay * 2, o.maxRestartDelayMs);
    restarts++;
    timer = setTimeout(spawnPi, wait);
  }

  function spawnPi() {
    timer = null;
    if (stopping) return;
    const args = ['--mode', 'rpc', '--continue', '--session-dir', o.sessionDir,
      ...(o.soulPath ? ['--append-system-prompt', o.soulPath] : []), ...o.extraArgs];
    const c = spawn(o.piBin, args, { cwd: o.cwd || path.dirname(o.eventsPath), stdio: ['pipe', 'pipe', 'pipe'], env: o.env || process.env });
    child = c; startedAt = Date.now();
    let buf = '';
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (d) => { // split on LF only (pi framing; not readline)
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onPiLine(l); }
    });
    c.stderr.on('data', (d) => { if (o.stderr) o.stderr.write(d); });
    c.stdin.on('error', () => {});
    c.on('error', (e) => {
      record('q2', { type: 'q2.agent_error', error: String(e.message || e) }, [GLOBAL]);
      if (!c.pid) { if (child === c) child = null; scheduleRestart(); } // spawn failed: no exit event
    });
    c.on('exit', (code, signal) => {
      if (buf.trim()) onPiLine(buf); buf = '';
      if (child === c) child = null;
      record('q2', { type: 'q2.agent_exit', pid: c.pid, code, signal }, [GLOBAL]);
      scheduleRestart();
    });
    if (c.pid) {
      record('q2', { type: 'q2.agent_start', pid: c.pid, restarts }, [GLOBAL]);
      for (const m of outbox.splice(0)) c.stdin.write(m);
    }
  }

  function send(cmd) {
    const line = JSON.stringify(cmd) + '\n';
    if (child && child.pid && !child.stdin.destroyed) child.stdin.write(line); else outbox.push(line);
    return cmd;
  }

  return {
    tagger,
    get pid() { return child?.pid ?? null; },
    get seq() { return seq; },
    get restarts() { return restarts; },
    start() { stopping = false; if (!child && !timer) spawnPi(); },
    async stop({ killAfterMs = 5000 } = {}) {
      stopping = true;
      if (timer) { clearTimeout(timer); timer = null; }
      const c = child; if (!c) return;
      await new Promise((res) => {
        const k = setTimeout(() => c.kill('SIGKILL'), killAfterMs);
        c.once('exit', () => { clearTimeout(k); res(); });
        c.stdin.end(); c.kill('SIGTERM');
      });
    },
    // App focus: card ID, `_stem/<topic>`, or null/_global.
    focus(card) { tagger.setFocus(card); },
    send,
    // Owner's words (or a context line) for the focused card. cards overrides focus.
    prompt(message, { cards, images } = {}) {
      const id = `q2-${nextId++}`;
      tagger.promptSent(id, cards);
      return send({ id, type: 'prompt', message, ...(images?.length ? { images } : {}), streamingBehavior: 'followUp' });
    },
    // [관제 소식]: logged once per mentioned card (else _global), then wakes the agent.
    // meta.seqs: 이 소식이 넘긴 전이 로그 줄 번호. 대조 스크립트가 전달 누락을 이것으로 센다. meta.turns: 주인 차례로 깨운 카드.
    news(text, meta = {}) {
      const cards = tagger.newsCards(text);
      record('q2', { type: 'q2.news', text, ...(meta.seqs?.length ? { seqs: meta.seqs } : {}), ...(meta.turns?.length ? { turns: meta.turns } : {}) }, cards);
      return this.prompt(`[관제 소식] ${text}`, { cards });
    },
    // Daemon-side line (e.g. sidebar command result) into a card's conversation.
    note(card, event) { return record('q2', event, [card || GLOBAL]); },
  };
}
