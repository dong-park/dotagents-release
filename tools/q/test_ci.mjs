// node --test tools/q/test_ci.mjs
// CI 도는 결과 카드는 내 차례가 아니다(dotagents/220). 가짜 gh·없는 term·임시 큐 집만 쓴다. 실제 GitHub 과 ~/.queue 에 닿지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const Q = path.join(HERE, "q.mjs");
const REPO = path.resolve(HERE, "../..");
const URL = "https://github.com/z/a/pull/197";
const BODY = `메모 탭 초안 저장\n완료 조건:\n- [x] 된다 · 시험 3개 통과\n- [x] 또 된다 · 캡처\nPR: ${URL}`;
const min = 60e3;

// 가짜 gh: pr view 는 상태 파일의 PR 을 낸다. 부른 것을 calls 에 남긴다.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("fs"); const p = process.env.Q_FAKE_GH;
const s = JSON.parse(fs.readFileSync(p, "utf8"));
const [a, b, url] = process.argv.slice(2);
s.calls.push(process.argv.slice(2).join(" ")); fs.writeFileSync(p, JSON.stringify(s));
if (a === "pr" && b === "view") { const pr = s.prs[url]; if (!pr) process.exit(1); console.log(JSON.stringify(pr)); process.exit(0); }
process.exit(2);
`;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "q-ci-"));
  const gh = path.join(dir, "gh"), state = path.join(dir, "gh.json");
  fs.writeFileSync(gh, FAKE_GH); fs.chmodSync(gh, 0o755);
  fs.writeFileSync(state, JSON.stringify({ prs: {}, calls: [] }));
  const env = { ...process.env, Q_HOME: path.join(dir, "queue"), Q_GH: gh, Q_FAKE_GH: state, Q_CONTEXT: path.join(dir, "context"),
    Q_REVIEW: "0", Q_SUMMARY: "0", Q_AUTO: "0", Q_CI: "1", Q_PULL_ROOT: path.join(dir, "no-checkout"), PI_CODING_AGENT_DIR: path.join(dir, "pi-agent"),
    // 다른 기기 큐는 term 으로 읽는다. 없는 term 을 줘 실제 기기 카드가 섞이지 않게 한다.
    Q_TERM: "/nonexistent/term" };
  for (const k of ["Q_QUEUE", "Q_ITEM", "BOT_ID", "Q_ROLE", "Q_FROM", "Q_WORKER", "HC_TERMINAL_ID", "HC_SCOPE", "NO_COLOR"]) delete env[k];
  const q = (args, extra = {}) => execFileSync("node", [Q, ...args], { env: { ...env, ...extra }, input: "", encoding: "utf8" });
  const home = env.Q_HOME;
  const card = (queue, id, { body = BODY, due = null, title = "메모 탭 초안 저장" } = {}) => {
    for (const s of ["todo", "inbox", "done", ".run"]) fs.mkdirSync(path.join(home, queue, s), { recursive: true });
    fs.writeFileSync(path.join(home, queue, "inbox", `${id}-c.md`),
      `# ${title}\n\n## 결과 · 2026-12-09 11:00\n\n${body}\n\n리포: z/a\n\n## 완료 조건\n- [ ] 된다\n${due ? `\n## 마감\n${due}\n` : ""}`);
  };
  const pr = (checks, more = {}) => {
    const s = JSON.parse(fs.readFileSync(state, "utf8"));
    s.prs[URL] = { headRefOid: "d9e6cc9e7e14db913f52822b287fe0d50c3a1467", changedFiles: 7, statusCheckRollup: checks, ...more };
    fs.writeFileSync(state, JSON.stringify(s));
  };
  const rec = (queue, id) => JSON.parse(fs.readFileSync(path.join(home, queue, ".run", `${id}.json`), "utf8"));
  const brief = () => JSON.parse(q(["brief", "--json"]));
  const watch = () => JSON.parse(q(["watch", "--once", "--json"]));
  return { dir, env, q, card, pr, rec, brief, watch, calls: () => JSON.parse(fs.readFileSync(state, "utf8")).calls };
}
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const run = (name, startedAt) => ({ __typename: "CheckRun", name, status: "IN_PROGRESS", conclusion: null, startedAt: iso(startedAt) });
const queued = (name) => ({ __typename: "CheckRun", name, status: "QUEUED", conclusion: null, startedAt: null });
const done = (name, conclusion = "SUCCESS") => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion, startedAt: iso(Date.now() - 20 * min), completedAt: iso(Date.now() - 10 * min) });
const KST = (ms) => { const d = new Date(Date.now() + ms + 9 * 3600e3); return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} KST`; };
const refs = (cs) => cs.map((c) => `${c.queue}/${c.id}`);

test("CI 가 도는 결과 카드는 top 과 내 차례에서 빠지고 ci_wait 로만 센다. 관제판은 회색 「CI N분」이다", () => {
  const w = setup();
  w.card("myrepo", "080");
  // AS-IS 캡처 그때: test 도는 중, claude-review 대기.
  w.pr([run("test", Date.now() - 3 * min - 5000), queued("claude-review")]);
  w.q(["tick"]);
  const ci = w.rec("myrepo", "080").ci;
  assert.deepEqual([ci.state, ci.total, ci.done, ci.pending, ci.files, ci.head.slice(0, 7)], ["pending", 2, 0, ["test", "claude-review"], 7, "d9e6cc9"]);
  assert.ok(w.calls().some((c) => c.startsWith(`pr view ${URL} --json headRefOid,statusCheckRollup,changedFiles`)), "러너가 PR 검사를 읽는다");

  const b = w.brief();
  assert.deepEqual(refs(b.top), [], "지금 볼 것이 아니다");
  assert.deepEqual(refs(b.cards), []);
  assert.equal(b.ci_wait, 1);
  assert.deepEqual(refs(b.ci_wait_cards), ["myrepo/080"]);
  assert.equal(b.rest, 0, "나머지 수에도 들지 않는다");
  assert.match(w.q(["brief"]), /CI 기다림 1개 \(myrepo\/080 CI 3분\)/);

  const m = w.watch();
  assert.equal(m.ci_wait, 1);
  const [Qz] = m.queues;
  assert.deepEqual([Qz.queue, Qz.count, Qz.mine, Qz.ci], ["myrepo", 1, 0, 1]);
  assert.deepEqual(Qz.rows.map((r) => [r.id, r.group, r.tail]), [["080", "기다림", "CI 3분"]]);
  const text = w.q(["watch", "--once", "--width", "200"]);
  assert.match(text, /지금 볼 것 0 · 일꾼 차례 0 · CI 기다림 1/);
  assert.match(text, /주인이 할 일 없음 · 1장은 CI 기다림/);
  assert.match(text, /▾ myrepo · 1장 · CI 1\n/);
  assert.match(text, /● 메모 탭 초안 저장 {2}080 {2}CI 3분/);
});

test("검사가 모두 끝나면 다음 갱신에서 돌아온다: 초록은 머지만 남은 카드(머지 무리), 빨강은 내 차례 「CI 실패」", () => {
  const w = setup();
  w.card("a", "010");
  w.pr([run("test", Date.now() - min), queued("lint")]);
  w.q(["tick"]);
  assert.equal(w.brief().ci_wait, 1);

  w.pr([done("test"), done("lint"), done("deploy", "SKIPPED")]);
  w.q(["tick"]);
  let b = w.brief();
  assert.equal(b.ci_wait, undefined, "기다림이 없으면 필드가 없다");
  assert.deepEqual(refs(b.top), [], "CI 초록·검토 주의 없음 PR 은 지금 볼 것이 아니다");
  assert.deepEqual([b.merge_ready, refs(b.merge_ready_cards)], [1, ["a/010"]]);
  let m = w.watch();
  assert.deepEqual(m.queues[0].rows.map((r) => [r.id, r.group, r.tail]), [["010", "머지", null]]);

  w.pr([done("test", "FAILURE"), done("lint")], { headRefOid: "e0e0e0e0e0e0" });
  w.q(["tick"]);
  b = w.brief();
  assert.deepEqual(b.top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/010", 4, "CI 실패"]]);
  assert.deepEqual(b.top[0].ci.failed, ["test"]);
  m = w.watch();
  assert.deepEqual(m.queues[0].rows.map((r) => [r.id, r.group]), [["010", "내 차례"]]);
  assert.match(w.q(["watch", "--once", "--width", "200"]), /1 \[CI 실패\] a\/010/);
});

test("마감 자리 카드는 CI 가 돌아도 top 에 남고 까닭 뒤에 「CI 도는 중」이 붙는다", () => {
  const w = setup();
  w.card("a", "010", { due: KST(5 * 3600e3) });
  w.card("a", "020", { due: KST(-3600e3) });
  w.card("a", "030");
  w.pr([run("test", Date.now() - 2 * min)]);
  w.q(["tick"]);
  const b = w.brief();
  assert.deepEqual(b.top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/020", 3, "마감 지남 · CI 도는 중"], ["a/010", 3, "마감 임박 · CI 도는 중"]]);
  assert.equal(b.ci_wait, 1);
  assert.deepEqual(refs(b.ci_wait_cards), ["a/030"]);
  assert.match(w.q(["brief"]), /1\. \[마감 지남 · CI 도는 중\] a\/020/);
});

test("Q_CI=0 이면 러너가 PR 검사를 읽지 않고 카드는 그대로다. gh 를 못 읽으면 앞 기록을 둔다", () => {
  const w = setup();
  w.card("a", "010");
  w.pr([run("test", Date.now())]);
  w.q(["tick"], { Q_CI: "0" });
  assert.equal(w.calls().length, 0);
  assert.equal(w.brief().top[0].slot, 5);
  w.q(["tick"]);
  assert.equal(w.brief().ci_wait, 1);
  const s = JSON.parse(fs.readFileSync(w.env.Q_FAKE_GH, "utf8")); s.prs = {}; fs.writeFileSync(w.env.Q_FAKE_GH, JSON.stringify(s));
  const out = JSON.parse(w.q(["tick", "--json"]));
  assert.match(out[0].ci_error[0], /^010: #197 /);
  assert.equal(w.brief().ci_wait, 1, "10분 안 기록은 남는다");
  // Q_CI 를 끄면 남은 기록도 쓰지 않는다. 원래 자리로 돌아온다.
  const off = JSON.parse(w.q(["brief", "--json"], { Q_CI: "0" }));
  assert.equal(off.ci_wait, undefined);
  assert.deepEqual(off.top.map((c) => [c.slot, c.reason]), [[5, "PR"]]);
});

// 기록을 바로 고친다: 러너가 읽은 때(at)나 검사가 시작한 때(since).
const age = (w, change) => {
  const p = path.join(w.env.Q_HOME, "a", ".run", "010.json"), r = JSON.parse(fs.readFileSync(p, "utf8"));
  Object.assign(r.ci, change); fs.writeFileSync(p, JSON.stringify(r));
};
test("오래된 CI 기록은 기다림이 아니다: 10분 넘게 묵은 기록·60분 넘게 도는 검사는 내 차례로 돌아오고 「CI 오래 걸림」이다", () => {
  for (const [name, change] of [["gh 실패·러너 멈춤", { at: Date.now() - 11 * min }], ["영영 QUEUED", { since: Date.now() - 61 * min }]]) {
    const w = setup();
    w.card("a", "010");
    w.pr([queued("claude-review")]);
    w.q(["tick"]);
    assert.equal(w.brief().ci_wait, 1, name);
    age(w, change);
    const b = w.brief();
    assert.equal(b.ci_wait, undefined, name);
    assert.deepEqual(b.top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/010", 5, "PR · CI 오래 걸림"]], name);
    assert.match(b.top[0].ci.stale, change.at ? /^기록 11분 묵음$/ : /^61분째 도는 중$/, name);
    const m = w.watch();
    assert.deepEqual(m.queues[0].rows.map((r) => [r.id, r.group, r.tail]), [["010", "내 차례", null]], name);
    assert.equal(m.queues[0].ci, undefined, name);
    assert.match(w.q(["watch", "--once", "--width", "200"]), /1 \[PR · CI 오래 걸림\] a\/010/, name);
    // 다음 tick 에 러너가 다시 읽으면(검사가 아직 짧게 돈다) 다시 기다림이다.
    if (change.at) { w.q(["tick"]); assert.equal(w.brief().ci_wait, 1, "새로 읽으면 다시 기다림"); }
  }
});

test("ciSummary: StatusContext 와 시각 없는 대기 검사", async () => {
  process.env.Q_LIB = "1";
  const Q = await import("./q.mjs").finally(() => { delete process.env.Q_LIB; });
  assert.equal(typeof Q.ciSummary, "function");
  const t = Date.parse("2026-12-09T02:40:00Z");
  const s = Q.ciSummary([{ __typename: "StatusContext", context: "vercel", state: "PENDING", createdAt: "2026-12-09T02:31:00Z" }, done("test")], null, t);
  assert.deepEqual([s.state, s.total, s.done, s.pending, s.since], ["pending", 2, 1, ["vercel"], Date.parse("2026-12-09T02:31:00Z")]);
  const q1 = Q.ciSummary([queued("x")], null, t);
  assert.equal(q1.since, t, "시각이 없으면 처음 본 때부터 센다");
  assert.equal(Q.ciSummary([queued("x")], q1, t + 5 * min).since, t, "다음 tick 에도 처음 본 때를 둔다");
  assert.equal(Q.ciSummary([{ __typename: "StatusContext", context: "c", state: "ERROR" }], null, t).state, "failure");
  assert.equal(Q.ciSummary([], null, t).state, "none");
});

// ---------- 점검 칸 ----------
const { chiefCard, checkCardOf, cols, strip, Board, CARD_W } = await import("./tui.mjs");

test("chiefCard 는 chief card.py 와 같은 줄을 낸다(한글 폭·선택지 상자·막대)", () => {
  const data = { cards: [
    { tag: "[1] 질문 · demo/020", title: "목록은 날짜순, 빈 메모는 숨기기로", meta: ["PR #40", "마감 12/07 18:00"],
      blocks: [{ name: "근거", lines: ["아주 긴 줄은 칸 끝에서 잘려서 말줄임표가 붙는다 — 한글 폭이 두 칸이라 테두리를 넘지 않는다"] },
        { name: "물음", lines: ["목록에도 날짜?"], options: [{ key: "A", rec: true, lines: ["+ 기존 결정 유지"] }, { key: "B", lines: ["날짜는 빼기", "둘째 줄"] }] },
        { name: "점검", checks: [{ label: "CI", done: 7, total: 7, note: "통과" }, { label: "주의", value: "2", ok: false, note: "머리 줄 겹침" }] },
        { name: "판정", lines: ["»미검증«  일꾼이 고치는 중"] }],
      actions: [{ label: "A로 답하기", primary: true }, { label: "B로 답하기" }] },
    { tag: "점검 · myrepo/080", title: "PR #197 · head d9e6cc9", blocks: [{ name: "물음", options: [{ key: "A", lines: ["하나"] }, { key: "B", lines: ["둘"] }, { key: "C", lines: ["셋"] }] }] },
  ] };
  const py = execFileSync("python3", [path.join(REPO, "skills/chief/scripts/card.py")], { input: JSON.stringify(data), encoding: "utf8" }).replace(/\n$/, "");
  assert.equal(data.cards.map((c) => chiefCard(c).join("\n")).join("\n\n"), py);
});

// 결과 카드 하나를 고른 관제판. q watch 의 Board 를 가짜 ctx 로 그린다.
function boardWith(it, { W = 140, H = 46, color = false, stale = false } = {}) {
  const T = Date.parse("2026-12-09T11:41:00+09:00"), real = Date.now;
  Date.now = () => T;
  try {
    const snap = { queues: [{ name: "myrepo", inbox: 1, items: [it] }], cap: 10 };
    const ctx = { self: "m1", localSnap: () => snap, fmt: { hm: (x) => new Date(x).toTimeString().slice(0, 5), when: () => "11:00", span: () => "1분", planLine: () => "" },
      brief: (g) => ({ at: new Date(T).toISOString(), focus: [], machines: { read: ["m1"], failed: [] }, top: [], rest: 0, waiting: 0, worker_turn: 0, worker_turn_cards: [],
        agents: { working: 0, idle: 0, pending: 0, done: 0 }, cards: it.ci?.state === "pending" && !stale ? [] : [{ slot: 5, reason: "PR", machine: "m1", queue: "myrepo", id: it.id, pr: it.pr }], auto: [], auto_rows: [] }),
      model: (g, b) => ({ at: b.at, cards: b.cards, top: b.top, auto_rows: [] }),
      chatLocal: () => ({ items: [], queued: [] }), chatLine: () => "", inboxMark: () => "결과" };
    const b = new Board(ctx, { color });
    b.d.local = snap;
    b.rebuild();
    b.width = W;
    b.select(b.list().rows.findIndex((r) => r.card));
    // 점검 칸은 e 로 펼친 카드 판에 나온다. 펼쳐 두고 그린다.
    b.toggleFold();
    return { b, lines: b.render(W, H).rows.map(strip), right: b.rightPane(Math.max(60, W - 48), H).lines.map(strip) };
  } finally { Date.now = real; }
}
const RES = (o = {}) => ({ id: "080", state: "inbox", kind: "result", top: "결과", title: "메모 탭 초안 저장", short: "메모 탭 초안 저장", at: 0, mtime: 0, summary: "메모 탭 초안 저장",
  pr: URL, repo: "z/myrepo", due: null, questions: [], result_hash: "h0", evidence: "ok", evidence_n: { ok: 2, total: 2 }, caution: null, caution_n: 0, check: null,
  live: false, running: false, talking: false, waiting_on: [], file: "/x/080.md", machine: "m1", queue: "myrepo", ...o });

test("관제판은 들고 있는 다른 기기 기록도 오래됨을 본다: 묵은 도는 중 기록은 노란 내 차례 · 점검 칸 「오래 걸림」", () => {
  const T = Date.parse("2026-12-09T11:41:00+09:00");
  const it = RES({ ci: { pr: URL, head: "d9e6cc9e7e14", state: "pending", total: 1, done: 0, pending: ["claude-review"], failed: [], since: T - 90 * min, files: 7, at: T - min } });
  const { b, lines } = boardWith(it, { stale: true });
  assert.ok(lines.some((l) => /내 차례 +메모 탭 초안 저장 +080 *$/.test(l)), lines.join("\n"));
  assert.ok(!lines.some((l) => /CI 1|CI 90분/.test(l)));
  assert.match(b.checkLines(b.cur(), 54).join("\n"), /CI {6}░░░░░░░ 0\/1 {4}오래 걸림 · 90분째 도는 중/);
  assert.match(b.headLines(b.cur(), 140).map(strip).join("\n"), /CI 오래 걸림 · 90분째 도는 중/);
});

test("결과 카드를 고르면 오른쪽 판 머리 아래 점검·판정 칸이 54칸 테두리 그대로다", () => {
  const T = Date.parse("2026-12-09T11:41:00+09:00");
  const it = RES({ ci: { pr: URL, head: "d9e6cc9e7e14", state: "pending", total: 3, done: 1, pending: ["test", "claude-review"], failed: [], since: T - 3 * min - 5000, files: 7, at: T - min } });
  const { right, lines } = boardWith(it);
  const top = right.findIndex((l) => l.startsWith("┏━ 점검 · myrepo/080"));
  assert.ok(top > 0, "점검 카드가 있다");
  const box = right.slice(top, right.findIndex((l, i) => i > top && l.startsWith("┗")) + 1).map((l) => l.trimEnd());
  assert.deepEqual(box, [
    "┏━ 점검 · myrepo/080 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓",
    "┃ PR #197 · head d9e6cc9                             ┃",
    "┣━ 점검 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┫",
    "┃ CI      ▓▓░░░░░ 1/3    도는 중 3분 · test 외 1     ┃",
    "┃ 파일    ░░░░░░░ 7      범위 판정 전                ┃",
    "┃ 증거    ▓▓▓▓▓▓▓ 2/2    조건마다 있음               ┃",
    "┃ 주의    ▓▓▓▓▓▓▓ 0      없음                        ┃",
    "┣━ 판정 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┫",
    "┃ »판정 없음«  할 일 없음 · CI 끝나면 내 차례        ┃",
    "┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛",
  ]);
  for (const l of box) assert.equal(cols(l), CARD_W, `54칸이다: ${l}`);
  // 같은 판의 목록: 회색 기다림 줄과 「CI 3분」 꼬리, 큐 머리줄 「CI 1」.
  assert.ok(lines.some((l) => /▾ myrepo · 1장 · CI 1/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /기다림 +메모 탭 초안 저장 +080 {2}CI 3분/.test(l)), lines.join("\n"));
});

test("점검 칸: 확인한 카드·CI 실패·주의·CI 없음·좁은 판", () => {
  const T = Date.parse("2026-12-09T11:41:00+09:00");
  const card = (o) => chiefCard(checkCardOf(RES(o), { act: "c로 chief에 머지 맡기기" }, T));
  const ok = card({ ci: { pr: URL, head: "aaaaaaa1", state: "success", total: 3, done: 3, pending: [], failed: [], files: 2 }, check: { verdict: "확인함", memo: "CI 초록, 범위 안, 증거 있음" } });
  assert.match(ok.join("\n"), /CI {6}▓▓▓▓▓▓▓ 3\/3 {4}통과/);
  assert.match(ok.join("\n"), /파일 {4}▓▓▓▓▓▓▓ 2 {6}범위 안 · chief 확인/);
  assert.match(ok.join("\n"), /»확인함« {2}c로 chief에 머지 맡기기/);
  assert.match(ok.join("\n"), /┃ CI 초록, 범위 안, 증거 있음 +┃/);
  const bad = card({ ci: { pr: URL, head: "b", state: "failure", total: 2, done: 2, pending: [], failed: ["test"], files: 2 }, caution: "주의", caution_n: 2, evidence_n: { ok: 1, total: 2 } });
  assert.match(bad.join("\n"), /CI {6}▓▓▓▓░░░ 1\/2 {4}실패 test/);
  assert.match(bad.join("\n"), /주의 {4}░░░░░░░ 2 {6}주의 · --ack 전 머지 못 함/);
  assert.match(bad.join("\n"), /증거 {4}▓▓▓▓░░░ 1\/2 {4}빈 조건 1/);
  assert.match(card({ ci: { pr: URL, head: "c", state: "none", total: 0, done: 0, pending: [], failed: [], files: 1 } }).join("\n"), /CI {6}░░░░░░░ 없음 {3}시험 출력으로 대신/);
  assert.match(card({}).join("\n"), /CI {6}░░░░░░░ - {6}아직 못 읽음/);
  for (const box of [ok, bad]) for (const l of box) assert.equal(cols(l), CARD_W);
  // 판이 54칸보다 좁으면 점검 칸이 판 폭을 따른다. 40칸 창의 판 폭인 39칸까지다. 그보다 좁으면 그리지 않는다(테두리를 자르지 않는다).
  const { b } = boardWith(RES({ ci: { pr: URL, head: "c", state: "success", total: 1, done: 1, pending: [], failed: [], files: 1 } }));
  assert.equal(b.checkLines(b.cur(), 38).length, 0);
  for (const w of [39, 53]) for (const l of b.checkLines(b.cur(), w)) assert.equal(cols(l), w, l);
  assert.ok(b.checkLines(b.cur(), 39).length >= 10 && !b.checkLines(b.cur(), 39).some((l) => l.includes("…")), "좁은 칸은 자르지 않고 접는다");
  assert.equal(b.checkLines(b.cur(), 54).length, 10);
  for (const l of b.checkLines(b.cur(), 100)) assert.equal(cols(l), CARD_W, "넓은 판에서도 54칸을 넘지 않는다");
});
