// @ts-nocheck
// 의존성 그래프 계획을 pi 대화에 네모칸 체크리스트로 그린다.
// 계획은 도구 결과의 details.plan 에만 둔다. 파일을 만들지 않는다. 세션을 다시 열거나 가지를 옮기면 그 가지의 마지막 결과로 되살린다.
// 값: { v: 1, title, nodes: [{ id, name, deps, st, ac?, ev? }] }. st 는 TODO·WORKING·UNVERIFIED·PASS·FAIL 이다.
// Ready 는 저장하지 않는다. 선행 노드가 모두 PASS 인 TODO 노드다.
// w 는 백그라운드 작업의 진행 로그다. { file, total, match }. 그릴 때마다 로그에서 match 가 든 줄을 세어 이름 옆에 보인다.

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";

const TOOL = "plan_graph";
const STATUSES = ["TODO", "WORKING", "UNVERIFIED", "PASS", "FAIL"];
const WATCH = {
  type: "object",
  description: "백그라운드 작업의 진행 로그. 박스가 로그에서 match 가 든 줄을 세어 '센 수/total' 로 보이고, 덜 끝났으면 쉬는 동안에도 다시 그린다.",
  properties: {
    file: { type: "string", description: "진행 로그 절대 경로" },
    total: { type: "number", description: "끝날 때 셀 줄 수" },
    match: { type: "string", description: "완료 줄에 든 글자. 기본값은 DONE" },
  },
  required: ["file", "total"],
};

const PARAMETERS = {
  type: "object",
  properties: {
    title: { type: "string", description: "계획 이름. 몇 단어로 쓴다." },
    nodes: {
      type: "array",
      description: "계획 전체를 선언한다. 이미 있는 계획은 이 값으로 바뀐다.",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "N1 처럼 바뀌지 않는 ID" },
          name: { type: "string", description: "노드 이름. 몇 단어로 쓴다." },
          depends_on: { type: "array", items: { type: "string" }, description: "먼저 PASS 여야 하는 노드 ID" },
          status: { type: "string", enum: STATUSES, description: "기본값은 TODO" },
          done_when: { type: "string", description: "완료 조건 한 줄" },
          evidence: { type: "string", description: "검증 결과 한 줄" },
          watch: WATCH,
        },
        required: ["id", "name"],
      },
    },
    update: {
      type: "array",
      description: "있는 노드의 상태나 검증 결과만 바꾼다.",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          status: { type: "string", enum: STATUSES },
          evidence: { type: "string", description: "검증 결과 한 줄" },
          watch: WATCH,
        },
        required: ["id"],
      },
    },
    clear: { type: "boolean", description: "계획 표시를 지운다." },
  },
};

/** 선행 노드가 모두 PASS 인 TODO 노드의 ID. */
export function readyIds(plan) {
  if (!plan) return [];
  const st = new Map(plan.nodes.map((n) => [n.id, n.st]));
  return plan.nodes.filter((n) => n.st === "TODO" && n.deps.every((d) => st.get(d) === "PASS")).map((n) => n.id);
}

const watchOf = (w) => {
  if (!w.file || !(w.total > 0)) throw new Error("watch 에는 file 과 0보다 큰 total 이 있어야 한다.");
  return { file: w.file.replace(/^~(?=\/)/, homedir()), total: w.total, match: w.match || "DONE" };
};

const counted = new Map();
/** 진행 로그에서 match 가 든 줄 수. 로그가 없으면 null. 파일이 바뀌지 않았으면 앞서 센 값을 쓴다. */
export function watchCount(w) {
  try {
    const s = statSync(w.file);
    const key = `${w.file}\0${w.match}`;
    const seen = counted.get(key);
    if (seen && seen.mtime === s.mtimeMs && seen.size === s.size) return seen.n;
    const n = readFileSync(w.file, "utf8").split("\n").filter((l) => l.includes(w.match)).length;
    counted.set(key, { mtime: s.mtimeMs, size: s.size, n });
    return n;
  } catch {
    return null;
  }
}
const unfinished = (n) => {
  if (!n.w) return false;
  const c = watchCount(n.w);
  return c !== null && c < n.w.total;
};
/** 진행 로그를 세는 노드 중 덜 끝난 것이 있는가. */
export const watching = (plan) => !!plan?.nodes.some(unfinished);

/** 도구 인자를 지금 계획에 적용한 새 계획. 지우면 null 이다. 잘못된 인자는 던진다. */
export function applyPlan(current, params) {
  if (params.clear) return null;
  if (!params.nodes && !params.update) throw new Error("nodes, update, clear 중 하나를 줘야 한다.");
  let plan = current;
  if (params.nodes) {
    const ids = params.nodes.map((n) => n.id);
    const twice = ids.find((id, i) => ids.indexOf(id) !== i);
    if (twice) throw new Error(`노드 ID가 겹친다: ${twice}`);
    const nodes = params.nodes.map((n) => {
      const missing = (n.depends_on ?? []).find((d) => !ids.includes(d));
      if (missing) throw new Error(`${n.id} 의 depends_on 에 없는 노드가 있다: ${missing}`);
      return { id: n.id, name: n.name, deps: n.depends_on ?? [], st: n.status ?? "TODO", ...(n.done_when ? { ac: n.done_when } : {}), ...(n.evidence ? { ev: n.evidence } : {}), ...(n.watch ? { w: watchOf(n.watch) } : {}) };
    });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const state = new Map();
    const visit = (id, path) => {
      if (state.get(id) === 2) return;
      if (state.get(id) === 1) throw new Error(`순환 의존성이 있다: ${[...path, id].join(" → ")}`);
      state.set(id, 1);
      for (const d of byId.get(id).deps) visit(d, [...path, id]);
      state.set(id, 2);
    };
    for (const id of ids) visit(id, []);
    plan = { v: 1, title: params.title ?? current?.title ?? "", nodes };
  } else if (params.title !== undefined && plan) plan = { ...plan, title: params.title };
  if (params.update) {
    if (!plan) throw new Error("계획이 없다. 먼저 nodes 로 선언한다.");
    const nodes = plan.nodes.map((n) => ({ ...n }));
    for (const u of params.update) {
      const node = nodes.find((n) => n.id === u.id);
      if (!node) throw new Error(`없는 노드다: ${u.id}`);
      if (u.status) node.st = u.status;
      if (u.evidence) node.ev = u.evidence;
      if (u.watch) node.w = watchOf(u.watch);
    }
    plan = { ...plan, nodes };
  }
  return plan;
}

/** 모델에게 돌려주는 한 줄. 다음에 시작할 수 있는 노드를 알려 준다. */
export function summary(plan) {
  if (!plan) return "계획이 없다.";
  const ready = readyIds(plan);
  const ids = (st) => plan.nodes.filter((n) => n.st === st).map((n) => n.id);
  const waiting = plan.nodes.filter((n) => n.st === "TODO" && !ready.includes(n.id)).map((n) => n.id);
  const parts = [["FAIL", ids("FAIL")], ["진행", ids("WORKING")], ["검증 전", ids("UNVERIFIED")], ["Ready", ready], ["대기", waiting]]
    .filter(([, list]) => list.length).map(([name, list]) => `${name}: ${list.join(", ")}.`);
  return [`${plan.title ? `${plan.title}: ` : ""}${ids("PASS").length}/${plan.nodes.length} PASS.`, ...parts].join(" ");
}

const MARK = { PASS: ["✓", "success", "dim"], WORKING: ["◐", "accent", "text"], UNVERIFIED: ["◔", "warning", "text"], FAIL: ["✗", "error", "error"], TODO: ["○", "dim", "muted"] };
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const spinFrame = (now = Date.now()) => SPIN[Math.floor(now / 80) % SPIN.length];
const mark = (node, theme, spin = null) => {
  const [base, iconColor, nameColor] = MARK[node.st] ?? MARK.TODO;
  const c = node.w ? watchCount(node.w) : null;
  const live = c !== null && c < node.w.total;
  const icon = live ? spin ?? spinFrame() : node.st === "WORKING" && spin && !node.w ? spin : base;
  const tally = c === null ? "" : ` ${theme.fg("dim", `${c}/${node.w.total}`)}`;
  return `${theme.fg(iconColor, icon)} ${theme.fg(nameColor, node.name)}${tally}`;
};
const count = (plan) => `${plan.nodes.filter((n) => n.st === "PASS").length}/${plan.nodes.length}`;

/** 도구 결과 박스의 줄. 펼치면 노드 아래에 증거와 완료 조건을 단다. spin 을 주면 진행 노드 기호를 그 글자로 바꾼다. */
export function checklistLines(plan, theme, expanded = false, spin = null) {
  if (!plan) return [theme.fg("dim", "계획을 지웠다")];
  const lines = [`${theme.fg("toolTitle", theme.bold(plan.title || "계획"))} ${theme.fg("dim", count(plan))}`];
  for (const n of plan.nodes) {
    lines.push(mark(n, theme, spin));
    if (expanded && n.ev) lines.push(theme.fg("dim", `    증거: ${n.ev}`));
    if (expanded && n.ac) lines.push(theme.fg("dim", `    완료 조건: ${n.ac}`));
  }
  return lines;
}

// 시험은 pi 밖에서 돌아 pi-tui 를 찾지 못한다. 그때는 한글을 두 칸으로 세는 간단한 폭을 쓴다.
let tui = null;
import("@earendil-works/pi-tui").then((m) => (tui = m), () => {});
const plainWidth = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].reduce((w, c) => w + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(c) ? 2 : 1), 0);
const widthOf = (s) => (tui ? tui.visibleWidth(s) : plainWidth(s));
const fit = (s, w) => (tui ? tui.truncateToWidth(s, w) : s);

/** 줄들을 둥근 테두리 네모칸에 넣는다. 칸 폭은 내용에 맞추고 화면 폭을 넘지 않는다. */
const boxed = (source, theme) => ({
  invalidate() {},
  render(width) {
    const list = typeof source === "function" ? source() : source;
    const inner = Math.max(1, Math.min(width - 4, Math.max(...list.map(widthOf))));
    const edge = (s) => theme.fg("borderMuted", s);
    const body = list.map((l) => {
      const t = fit(l, inner);
      return `${edge("│")} ${t}${" ".repeat(Math.max(0, inner - widthOf(t)))} ${edge("│")}`;
    });
    return [edge(`╭${"─".repeat(inner + 2)}╮`), ...body, edge(`╰${"─".repeat(inner + 2)}╯`)];
  },
});
const lines = (list) => ({ invalidate() {}, render: (width) => list.map((l) => fit(l, width)) });

/** 가지의 마지막 plan_graph 결과에 담긴 계획. 지운 뒤면 null 이다. */
export function lastPlan(entries) {
  let plan = null;
  for (const e of entries) {
    const m = e.type === "message" ? e.message : undefined;
    if (m?.role === "toolResult" && m.toolName === TOOL && m.details?.plan !== undefined) plan = m.details.plan;
  }
  return plan;
}

/** 가지의 마지막 실행 끝 카드의 key. 세션을 다시 열면 이 카드 하나만 그린다. */
export function lastCardKey(entries) {
  let key = null;
  for (const e of entries) if (e.type === "custom" && e.customType === TOOL && e.data?.key) key = e.data.key;
  return key;
}

export default function (pi) {
  let current = null;
  // 대화에는 계획 카드를 하나만 그린다. 백그라운드 알림으로 실행이 여러 번 깨어나도 앞 카드는 지우고 맨 아래 카드만 남긴다.
  let shown = null;
  const restore = async (_event, ctx) => {
    const branch = ctx.sessionManager.getBranch();
    current = lastPlan(branch);
    shown = lastCardKey(branch);
  };
  pi.on("session_tree", restore);

  // 백그라운드 작업은 대화가 쉬는 동안에도 끝난다. 빈 위젯으로 TUI 를 받아, 덜 끝난 노드가 있는 동안 화면을 다시 그린다.
  // 다 끝나면 한 번 더 그리고 멈춘다.
  let screen = null;
  let ticker = null;
  let wasWatching = false;
  let ui = null;
  let workingHidden = false;
  const tick = () => {
    const now = watching(current);
    if (now || wasWatching) screen?.requestRender();
    wasWatching = now;
  };
  pi.on("session_start", async (event, ctx) => {
    await restore(event, ctx);
    if (ctx.mode !== "tui" || !ctx.hasUI || typeof ctx.ui?.setWidget !== "function") return;
    ui = ctx.ui;
    workingHidden = false;
    ctx.ui.setWidget("plan-graph:screen", (tui) => {
      screen = tui;
      return { render: () => [], invalidate() {} };
    });
    clearInterval(ticker);
    ticker = setInterval(tick, 200);
    ticker.unref?.();
  });
  pi.on("session_shutdown", async () => {
    clearInterval(ticker);
    ticker = null;
    screen = null;
    ui = null;
  });

  // pi-fold 는 끝난 도구 줄을 접고, 확장이 남긴 카드는 접지 않는다. 그래서 계획은 카드로 보인다.
  // 실행에서 계획이 처음 바뀌면 살아 있는 카드(live)를 하나 남긴다. 이 카드는 실행 동안 지금 계획을 그 자리에서 그리고,
  // 진행 노드 기호를 돌린다. 실행이 끝나면 그 상태로 선다. 다음 실행이 계획을 바꿔 새 카드가 생기면 앞 카드는 지운다.
  // 살아 있는 카드는 이 프로세스에서만 그려진다. 세션을 다시 열 때를 위해 실행 끝에 마지막 계획을 담은 카드(final)를 남긴다.
  // final 카드는 같은 프로세스에서는 살아 있는 카드와 겹치므로 그리지 않는다.
  // 카드는 모델 문맥에 들어가지 않는다.
  const run = Date.now().toString(36);
  let seq = 0;
  let running = false;
  let active = null;
  const frozen = new Map();
  // pi 는 카드 위에 빈 줄을 하나 둔다. 안 보일 카드는 빈 컴포넌트 대신 undefined 를 돌려 빈 줄도 없앤다.
  const cardFor = (d, theme) => {
    if (d.live) {
      if (d.live === active) return boxed(() => checklistLines(current, theme, false, running ? spinFrame() : null), theme);
      if (frozen.has(d.live)) return boxed(checklistLines(frozen.get(d.live), theme), theme);
      return undefined;
    }
    if (d.key && frozen.has(d.key)) return undefined;
    return boxed(checklistLines(d.plan ?? null, theme), theme);
  };
  pi.registerEntryRenderer?.(TOOL, (entry, _options, theme) => {
    const d = entry.data ?? {};
    const id = d.live ?? d.key;
    if (id !== shown || !cardFor(d, theme)) return undefined;
    // 더 새 카드가 생기면 다시 만들 때까지 빈 줄로 그린다.
    return { invalidate() {}, render: (width) => (id === shown ? cardFor(d, theme)?.render(width) ?? [] : []) };
  });
  // 살아 있는 카드가 계획을 그리며 기호를 돌리는 동안에는 pi 의 작업 줄(Working…)을 숨긴다.
  const syncWorking = () => {
    const hide = Boolean(running && current && active && !frozen.has(active));
    if (hide === workingHidden || typeof ui?.setWorkingVisible !== "function") return;
    ui.setWorkingVisible(!hide);
    workingHidden = hide;
  };
  const touch = () => {
    if (active && !frozen.has(active)) return;
    active = `${run}-${++seq}`;
    shown = active;
    pi.appendEntry(TOOL, { live: active });
    // 앞 카드를 다시 만들게 해 카드와 그 위 빈 줄을 함께 지운다.
    screen?.invalidate?.();
    screen?.requestRender?.();
  };
  pi.on("agent_start", async () => {
    running = true;
  });
  pi.on("agent_end", async () => {
    running = false;
    syncWorking();
    if (!active || frozen.has(active)) return;
    frozen.set(active, current);
    pi.appendEntry(TOOL, { plan: current, key: active });
  });

  pi.registerTool({
    name: TOOL,
    label: "Plan graph",
    description: "의존성 그래프로 나눈 계획의 노드와 상태를 대화에 체크리스트로 보인다. nodes 로 계획 전체를 선언한다. update 로 노드의 상태와 검증 결과를 바꾼다. clear 로 지운다. 결과로 Ready 노드를 돌려준다.",
    promptSnippet: "의존성 그래프 계획의 노드 상태를 체크리스트로 보인다",
    promptGuidelines: [
      "의존성 그래프로 나눈 계획이 승인되면 plan_graph 의 nodes 로 선언한다. 그래프로 나누지 않은 작업에는 plan_graph 를 쓰지 않는다.",
      "노드를 시작할 때와 판정이 바뀔 때 plan_graph 의 update 로 알린다. 구현만 끝나고 검증하지 않은 노드는 UNVERIFIED 다.",
      "백그라운드 작업 노드에는 watch 로 진행 로그와 목표 개수를 단다. 박스가 스스로 세므로 완료 줄마다 update 하지 않는다.",
    ],
    parameters: PARAMETERS,
    executionMode: "sequential",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      current = applyPlan(current, params);
      touch();
      syncWorking();
      return { content: [{ type: "text", text: summary(current) }], details: { plan: current } };
    },
    renderCall(args, theme) {
      const what = args.clear ? "지움" : args.nodes ? `선언 ${args.nodes.length}개` : (args.update ?? []).map((u) => `${u.id} ${u.status ?? "증거"}`).join(", ");
      return lines([`${theme.fg("toolTitle", theme.bold(TOOL))} ${theme.fg("muted", what ?? "")}`]);
    },
    renderResult(result, { expanded }, theme) {
      if (result.details?.plan === undefined) return lines([result.content?.[0]?.text ?? ""]);
      return boxed(checklistLines(result.details.plan, theme, expanded), theme);
    },
  });
}
