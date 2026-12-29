// Rex 블록 안의 pi 가 자기 상태를 파일에 남긴다. 큐 관제판과 위임 스킬이 읽는다.
// dotagents pi/extensions/ 에서 ~/.pi/agent/extensions/ 로 링크된다 (install.sh 구성 요소 pi-config).
//
// REX_BLOCK 이 있을 때만 ~/.local/state/dotagents/agent-status/<REX_BLOCK>.json 에
// {status, at, message, pid, session, turn, aborted} 를 쓴다. aborted 는 Esc 로 멈춘 턴이다. turn 은 끝낸 턴 수다(막 뜬 idle 과 턴을 마친 idle 을 가른다). 읽는 쪽은 tools/term 이다.
// jobs 는 끝나기를 기다리는 백그라운드 작업의 명령들이다. 켜 두는 서버는 없다. idle 인데 jobs 가 있으면 작업이 끝난 뒤 턴이 또 열린다. 읽는 쪽은 tools/side 다.
//   agent_start → working, agent_settled → idle, 오류로 끝난 턴 → error(message=오류 글). agent_end 는 자동 재시도 전에도 오므로 끝으로 보지 않는다.
//   ask_user·plan_mode_question 실행 중 → blocked(message=질문 제목), 프로세스 종료 → 파일 삭제.
// 블록 안에서 띄운 하위 pi(pi-role 등)도 REX_BLOCK 을 물려받는다. 파일 주인이 살아 있는 다른 pid 면 쓰지 않는다.
// @ts-nocheck

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const QUESTION_TOOLS = new Set(["ask_user", "plan_mode_question"]);

// 작업이 끝나고 그 결과로 다음 턴이 열리기까지의 틈. 끈 작업은 턴을 열지 않으므로 이만큼만 기다리고 비운다.
export const HOLD_MS = 3000;

export function statusDir(home = os.homedir()) {
  return path.join(home, ".local", "state", "dotagents", "agent-status");
}

export function questionTitle(args) {
  const first = Array.isArray(args?.questions) ? args.questions[0] : undefined;
  const text = args?.title || first?.prompt || first?.question || "Waiting for answer";
  return String(text).split("\n")[0].slice(0, 120);
}

// 이 실행의 마지막 assistant 메시지가 오류로 끝났으면 그 글을 준다.
export function runError(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m?.role !== "assistant") continue;
    if (m.stopReason !== "error") return null;
    return String(m.errorMessage || "error").split("\n")[0].slice(0, 200);
  }
  return null;
}

// pi-ask 는 ctx.ui.custom 에 blocked 를 넘기지 않아 질문 중에도 pi 가 Rex 에 working 으로 알린다(OSC 7501).
// 질문 도구가 도는 동안 띄운 custom 창에 blocked 를 넣어 pi 가 question 으로 알리게 한다.
const WRAPPED = Symbol.for("dotagents.agent-status.custom");
export function reportQuestionDialogs(ui, asking) {
  if (!ui || typeof ui.custom !== "function" || ui.custom[WRAPPED]) return;
  const custom = ui.custom;
  const wrapped = (factory, options) => {
    const message = [...asking.values()].at(-1);
    if (message === undefined || options?.blocked) return custom(factory, options);
    return custom(factory, { ...options, blocked: { kind: "question", message } });
  };
  wrapped[WRAPPED] = true;
  ui.custom = wrapped;
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

// 시험에서 block·dir·pid·onExit 를 바꿔 끼운다.
export function createAgentStatus({ block = process.env.REX_BLOCK, dir = statusDir(), pid = process.pid, now = () => new Date().toISOString(), onExit = (fn) => process.once("exit", fn) } = {}) {
  if (!block) return null;
  const file = path.join(dir, `${String(block).replaceAll("/", "_")}.json`);
  const pending = new Map();
  let base = "idle";
  let session = null;
  let turn = 0;
  let failed = null;
  let aborted = false;
  let jobs = [];
  let hold = null;
  let shown = null;

  function owned() {
    try {
      const cur = JSON.parse(fs.readFileSync(file, "utf8"));
      return cur.pid === pid || !alive(cur.pid);
    } catch { return true; }
  }

  function write(status, message = null, at = now()) {
    shown = [status, message, at];
    try {
      if (!owned()) return;
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ status, at, message, pid, session, turn, aborted, jobs }));
      fs.renameSync(tmp, file);
    } catch {}
  }

  function show() {
    const question = [...pending.values()].at(-1);
    if (question !== undefined) write("blocked", question);
    else write(base);
  }

  // 작업만 바뀌었으므로 at 은 그 상태가 시작된 때로 둔다.
  function setJobs(list) {
    clearTimeout(hold);
    hold = null;
    jobs = list;
    if (shown) write(...shown);
  }

  function remove() {
    try { if (owned()) fs.unlinkSync(file); } catch {}
  }

  function sessionOf(ctx) {
    try { return ctx?.sessionManager?.getSessionFile?.() ?? session; } catch { return session; }
  }

  onExit(remove);

  return {
    file,
    remove,
    session_start(_e, ctx) { setJobs([]); session = sessionOf(ctx); show(); },
    agent_start(_e, ctx) { if (hold) setJobs([]); session = sessionOf(ctx); base = "working"; failed = null; aborted = false; show(); },
    agent_end(e) {
      pending.clear();
      failed = runError(e?.messages);
      show();
    },
    agent_settled(e) {
      turn++;
      aborted = Boolean(e?.aborted);
      base = failed ? "error" : "idle";
      write(base, failed);
    },
    jobs(list) {
      const next = (Array.isArray(list) ? list : []).map((job) => String(job?.command ?? "").slice(0, 200));
      if (next.length || !jobs.length) return setJobs(next);
      hold ??= setTimeout(() => setJobs([]), HOLD_MS);
      hold.unref?.();
    },
    tool_execution_start(e) {
      if (!QUESTION_TOOLS.has(e?.toolName) || pending.has(e.toolCallId)) return;
      pending.set(e.toolCallId, questionTitle(e.args));
      show();
    },
    tool_execution_end(e) {
      if (!pending.delete(e?.toolCallId)) return;
      show();
    },
  };
}

export default function (pi) {
  const key = Symbol.for("dotagents.agent-status");
  // 확장을 다시 불러와도 같은 프로세스는 상태 하나와 종료 처리 하나만 갖는다.
  const s = globalThis[key] ?? (globalThis[key] = createAgentStatus());
  const asking = new Map();
  // tool_call 은 도구 실행 전에 끝까지 기다려 주므로 창이 뜨기 전에 감싼다.
  pi.on("tool_call", (event, ctx) => {
    if (!QUESTION_TOOLS.has(event?.toolName)) return;
    asking.set(event.toolCallId, questionTitle(event.input));
    try { reportQuestionDialogs(ctx.ui, asking); } catch {}
  });
  pi.on("tool_execution_end", (event) => { asking.delete(event?.toolCallId); });
  pi.on("agent_end", () => { asking.clear(); });
  if (!s) return;
  pi.events?.on("pi-background:jobs", (list) => s.jobs(list));
  for (const name of ["session_start", "agent_start", "agent_end", "agent_settled", "tool_execution_start", "tool_execution_end"]) {
    pi.on(name, (event, ctx) => s[name](event, ctx));
  }
}
