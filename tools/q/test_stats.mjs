// node --test tools/q/test_stats.mjs
// q stats 시험. testdata/stats 의 카드 3장(재작업 0번, 충돌 1번+주인 답 1번, 질문 1번)과 다른 큐 카드 1장으로 지표 값을 맞힌다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stats, metrics } from "./stats.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, "testdata", "stats");
const HOME_Q = path.join(DATA, "home"), SESS = path.join(DATA, "sessions");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "q-stats-"));

// 카드 파일 birthtime 은 체크아웃 시각이라 시험에서 정할 수 없다. 첫 결과까지 시간은 생성 시각을 넣어 본다.
const BORN = { "101": [2026, 12, 1, 9, 30], "102": [2026, 12, 5, 8, 0], "103": [2026, 12, 10, 8, 40], "201": [2026, 10, 20, 7, 0] };
const born = (f) => { const [y, m, d, h, mi] = BORN[path.basename(f).slice(0, 3)]; return new Date(y, m - 1, d, h, mi).getTime(); };
const local = (y, m, d) => new Date(y, m - 1, d).getTime();

// 실제 큐에 닿지 않게 임시 HOME 으로 q 를 부른다. 큐 폴더와 세션 집은 시험 자료다.
function q(args, env = {}) {
  const r = spawnSync(process.execPath, [path.join(HERE, "q.mjs"), "stats", ...args], {
    encoding: "utf8",
    env: { ...process.env, HOME: TMP, Q_HOME: HOME_Q, Q_PI_SESSIONS: SESS, Q_FORBID_HOME: path.join(os.homedir(), ".queue"), ...env },
  });
  return r;
}

test("카드 3장의 지표 값을 맞힌다", () => {
  const m = stats({ home: HOME_Q, sessions: SESS, queue: "dotagents", born }).queues["dotagents"];
  assert.equal(m.cards, 3);
  assert.equal(m.first_pass, 2, "101·103 은 첫 결과 그대로다");
  assert.deepEqual(m.rework_dist, { 0: 2, 2: 1 });
  assert.deepEqual(m.causes["PR 충돌"], { n: 1, cards: 1 });
  assert.deepEqual(m.causes["owner 답"], { n: 1, cards: 1 });
  assert.equal(m.causes["chief 답"].n + m.causes["검토 주의 [고침]"].n + m.causes["트리거 없음"].n, 0);
  // 101 의 「머지함」 답은 행사 답이라 개입이 아니다. 102 의 고쳐 달라는 답과 103 의 질문 답만 센다.
  assert.equal(m.intervention.owner_answers, 2);
  assert.equal(m.intervention.per_card, 2 / 3);
  assert.deepEqual(m.wait_min, { n: 1, p50: 20, p90: 20 });
  assert.deepEqual(m.evidence, { cards_ok: 2, cards: 3, ok: 4, total: 5 });
  assert.deepEqual({ ...m.first_result_h, approx: undefined }, { n: 3, p50: 1, p90: 2, approx: undefined });
  assert.deepEqual(m.conflicts, { sum: 1, cards: 1, top: [["dotagents/done/102-충돌과-주인-답.md", 1]] });
  assert.deepEqual(m.review.first, { "확인해도": 1, "주의": 1 }, "카드별 첫 note 만 센다");
  assert.equal(m.review.rows, 4);
  const s = m.sessions;
  assert.equal(s.n, 2);
  assert.equal(s.tokens_p50, 4550); assert.equal(s.tokens_p90, 6800);
  assert.ok(Math.abs(s.cost_p50 - 2.75) < 1e-9);
  assert.equal(s.first_prompt_p50, 1500);
  assert.equal(s.reqs_p50, 2.5); assert.equal(s.reqs_p90, 3);
  assert.deepEqual([s.ctx_p50, s.ctx_p90, s.ctx_max], [2000, 2300, 2300]);
  assert.ok(Math.abs(s.cost.total - 5.5) < 1e-9);
  assert.ok(Math.abs(s.cache_read_share - 0.5 / 5.5) < 1e-9);
  const byId = Object.fromEntries(m.card_list.map((c) => [c.id, c]));
  assert.equal(byId[101].tokens, 2300);
  assert.equal(byId[102].tokens, 6800);
  assert.deepEqual([byId[102].results, byId[102].conflicts, byId[102].owner_answers, byId[102].evidence], [3, 1, 1, "1/2"]);
});

test("세션 파일이 없는 카드는 토큰 칸만 비고 명령은 끝까지 돈다", () => {
  const r = q(["--queue", "dotagents", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout).queues["dotagents"];
  const c103 = m.card_list.find((c) => c.id === 103);
  assert.equal(c103.tokens, null); assert.equal(c103.cost, null);
  assert.equal(c103.results, 1); assert.equal(c103.evidence, "1/1");
  assert.equal(m.wait_min.n, 1, "103 의 다른 지표는 센다");
  // 세션 집이 통째로 없어도 돈다. 토큰 줄만 「-」다.
  const r2 = q(["--queue", "dotagents"], { Q_PI_SESSIONS: path.join(TMP, "없음") });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /^일꾼 토큰\s+-$/m);
  assert.match(r2.stdout, /^첫 결과 그대로\s+2\/3 \(67%\)$/m);
  assert.match(r2.stdout, /^재작업 원인\s+주인 답 1 · 충돌 1$/m);
  assert.match(r2.stdout, /^완료 조건 증거\s+4\/5$/m);
});

test("--queue 와 --since 가 수를 좁힌다", () => {
  const all = JSON.parse(q(["--json"]).stdout);
  assert.deepEqual(Object.keys(all.queues).sort(), ["dotagents", "other"]);
  assert.equal(all.all.cards, 4);
  assert.equal(all.all.sessions.n, 3);
  assert.equal(all.all.review.rows, 5);

  const other = JSON.parse(q(["--queue", "other", "--json"]).stdout);
  assert.deepEqual(Object.keys(other.queues), ["other"]);
  assert.equal(other.all, undefined, "--queue 면 합친 벌이 없다");
  const o = other.queues.other;
  assert.equal(o.cards, 1);
  assert.deepEqual(o.causes["chief 답"], { n: 1, cards: 1 });
  assert.equal(o.intervention.owner_answers, 0, "chief 답은 주인 개입이 아니다");
  assert.deepEqual(o.review.first, { "다시": 1 });
  assert.equal(o.sessions.n, 1);

  // 2026-11-01 뒤: other 카드(10-20)·세션·로그가 빠진다.
  const nov = JSON.parse(q(["--since", "2026-11-01", "--json"]).stdout);
  assert.deepEqual(Object.keys(nov.queues), ["dotagents"]);
  assert.equal(nov.all.cards, 3);
  assert.equal(nov.all.sessions.n, 2);
  assert.equal(nov.all.review.rows, 4);

  // 2026-12-02 뒤 dotagents: 101 이 빠진다.
  const dec = stats({ home: HOME_Q, sessions: SESS, queue: "dotagents", since: local(2026, 12, 2), born }).queues["dotagents"];
  assert.equal(dec.cards, 2);
  assert.equal(dec.first_pass, 1);
  assert.deepEqual(dec.evidence, { cards_ok: 1, cards: 2, ok: 2, total: 3 });
  assert.equal(dec.sessions.n, 1);
  assert.equal(dec.sessions.tokens_p50, 6800);
  assert.deepEqual(dec.review.first, { "주의": 1 });
  assert.deepEqual(dec.first_result_h, { n: 2, p50: 1.5, p90: 2, approx: "카드 파일 birthtime" });

  // 리뷰 지적: 기간 안의 재검토를 첫 판정으로 세지 않는다. 기간 전에 시작한 세션도 센 카드의 것이면 센다.
  const evs = [
    { at: "2026-11-30T00:00:00.000Z", q: "dotagents", id: "102", kind: "note", to: "주의 3" },
    { at: "2026-12-05T01:05:00.000Z", q: "dotagents", id: "102", kind: "note", to: "확인해도 됨" },
  ];
  const early = [{ file: "x", queue: "dotagents", id: 102, at: local(2026, 11, 30), usage: { tokens: 500, firstPrompt: 100, ctx: [100], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 } } }];
  const m2 = metrics({ home: HOME_Q, sessions: SESS, queues: ["dotagents"], since: local(2026, 12, 2), born, events: evs, sess: early });
  assert.deepEqual(m2.review.first, {}, "102 의 첫 판정은 기간 전이라 세지 않는다");
  assert.equal(m2.review.rows, 1);
  assert.equal(m2.sessions.n, 1, "기간 전에 시작한 102 세션도 센다");
  assert.equal(m2.card_list.find((c) => c.id === 102).tokens, 500);
  assert.equal(m2.card_list.find((c) => c.id === 103).tokens, null);

  const txt = q(["--since", "2026-12-02", "--queue", "dotagents"]);
  assert.equal(txt.status, 0, txt.stderr);
  assert.match(txt.stdout, /^dotagents · 2026-12-02~ · 끝난 카드 2$/m);
  assert.match(txt.stdout, /^첫 검토 판정\s+주의 1 \(12-05부터\)$/m);
});

test("틀린 인자는 거절한다", () => {
  assert.notEqual(q(["--since", "12/01"]).status, 0);
  const r = q(["--queue", "없는큐"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /큐가 없다/);
});
