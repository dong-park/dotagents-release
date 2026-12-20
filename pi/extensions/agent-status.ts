// Rex 블록 안의 pi 가 자기 상태를 파일에 남긴다. 큐 관제판과 위임 스킬이 읽는다.
// dotagents pi/extensions/ 에서 ~/.pi/agent/extensions/ 로 링크된다 (install.sh 구성 요소 pi-config).
//
// REX_BLOCK 이 있을 때만 ~/.local/state/dotagents/agent-status/<REX_BLOCK>.json 에
// {status, at, message, pid, session, turn} 을 쓴다. turn 은 끝낸 턴 수다(막 뜬 idle 과 턴을 마친 idle 을 가른다). 읽는 쪽은 tools/term 이다.
//   agent_start → working, agent_end → idle, 오류로 끝난 턴 → error(message=오류 글),
//   ask_user·plan_mode_question 실행 중 → blocked(message=질문 제목), 프로세스 종료 → 파일 삭제.
// 블록 안에서 띄운 하위 pi(pi-role 등)도 REX_BLOCK 을 물려받는다. 파일 주인이 살아 있는 다른 pid 면 쓰지 않는다.
// @ts-nocheck

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const QUESTION_TOOLS = new Set(["ask_user", "plan_mode_question"]);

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

  function owned() {
    try {
      const cur = JSON.parse(fs.readFileSync(file, "utf8"));
      return cur.pid === pid || !alive(cur.pid);
    } catch { return true; }
  }

  function write(status, message = null) {
    try {
      if (!owned()) return;
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ status, at: now(), message, pid, session, turn }));
      fs.renameSync(tmp, file);
    } catch {}
  }

  function show() {
    const question = [...pending.values()].at(-1);
    if (question !== undefined) write("blocked", question);
    else write(base);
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
    session_start(_e, ctx) { session = sessionOf(ctx); show(); },
    agent_start(_e, ctx) { session = sessionOf(ctx); base = "working"; show(); },
    agent_end(e) {
      pending.clear();
      turn++;
      const err = runError(e?.messages);
      base = err ? "error" : "idle";
      write(base, err);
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
  for (const name of ["session_start", "agent_start", "agent_end", "tool_execution_start", "tool_execution_end"]) {
    pi.on(name, (event, ctx) => s[name](event, ctx));
  }
}
