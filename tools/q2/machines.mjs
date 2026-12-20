// 기기 목록(~/.q2/machines)과 기기별 연결. 로컬은 q2d 소켓, 원격은 `ssh <이름> q2d attach` stdio.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { encode, parseLine } from './proto.mjs';

export const MACHINES_FILE = path.join(os.homedir(), '.q2', 'machines');
export const LOCAL = '로컬';

// 한 줄에 ssh 설정 이름 하나. 빈 줄·# 주석 무시, 중복 제거.
export function parseMachines(text = '') {
  const seen = new Set();
  for (const l of String(text).split('\n')) { const n = l.replace(/#.*/, '').trim(); if (n) seen.add(n.split(/\s+/)[0]); }
  return [...seen];
}
export function loadMachines(file = MACHINES_FILE) {
  try { return parseMachines(fs.readFileSync(file, 'utf8')); } catch { return []; }
}

// 전송: {write(line), close()} 를 만들고 줄/닫힘을 알린다.
// 원격 비대화형 ssh 는 ~/.local/bin 이 PATH 에 없을 수 있어 로그인 셸로 부른다.
export function sshTransport(host, { sshBin = 'ssh', args = [], cmd = "sh -lc 'q2d attach'" } = {}) {
  return (onLine, onClose) => {
    const p = spawn(sshBin, [...args, host, cmd], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = ''; let closed = false;
    const done = () => { if (!closed) { closed = true; onClose(); } };
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) onLine(l); } });
    p.stdin.on('error', () => {});
    p.on('error', done); p.on('close', done);
    return { write: (s) => { if (!closed) p.stdin.write(s); }, close: () => { try { p.stdin.end(); p.kill(); } catch {} } };
  };
}
export function sockTransport(sock) {
  return (onLine, onClose) => {
    const s = net.connect(sock); s.setEncoding('utf8'); let buf = '';
    s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) onLine(l); } });
    s.on('error', () => {}); s.on('close', onClose);
    return { write: (x) => { if (!s.destroyed) s.write(x); }, close: () => s.destroy() };
  };
}

// 기기 하나의 연결. link: {state:'live'|'down'|'sleep', at, since}
export function createLink({ name, transport, now = Date.now, retryMs = 2000, attachMsg = () => ({ type: 'attach' }), onMessage = () => {}, onLink = () => {} }) {
  let t = null, stopped = false, timer = null;
  const link = { state: 'down', at: 0, since: 0 };
  const set = (p) => { Object.assign(link, p); onLink(name, { ...link }); };
  function connect() {
    if (stopped) return;
    t = transport((line) => {
      const { msg } = parseLine(line); if (!msg) return;
      if (msg.type === 'event' && msg.event === 'sleep') set({ state: 'sleep', since: now(), at: now() });
      else set({ state: 'live', at: now(), since: 0 });
      onMessage(name, msg);
    }, () => {
      t = null; set({ state: 'down' });
      if (!stopped) timer = setTimeout(connect, retryMs);
    });
    t.write(encode(attachMsg()));
  }
  return {
    name, get link() { return { ...link }; },
    start() { stopped = false; connect(); },
    send(m) { if (!t) return false; t.write(encode(m)); return true; },
    stop() { stopped = true; clearTimeout(timer); t?.close(); },
  };
}
