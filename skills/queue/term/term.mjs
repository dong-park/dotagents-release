#!/usr/bin/env node
// q의 터미널 백엔드. tmux(별도 소켓 q)로 에이전트를 띄우고 화면을 읽는다.
// q.mjs가 부르는 명령만 흉내 낸다: run, get, read, kill, ls, machines.
// 이 기기에만 쓴다. 다른 기기는 없다.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SOCK = process.env.Q_TMUX_SOCKET || "q";
const STATE = process.env.Q_TERM_HOME || path.join(os.homedir(), ".local", "state", "q-term");
const safe = (id) => String(id).replace(/[^A-Za-z0-9._-]/g, "_");
const recPath = (id) => path.join(STATE, `${safe(id)}.json`);
const readRec = (id) => { try { return JSON.parse(fs.readFileSync(recPath(id), "utf8")); } catch { return null; } };
const writeRec = (id, r) => { fs.mkdirSync(STATE, { recursive: true }); fs.writeFileSync(recPath(id), JSON.stringify(r)); };
const die = (msg, code = 1) => { process.stderr.write(`term: ${msg}\n`); process.exit(code); };

let tmuxReady = false;
function tmux(args, { ok = true } = {}) {
  if (!tmuxReady) {
    tmuxReady = true;
    try { execFileSync("tmux", ["-L", SOCK, "start-server"], { stdio: "ignore" }); } catch {}
    try { execFileSync("tmux", ["-L", SOCK, "set-option", "-g", "remain-on-exit", "on"], { stdio: "ignore" }); } catch {}
  }
  try { return execFileSync("tmux", ["-L", SOCK, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { if (ok) throw e; return null; }
}

function paneState(id) {
  const out = tmux(["display-message", "-p", "-t", id, "#{pane_dead}|#{pane_dead_status}"], { ok: false });
  if (out == null) return null;
  const [dead, code] = out.trim().split("|");
  return { dead: dead === "1", code: code === "" || code == null ? null : Number(code) };
}

function parse(argv) {
  const spec = { name: "", cwd: "", session: "", json: false, labels: [], allMachines: false };
  let i = 0, rest = [];
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { rest = argv.slice(i + 1); break; }
    if (a === "--name") spec.name = argv[++i];
    else if (a === "--cwd") spec.cwd = argv[++i];
    else if (a === "--session") spec.session = argv[++i];
    else if (a === "--label") spec.labels.push(argv[++i]);
    else if (a === "--json") spec.json = true;
    else if (a === "--all-machines") spec.allMachines = true;
    else if (a.startsWith("--")) { if (argv[i + 1] != null && !argv[i + 1].startsWith("--")) i++; }
  }
  return { spec, rest };
}

function run(spec, cmd) {
  if (!cmd.length) die("run 에 띄울 명령이 없다");
  const session = spec.session || "term";
  const name = (spec.name || path.basename(cmd[0])).replace(/[\s:.]/g, "-").slice(0, 40);
  const cwd = spec.cwd || os.homedir();
  let pane = null;
  if (tmux(["has-session", "-t", `=${session}`], { ok: false }) != null) {
    pane = tmux(["new-window", "-d", "-P", "-F", "#{pane_id}", "-t", `=${session}`, "-n", name, "-c", cwd, "--", ...cmd], { ok: false });
  } else {
    pane = tmux(["new-session", "-d", "-P", "-F", "#{pane_id}", "-s", session, "-n", name, "-c", cwd, "--", ...cmd], { ok: false });
  }
  if (!pane || !pane.trim()) die("tmux 창을 띄우지 못했다");
  const id = pane.trim();
  const rec = { id, name, session, cwd, labels: spec.labels, created_ms: Date.now(), finished_ms: null, exit_code: null };
  writeRec(id, rec);
  return { address: id, terminal: id, name, session };
}

function get(id) {
  const st = paneState(id);
  if (!st) die(`없는 터미널: ${id}`, 3);
  const rec = readRec(id) ?? {};
  if (st.dead && rec.finished_ms == null) {
    rec.finished_ms = Date.now();
    rec.exit_code = st.code;
    writeRec(id, rec);
  }
  return {
    id,
    name: rec.name ?? null,
    state: st.dead ? "finished" : "live",
    created_ms: rec.created_ms ?? null,
    finished_ms: rec.finished_ms ?? null,
    exit_code: st.dead ? st.code : null,
    signal: null,
  };
}

function kill(id) {
  const rec = readRec(id) ?? {};
  tmux(["kill-pane", "-t", id], { ok: false });
  if (rec.finished_ms == null) writeRec(id, { ...rec, id, finished_ms: Date.now() });
  return { ok: true };
}

function list() {
  const out = tmux(["list-panes", "-a", "-F", "#{pane_id}\t#{window_name}\t#{pane_dead}\t#{pane_dead_status}\t#{pane_current_path}"], { ok: false });
  const terminals = [];
  for (const line of (out ?? "").split("\n").filter(Boolean)) {
    const [id, name, dead, code, cwd] = line.split("\t");
    const rec = readRec(id) ?? {};
    terminals.push({
      address: id, id, name, cwd: cwd || rec.cwd || null,
      state: dead === "1" ? "finished" : "live",
      exit_code: dead === "1" && code !== "" ? Number(code) : null,
      created_ms: rec.created_ms ?? null, finished_ms: rec.finished_ms ?? null,
      status: null, labels: rec.labels ?? {},
    });
  }
  return { terminals, machines: machines() };
}

function machines() {
  return [{ name: os.hostname().replace(/\.local$/, "").toLowerCase(), state: "connected", this: true }];
}

const [cmd, ...argv] = process.argv.slice(2);
const { spec, rest } = parse(argv);
let out;
if (cmd === "run") out = run(spec, rest);
else if (cmd === "get") out = get(argv[0]);
else if (cmd === "read") process.stdout.write(tmux(["capture-pane", "-p", "-t", argv[0]]) ?? "");
else if (cmd === "kill") out = kill(argv[0]);
else if (cmd === "ls") out = list();
else if (cmd === "machines") out = { machines: machines() };
else if (cmd === "exec") die("이 기기에서는 exec 를 쓰지 않는다");
else die(`모르는 명령: ${cmd ?? ""}`);

if (out !== undefined) process.stdout.write(JSON.stringify(cmd === "ls" ? out : out) + "\n");
