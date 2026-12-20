// term: q·bot·위임 스킬이 터미널을 다루는 하나뿐인 길. 뒤는 Rex 블록이다.
// 쓰는 법은 `term help` 와 README 의 tools/term 단락에 있다.
//
// Rex 는 끝난 블록의 종료 코드와 이름·라벨을 남기지 않는다. 그래서 `term run` 은 명령을 감싸기(__wrap)로 띄우고,
// 감싸기가 ~/.local/state/dotagents/term/<블록 id>.json 에 이름·라벨·cwd·시작·종료 시각·종료 코드를 쓴다.
// 블록이 닫혀도 이 파일과 마지막 화면(<블록 id>.screen.txt)은 남는다.
// 에이전트 상태는 ~/.local/state/dotagents/agent-status/<블록 id>.json {status, at, message} 를 읽기만 한다.
//
// 시험은 TERM_REX(가짜 rex), TERM_SSH(가짜 ssh), TERM_MACHINE(이 기기 이름), TERM_MACHINES_FILE 을 준다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const APP_REX = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex";

export class TermError extends Error {
  constructor(message, code = 1) { super(message); this.code = code; }
}
const notFound = (addr) => new TermError(`없는 블록: ${addr}`, 3);
const rexMissing = (bin) => new TermError(`rex 를 찾지 못했다 (${bin}). Rex 앱을 깔거나 TERM_REX 에 rex 경로를 준다`, 127);

// ── 자리 ──
const stateRoot = () => path.join(os.homedir(), ".local", "state", "dotagents");
export const recordPath = (id) => path.join(stateRoot(), "term", `${id}.json`);
const screenPath = (id) => path.join(stateRoot(), "term", `${id}.screen.txt`);
const statusPath = (id) => path.join(stateRoot(), "agent-status", `${id}.json`);
const machinesFile = () => process.env.TERM_MACHINES_FILE || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "dotagents", "machines.txt");

export const thisMachine = () => process.env.TERM_MACHINE || os.hostname().replace(/\.local$/, "").toLowerCase();
export const shortId = (id) => String(id ?? "").replace(/^block:/, "");
const shortWindow = (id) => (id ? String(id).replace(/^window:/, "") : null);

function rexBin() {
  if (process.env.TERM_REX) return process.env.TERM_REX;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, "rex"))) return path.join(dir, "rex");
  }
  if (process.env.REX_BIN_DIR && fs.existsSync(path.join(process.env.REX_BIN_DIR, "rex"))) return path.join(process.env.REX_BIN_DIR, "rex");
  return fs.existsSync(APP_REX) ? APP_REX : "rex";
}

// rex 를 부른다. machine 이 다른 기기면 -S <기기>. 못 찾은 블록은 3, rex 가 없으면 127 로 던진다.
export function rex(machine, args, { addr, json = false, timeout = 30000 } = {}) {
  const bin = rexBin();
  const full = machine && machine !== thisMachine() ? ["-S", machine, ...args] : args;
  let r = spawnSync(bin, full, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  // REX_BLOCK 이 있으면 rex 는 블록을 그 블록의 세션에서만 찾는다. 다른 세션(q-workers)의 블록은 REX_BLOCK 없이 한 번 더 찾는다.
  // run 은 REX_BLOCK 으로 부른 쪽 세션에 띄우므로 다시 부르지 않는다.
  if (r.status === 3 && process.env.REX_BLOCK && args[0] !== "run") {
    const { REX_BLOCK, ...env } = process.env;
    r = spawnSync(bin, full, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024, env });
  }
  if (r.error?.code === "ENOENT") throw rexMissing(bin);
  if (r.error) throw new TermError(`rex ${args[0]} 실패: ${r.error.message}`);
  if (r.status !== 0) {
    const err = (r.stderr || r.stdout || "").trim().replace(/^Error:\s*/, "");
    if (r.status === 3 || /not found/.test(err)) throw addr ? notFound(addr) : new TermError(err, 3);
    throw new TermError(`rex ${args.join(" ")}: ${err || `exit ${r.status}`}`, r.status ?? 1);
  }
  if (!json) return r.stdout;
  try { return JSON.parse(r.stdout); } catch { throw new TermError(`rex ${args[0]} 가 JSON 이 아닌 것을 냈다`); }
}

// <기기>/<블록 id> 또는 블록 id(이 기기). 이 기기 이름을 앞에 붙여도 이 기기다.
export function parseAddress(addr) {
  const s = String(addr ?? "");
  const i = s.indexOf("/");
  if (i > 0) {
    const machine = s.slice(0, i);
    return { machine: machine === thisMachine() ? null : machine, id: shortId(s.slice(i + 1)) };
  }
  return { machine: null, id: shortId(s) };
}
const addressOf = (machine, id) => (machine ? `${machine}/${id}` : id);

// ── 상태 파일 ──
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
function writeJsonAtomic(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v) + "\n");
  fs.renameSync(tmp, f);
}

// 한 기기의 기록과 상태를 모두 읽는다. 다른 기기는 term exec 로 그 기기의 파일을 읽는다.
function machineFiles(machine) {
  const records = new Map(), statuses = new Map();
  if (!machine) {
    for (const [dir, map] of [[path.join(stateRoot(), "term"), records], [path.join(stateRoot(), "agent-status"), statuses]]) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch {}
      // agent-status 는 REX_BLOCK 그대로(block:<id>.json) 남긴다. 키는 접두 없는 블록 id 로 맞춘다.
      for (const n of names) if (n.endsWith(".json")) { const v = readJson(path.join(dir, n)); if (v) map.set(shortId(n.slice(0, -5)), v); }
    }
    return { records, statuses };
  }
  const script = 'd="$HOME/.local/state/dotagents"; for k in term agent-status; do for f in "$d/$k"/*.json; do [ -f "$f" ] || continue; printf "%s %s %s\\n" "$k" "$(basename "$f" .json)" "$(tr -d "\\n" < "$f")"; done; done';
  const r = execCapture(machine, ["sh", "-c", script]);
  if (r.status !== 0) throw new TermError(`${machine} 의 상태 파일을 못 읽었다: ${(r.stderr || "").trim() || `exit ${r.status}`}`, r.status || 1);
  for (const line of r.stdout.split("\n")) {
    const m = line.match(/^(term|agent-status) (\S+) (.*)$/);
    if (!m) continue;
    try { (m[1] === "term" ? records : statuses).set(shortId(m[2]), JSON.parse(m[3])); } catch {}
  }
  return { records, statuses };
}
function oneFiles(machine, id) {
  if (!machine) return { record: readJson(recordPath(id)), status: readJson(statusPath(id)) ?? readJson(statusPath(`block:${id}`)) };
  const { records, statuses } = machineFiles(machine);
  return { record: records.get(id) ?? null, status: statuses.get(id) ?? null };
}

// 블록 하나를 rex 로 본다. 없으면 null.
function inspect(machine, target) {
  try {
    const v = rex(machine, ["block", "inspect", target, "--json"], { json: true });
    return v.block ?? null;
  } catch (e) {
    if (e.code === 3) return null;
    throw e;
  }
}

// 사람이 주는 주소는 블록 id, id 끝자리, rex 라벨일 수 있다. 기록이 있으면 rex 를 부르지 않는다.
function resolve(addr) {
  const { machine, id } = parseAddress(addr);
  const files = oneFiles(machine, id);
  if (files.record) return { machine, id, ...files, block: undefined };
  const block = inspect(machine, id);
  if (!block) throw notFound(addr);
  const real = shortId(block.block_id);
  const more = real === id ? files : oneFiles(machine, real);
  return { machine, id: real, ...more, block };
}

function view(machine, id, record, status, block) {
  const finished = record?.finished_ms != null;
  return {
    address: addressOf(machine, id),
    machine: machine ?? thisMachine(),
    name: record?.name ?? block?.label ?? null,
    // Rex 블록 라벨. rex block rename 으로 바뀌면 name(기록)과 다를 수 있다.
    label: block?.label ?? null,
    cwd: record?.cwd ?? null,
    labels: record?.labels ?? {},
    state: finished || !block ? "finished" : "live",
    exit_code: finished ? record.exit_code ?? null : null,
    created_ms: record?.created_ms ?? null,
    finished_ms: record?.finished_ms ?? null,
    sent_ms: record?.sent_ms ?? null,
    status: status ?? null,
    window: shortWindow(block?.window_id ?? record?.window),
    // 블록을 띄운 블록(term run 을 부른 쪽의 REX_BLOCK). 감싼 명령의 pid 는 에이전트가 알린 pid 가 먼저다.
    parent: record?.parent ?? null,
    pid: status?.pid ?? (finished ? null : record?.child_pid ?? null),
  };
}

// ── 명령 ──
export function get(addr) {
  const r = resolve(addr);
  // 끝난 기록이면 블록을 볼 까닭이 없다. 끝나지 않은 기록은 블록이 살아 있는지 본다.
  let block = r.block;
  if (block === undefined) block = r.record?.finished_ms != null ? null : inspect(r.machine, r.id);
  if (!block && !r.record) throw notFound(addr);
  return view(r.machine, r.id, r.record, r.status, block);
}

export function read(addr, { lines } = {}) {
  const { machine, id } = parseAddress(addr);
  let text;
  try {
    text = rex(machine, ["capture", "-b", id, "--trim"], { addr });
  } catch (e) {
    if (e.code !== 3) throw e;
    // 닫힌 블록은 감싸기가 남긴 마지막 화면을 준다.
    if (machine) {
      const r = execCapture(machine, ["sh", "-c", `cat "$HOME/.local/state/dotagents/term/${id.replace(/[^A-Za-z0-9._-]/g, "")}.screen.txt"`]);
      if (r.status !== 0) throw e;
      text = r.stdout;
    } else {
      try { text = fs.readFileSync(screenPath(id), "utf8"); } catch { throw e; }
    }
  }
  if (lines) {
    const all = text.replace(/\n$/, "").split("\n");
    text = all.slice(-lines).join("\n") + "\n";
  }
  return text;
}

export function send(addr, text, { enter = false } = {}) {
  const { machine, id } = parseAddress(addr);
  const sent_ms = Date.now();
  rex(machine, ["send", "-b", id, text], { addr });
  if (enter) rex(machine, ["send-key", "-b", id, "enter"], { addr });
  // 보낸 시각을 남긴다. wait 는 이보다 앞선 idle 을 끝으로 보지 않는다(에이전트가 일을 받기 전의 idle).
  // 주소가 라벨이나 id 끝자리면 실제 블록 id 의 기록에 남긴다.
  if (!machine) try {
    const real = fs.existsSync(recordPath(id)) ? id : shortId(inspect(null, id)?.block_id) || id;
    writeJsonAtomic(recordPath(real), { ...(readJson(recordPath(real)) ?? { id: real }), sent_ms });
  } catch {}
}

// 블록을 닫는다. 감싸기가 끝을 적는다.
export function kill(addr) {
  const { machine, id } = parseAddress(addr);
  rex(machine, ["block", "close", id], { addr });
}

// 끝난 블록의 기록·마지막 화면·상태 파일을 지운다. 살아 있는 블록은 지우지 않는다(먼저 kill).
export function rm(addr) {
  const { machine, id } = parseAddress(addr);
  if (inspect(machine, id)) throw new TermError(`살아 있는 블록은 지우지 않는다: ${addr}. 먼저 term kill`, 1);
  const safe = id.replace(/[^A-Za-z0-9._-]/g, "");
  if (machine) {
    const r = execCapture(machine, ["sh", "-c", `d="$HOME/.local/state/dotagents"; rm -f "$d/term/${safe}.json" "$d/term/${safe}.screen.txt" "$d/agent-status/${safe}.json" "$d/agent-status/block:${safe}.json"`]);
    if (r.status !== 0) throw new TermError(`${machine} 에서 못 지웠다: ${(r.stderr || "").trim() || `exit ${r.status}`}`, r.status || 1);
    return;
  }
  for (const f of [recordPath(safe), screenPath(safe), statusPath(safe), statusPath(`block:${safe}`)]) fs.rmSync(f, { force: true });
}

export function keys(addr, list) {
  const { machine, id } = parseAddress(addr);
  if (!list.length) throw new TermError("쓰는 법: term keys <address> 키…", 2);
  rex(machine, ["send-key", "-b", id, ...list], { addr });
}

// Rex 앱(kind app) 클라이언트 id. client ls 가 안 되면(옛 rex) 빈 것으로 본다.
// 앱의 session_ids 는 앱이 아는 세션 전부라 어느 세션을 화면에 띄웠는지는 알려 주지 않는다.
function appClients(machine) {
  try {
    const clients = rex(machine, ["client", "ls", "--json"], { json: true }).clients;
    return new Set((Array.isArray(clients) ? clients : []).filter((c) => c.info?.kind === "app").map((c) => c.client_id));
  } catch { return new Set(); }
}

// 앱이 그 세션에서 연 블록(owner 가 앱)이 있으면 주인이 그 세션을 화면에 띄워 쓰고 있다.
function usedByApp(machine, sessionId) {
  const apps = appClients(machine);
  if (!apps.size) return false;
  try {
    return (rex(machine, ["block", "ls", "-s", sessionId, "--json", "--short=false"], { json: true }).blocks ?? []).some((b) => apps.has(b.owner));
  } catch { return false; }
}

// 라벨이 label 인 세션의 id. 없으면 만든다. rex 는 새 세션을 앱에 띄우지 않는다.
// 다만 앱은 띄운 세션이 닫히면 남은 세션으로 옮겨 간다(2026-12-15: 다른 기기 앱이 주인 세션을 닫자 맥 앱이 q-workers 를 띄웠다).
// 그러면 일꾼 블록이 주인 창에 탭으로 뜬다. 앱이 블록을 연 세션은 주인 것으로 보고 main 으로 이름을 바꾼 뒤 새 세션을 만든다.
// 같은 라벨이 둘이면 -s 라벨은 모호하다고 실패하므로 id 를 준다. 만들 때 생기는 빈 셸 블록은 닫는다. 블록이 없어도 세션은 남는다.
function sessionId(machine, label) {
  const sessions = rex(machine, ["ls", "--json"], { json: true }).sessions ?? [];
  const found = sessions.find((s) => s.label === label);
  if (found) {
    if (!usedByApp(machine, found.session_id)) return found.session_id;
    const taken = new Set(sessions.map((s) => s.label));
    let home = "main";
    for (let n = 2; taken.has(home); n++) home = `main-${n}`;
    rex(machine, ["session", "rename", found.session_id, home]);
  }
  const made = rex(machine, ["session", "new", label, "--json"], { json: true });
  for (const b of made.initial_windows?.flatMap((w) => w.block_ids ?? []) ?? []) try { rex(machine, ["block", "close", b]); } catch {}
  return made.session_id;
}

export function run(argv, { name, cwd, labels = {}, env = [], on, noParent = false, session } = {}) {
  if (!argv.length) throw new TermError("쓰는 법: term run [--name N] … --json -- 명령…", 2);
  const machine = on && on !== thisMachine() ? on : null;
  const where = cwd ?? (machine ? null : process.cwd());
  const parent = !noParent && !machine && process.env.REX_BLOCK ? shortId(process.env.REX_BLOCK) : null;
  const meta = { name: name ?? null, labels, cwd: where, argv, machine: machine ?? thisMachine(), parent };
  // 다른 기기에서는 그 기기의 term 이 감싼다. install.sh 가 ~/.local/bin/term 에 건다.
  // 그 블록의 PATH 에 ~/.local/bin 이 없어도(ssh 비대화형 셸·systemd) 찾게 앞에 붙인다.
  const wrapper = machine
    ? (process.env.TERM_REMOTE_CMD ? [process.env.TERM_REMOTE_CMD] : ["sh", "-c", 'PATH="$HOME/.local/bin:$PATH"; exec term "$@"', "term"])
    : [process.execPath, SELF];
  const args = ["run", "--json", "--focus=false"];
  if (session) args.push("-s", sessionId(machine, session));
  if (name) args.push("--label", name);
  if (where) args.push("--cwd", where);
  for (const e of env) args.push("--env", e);
  args.push("--", ...wrapper, "__wrap", Buffer.from(JSON.stringify(meta)).toString("base64url"), "--", ...argv);
  const created_ms = Date.now();
  const out = rex(machine, args, { json: true });
  const id = shortId(out.block_ids?.[0]);
  if (!id) throw new TermError("rex run 이 블록 id 를 내지 않았다");
  if (!machine) {
    // 감싸기가 먼저 썼으면 그대로 둔다. 감싸기가 뜨기 전에 get 해도 이름·라벨이 보이게 한다.
    try {
      fs.mkdirSync(path.dirname(recordPath(id)), { recursive: true });
      fs.writeFileSync(recordPath(id), JSON.stringify({ id, ...meta, window: shortWindow(out.window_id), created_ms, finished_ms: null, exit_code: null }) + "\n", { flag: "wx" });
    } catch {}
  }
  return { address: addressOf(machine, id), name: name ?? null, window: shortWindow(out.window_id) };
}

// Rex 블록 안에서 도는 감싸기. 시작과 끝을 기록하고 명령의 종료 코드로 끝난다.
export function wrap(metaB64, argv) {
  const id = shortId(process.env.REX_BLOCK);
  let meta = {};
  try { meta = JSON.parse(Buffer.from(metaB64, "base64url").toString("utf8")); } catch {}
  const file = id ? recordPath(id) : null;
  const write = (more) => { if (file) try { writeJsonAtomic(file, { ...(readJson(file) ?? {}), id, ...meta, ...more }); } catch {} };
  const before = file ? readJson(file) : null;
  write({ created_ms: before?.created_ms ?? Date.now(), started_ms: Date.now(), finished_ms: null, exit_code: null, pid: process.pid });
  return new Promise((done) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: "inherit" });
    if (child.pid) write({ child_pid: child.pid });
    // Ctrl-C 는 프로세스 묶음 전체에 간다. 감싸기는 견디고 자식의 끝을 기다린다.
    process.on("SIGINT", () => {});
    for (const sig of ["SIGTERM", "SIGHUP"]) process.on(sig, () => { try { child.kill(sig); } catch {} });
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      write({ finished_ms: Date.now(), exit_code: code });
      if (id) {
        // 블록이 닫혀도 term read 가 마지막 화면을 줄 수 있게 남긴다.
        const r = spawnSync(rexBin(), ["capture", "-b", id, "--trim"], { encoding: "utf8", timeout: 5000 });
        if (r.status === 0 && r.stdout) try { fs.writeFileSync(screenPath(id), r.stdout); } catch {}
      }
      done(code);
    };
    child.on("error", (e) => { process.stderr.write(`term: ${argv[0]}: ${e.message}\n`); finish(127); });
    child.on("exit", (code, sig) => finish(code ?? 128 + (os.constants.signals[sig] ?? 0)));
  });
}

function knownMachines() {
  try { return fs.readFileSync(machinesFile(), "utf8").split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean); }
  catch { return []; }
}

// rex hosts 와 machines.txt 의 기기, 그리고 이 기기. rex hosts 에 없는 기기는 unreachable 이다.
export function machines() {
  const self = thisMachine();
  const hosts = (rex(null, ["hosts", "list", "--json"], { json: true }).hosts ?? []).map((h) => h.host?.label ?? h.label).filter(Boolean);
  const checked = new Map();
  if (hosts.length) {
    for (const h of rex(null, ["hosts", "check", "--json", "--timeout", "5s"], { json: true, timeout: 20000 }).hosts ?? []) checked.set(String(h.label).toLowerCase(), h);
  }
  const out = [{ name: self, state: "connected", this: true }];
  const seen = new Set([self.toLowerCase()]);
  for (const name of [...hosts, ...knownMachines()]) {
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    if (!hosts.includes(name)) { out.push({ name, state: "unreachable", why: "rex hosts 에 없다" }); continue; }
    const c = checked.get(name.toLowerCase());
    if (c?.status === "reachable") out.push({ name, state: "connected" });
    else out.push({ name, state: "unreachable", why: c ? [c.status, c.detail].filter(Boolean).join(": ") : "hosts check 에 없다" });
  }
  return out;
}

function blocksOn(machine) {
  const sessions = rex(machine, ["ls", "--json"], { json: true }).sessions ?? [];
  const blocks = [];
  for (const s of sessions) {
    for (const b of rex(machine, ["block", "ls", "-s", s.session_id, "--json", "--short=false"], { json: true }).blocks ?? []) {
      if (b.creator_name && b.creator_name !== "com.superlogical.terminal") continue;
      blocks.push({ ...b, session: s.label ?? s.session_id });
    }
  }
  return blocks;
}

// finished: 블록이 닫힌 기록도 끝난 것으로 더한다. 띄운 순서(created_ms)로 뒤에 붙는다.
function terminalsOn(machine, { finished = false } = {}) {
  const blocks = blocksOn(machine);
  let files = { records: new Map(), statuses: new Map() };
  try { files = machineFiles(machine); } catch (e) { if (!machine) throw e; }
  const out = blocks.map((b) => {
    const id = shortId(b.block_id);
    return { ...view(machine, id, files.records.get(id), files.statuses.get(id), b), session: b.session };
  });
  if (finished) {
    const live = new Set(blocks.map((b) => shortId(b.block_id)));
    const gone = [...files.records].filter(([id]) => !live.has(id)).sort(([, a], [, b]) => (a.created_ms ?? 0) - (b.created_ms ?? 0));
    for (const [id, rec] of gone) out.push({ ...view(machine, id, rec, files.statuses.get(id), null), session: null });
  }
  return out;
}

export function ls({ allMachines = false, label, finished = false } = {}) {
  const ms = machines();
  let terminals = terminalsOn(null, { finished });
  if (allMachines) {
    for (const m of ms) {
      if (m.this || m.state !== "connected") continue;
      try { terminals = terminals.concat(terminalsOn(m.name, { finished })); }
      catch (e) { m.state = "unreachable"; m.why = e.message; }
    }
  }
  if (label) {
    const [k, ...v] = label.split("=");
    terminals = terminals.filter((t) => (v.length ? t.labels[k] === v.join("=") : k in t.labels));
  }
  return { terminals, machines: ms };
}

const shq = (s) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
function sshArgs(machine, argv, interactive) {
  return ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ...(interactive ? [] : ["-n"]), machine, argv.map(shq).join(" ")];
}
const sshBin = () => process.env.TERM_SSH || "ssh";

// 다른 기기에서 명령 하나를 돌리고 출력을 받는다(상태 파일 읽기용).
function execCapture(machine, argv) {
  const r = spawnSync(sshBin(), sshArgs(machine, argv, false), { encoding: "utf8", timeout: 30000 });
  if (r.error?.code === "ENOENT") throw new TermError(`ssh 를 찾지 못했다 (${sshBin()})`, 127);
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error?.message ?? "") };
}

// 그 기기에서 명령을 돌린다. 출력은 그대로 흐르고 종료 코드를 잇는다. 이 기기면 바로 돈다.
export function exec(machine, argv, { interactive = false } = {}) {
  if (!argv.length) throw new TermError("쓰는 법: term exec --on <기기> [-i] -- 명령…", 2);
  const local = !machine || machine === thisMachine();
  const [bin, args] = local ? [argv[0], argv.slice(1)] : [sshBin(), sshArgs(machine, argv, interactive)];
  const r = spawnSync(bin, args, { stdio: [interactive || local ? "inherit" : "ignore", "inherit", "inherit"] });
  if (r.error?.code === "ENOENT") throw new TermError(`${bin} 를 찾지 못했다`, 127);
  if (r.error) throw new TermError(r.error.message);
  return r.status ?? 128 + (os.constants.signals[r.signal] ?? 0);
}

// 끝나거나 status 가 idle 이 될 때까지 기다린다. term send 뒤면 보낸 뒤에 쓴 idle 만 센다. 시간이 다 되면 124.
export async function wait(addrs, { timeoutSec, pollMs = Number(process.env.TERM_POLL_MS || 1000) } = {}) {
  if (!addrs.length) throw new TermError("쓰는 법: term wait <address>… [--timeout 초]", 2);
  addrs = [...new Set(addrs)];
  const until = timeoutSec ? Date.now() + timeoutSec * 1000 : Infinity;
  const done = new Map();
  for (;;) {
    for (const a of addrs) {
      if (done.has(a)) continue;
      const v = get(a);
      if (v.state === "finished" || (v.status?.status === "idle" && !(v.sent_ms && new Date(v.status.at).getTime() < v.sent_ms))) done.set(a, v);
    }
    if (done.size === addrs.length) return { ok: true, terminals: addrs.map((a) => done.get(a)) };
    if (Date.now() >= until) return { ok: false, terminals: addrs.map((a) => done.get(a) ?? get(a)) };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

// ── 명령줄 ──
const HELP = `term — Rex 블록을 다루는 어댑터
  term run [--name N] [--cwd D] [--label k=v]… [--env K=V]… [--on 기기] [--session 이름] [--no-parent] [--json] -- 명령…
  term get <address> [--json]
  term read <address> [--lines N]
  term send <address> <글> [--enter]
  term keys <address> 키…            (enter, esc, tab, up, ctrl+c, a …)
  term kill <address>                블록을 닫는다
  term rm <address>                  끝난 블록의 기록을 지운다
  term ls [--all-machines] [--finished] [--label k[=v]] [--json]
  term machines [--json]
  term exec --on <기기> [-i] -- 명령…
  term wait <address>… [--timeout 초] [--json]
address 는 <블록 id> 또는 <기기>/<블록 id> 다.`;

function parseFlags(args, spec) {
  const flags = {}, rest = [];
  let tail = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") { tail = args.slice(i + 1); break; }
    const [k, inline] = a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, undefined];
    if (k in spec) {
      const kind = spec[k];
      if (kind === "bool") { flags[k] = true; continue; }
      const v = inline ?? args[++i];
      if (v === undefined) throw new TermError(`${k} 에 값이 없다`, 2);
      if (kind === "list") (flags[k] ??= []).push(v); else flags[k] = v;
      continue;
    }
    if (a.startsWith("-") && a.length > 1 && !/^-\d/.test(a)) throw new TermError(`모르는 옵션: ${a}`, 2);
    rest.push(a);
  }
  return { flags, rest, tail };
}

const print = (v) => process.stdout.write(JSON.stringify(v, null, 2) + "\n");

export async function main(argv) {
  const [cmd, ...args] = argv;
  switch (cmd) {
    case "__wrap": {
      const sep = args.indexOf("--");
      return wrap(args[0], args.slice(sep + 1));
    }
    case "run": {
      const { flags, tail } = parseFlags(args, { "--name": "one", "--cwd": "one", "--label": "list", "--env": "list", "--on": "one", "--no-parent": "bool", "--session": "one", "--json": "bool" });
      const labels = {};
      for (const l of flags["--label"] ?? []) { const [k, ...v] = l.split("="); labels[k] = v.join("="); }
      const r = run(tail ?? [], { name: flags["--name"], cwd: flags["--cwd"], labels, env: flags["--env"] ?? [], on: flags["--on"], noParent: !!flags["--no-parent"], session: flags["--session"] });
      if (flags["--json"]) print(r); else process.stdout.write(r.address + "\n");
      return 0;
    }
    case "get": {
      const { flags, rest } = parseFlags(args, { "--json": "bool" });
      if (!rest[0]) throw new TermError("쓰는 법: term get <address> --json", 2);
      const v = get(rest[0]);
      if (flags["--json"]) print(v); else process.stdout.write(`${v.address} ${v.state}${v.exit_code != null ? ` exit ${v.exit_code}` : ""} ${v.name ?? ""}\n`);
      return 0;
    }
    case "read": {
      const { flags, rest } = parseFlags(args, { "--lines": "one" });
      if (!rest[0]) throw new TermError("쓰는 법: term read <address> [--lines N]", 2);
      process.stdout.write(read(rest[0], { lines: flags["--lines"] ? Number(flags["--lines"]) : undefined }));
      return 0;
    }
    case "send": {
      const { flags, rest } = parseFlags(args, { "--enter": "bool" });
      if (rest.length < 2) throw new TermError("쓰는 법: term send <address> <글> [--enter]", 2);
      send(rest[0], rest.slice(1).join(" "), { enter: !!flags["--enter"] });
      return 0;
    }
    case "keys": {
      if (!args[0]) throw new TermError("쓰는 법: term keys <address> 키…", 2);
      keys(args[0], args.slice(1));
      return 0;
    }
    case "kill": case "rm": {
      if (!args[0]) throw new TermError(`쓰는 법: term ${cmd} <address>`, 2);
      (cmd === "kill" ? kill : rm)(args[0]);
      return 0;
    }
    case "ls": {
      const { flags } = parseFlags(args, { "--all-machines": "bool", "--all": "bool", "--finished": "bool", "--json": "bool", "--label": "one" });
      const v = ls({ allMachines: !!(flags["--all-machines"] || flags["--all"]), label: flags["--label"], finished: !!flags["--finished"] });
      if (flags["--json"]) print(v);
      else for (const t of v.terminals) process.stdout.write(`${t.address}\t${t.state}\t${t.status?.status ?? "-"}\t${t.name ?? ""}\t${t.cwd ?? ""}\n`);
      return 0;
    }
    case "machines": {
      const { flags } = parseFlags(args, { "--json": "bool" });
      const v = machines();
      if (flags["--json"]) print({ machines: v });
      else for (const m of v) process.stdout.write(`${m.name}\t${m.state}${m.why ? `\t${m.why}` : ""}\n`);
      return 0;
    }
    case "exec": {
      const { flags, tail } = parseFlags(args, { "--on": "one", "-i": "bool" });
      if (!flags["--on"]) throw new TermError("쓰는 법: term exec --on <기기> [-i] -- 명령…", 2);
      return exec(flags["--on"], tail ?? [], { interactive: !!flags["-i"] });
    }
    case "wait": {
      const { flags, rest } = parseFlags(args, { "--timeout": "one", "--json": "bool" });
      const r = await wait(rest, { timeoutSec: flags["--timeout"] ? Number(flags["--timeout"]) : undefined });
      if (flags["--json"]) print(r.terminals);
      else for (const t of r.terminals) process.stdout.write(`${t.address} ${t.state}${t.exit_code != null ? ` exit ${t.exit_code}` : ""}${t.status?.status ? ` ${t.status.status}` : ""}\n`);
      return r.ok ? 0 : 124;
    }
    case undefined: case "help": case "-h": case "--help":
      process.stdout.write(HELP + "\n");
      return 0;
    default:
      throw new TermError(`모르는 명령: ${cmd}\n${HELP}`, 2);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code ?? 0),
    (e) => { process.stderr.write(`term: ${e.message}\n`); process.exit(e instanceof TermError ? e.code : 1); },
  );
}
