// q stats — 하네스 지표. 기록을 읽기만 한다. 셈은 analysis/2026-12-16-jcode-benchmark/measure.py 와 같다.
// 입력: <Q_HOME>/<큐>/done/*.md, <Q_HOME>/.events.jsonl, <세션 집>/*/*_q-<큐>-<번호>.jsonl
// 다른 기기 큐는 세지 않는다. 이 기기 Q_HOME 만 본다.
import fs from "node:fs";
import path from "node:path";

// 행사 답은 주인의 말이 아니라 일어난 일이다. 재작업 원인·개입으로 세지 않는다.
const EVENT_ANSWER = /^(PR 올림|머지함|머지 확인|주의 확인)/;
const HEAD = /^## (결과|질문|답|자동) · (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)[^\n]*\n/gm;
export const CAUSES = ["owner 답", "PR 충돌", "chief 답", "검토 주의 [고침]", "시험 출력 없음", "트리거 없음"];

// measure.py 의 statistics.median 과 pct(sorted(xs)[int(len*p)]) 그대로다.
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};
const pct = (xs, p) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length * p)] : null);

// 카드 블록. 오래된 것 먼저다. 보낸 이는 머리에 「· chief」가 있으면 chief, 아니면 owner 다(measure.py 와 같다).
export function cardBlocks(t) {
  const ms = [...t.matchAll(HEAD)];
  return ms.map((m, i) => ({
    kind: m[1],
    at: new Date(+m[2], +m[3] - 1, +m[4], +m[5], +m[6]).getTime(),
    who: m[0].includes("· chief") ? "chief" : "owner",
    body: t.slice(m.index + m[0].length, i + 1 < ms.length ? ms[i + 1].index : t.length).trim(),
  })).reverse();
}

// 결과 블록 사이에 온 블록으로 다시 낸 까닭을 고른다. 처음 맞는 것이 까닭이다.
function causeOf(between) {
  for (const x of between) {
    const h = x.body.split("\n")[0];
    if (x.kind === "자동" && h.includes("충돌")) return "PR 충돌";
    if (x.kind === "자동" && h.includes("검토 주의")) return "검토 주의 [고침]";
    if (x.kind === "자동" && h.includes("시험 출력")) return "시험 출력 없음";
    if (x.kind === "답" && !EVENT_ANSWER.test(x.body)) return `${x.who} 답`;
  }
  return "트리거 없음";
}

// 파일에서 처음 나오는 「완료 조건:」 목록(맨 위 결과의 것). 조건 수와 [x]·「 · 」 뒤 증거가 있는 수.
function evidenceOf(t) {
  const m = t.match(/^완료 조건\s*:?\s*\n((?:\s*-\s*\[.\].*\n?)+)/m);
  let tot = 0, ok = 0;
  if (!m) return { tot, ok };
  const lines = m[1].split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const l of lines) {
    tot++;
    const mm = l.match(/^\s*-\s*\[[xX]\](.*)/);
    if (mm && mm[1].includes("·") && mm[1].slice(mm[1].indexOf("·") + 1).trim()) ok++;
  }
  return { tot, ok };
}

function listDir(d, filter = () => true) {
  try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => !e.name.startsWith(".") && filter(e)).map((e) => e.name).sort(); }
  catch { return []; }
}

export function queuesOf(home) { return listDir(home, (e) => e.isDirectory()); }

// 세션 파일 이름 「<시각>_q-<큐>-<번호 3자리>.jsonl」. 시각은 UTC 「2026-12-01T01-54-37-136Z」.
const SESSION_NAME = /^.*?_q-(.+)-(\d{3})\.jsonl$/;
function sessionAt(name) {
  const m = name.match(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : null;
}
export function sessionFiles(root) {
  const out = [];
  for (const d of listDir(root, (e) => e.isDirectory())) {
    for (const f of listDir(path.join(root, d))) {
      const m = f.match(SESSION_NAME);
      if (m) out.push({ file: path.join(root, d, f), queue: m[1], id: Number(m[2]), at: sessionAt(f) });
    }
  }
  return out;
}

// 세션 하나의 토큰·비용. assistant 의 usage 만 센다. 요청이 없으면(첫 프롬프트 0) null 이다.
export function sessionUsage(file) {
  let total = 0, fp = 0, cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const ctx = [];
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return null; }
  for (const l of text.split("\n")) {
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    const m = (e && typeof e === "object" && e.message) || {};
    if (m.role !== "assistant" || !m.usage) continue;
    const u = m.usage;
    const p = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
    fp = fp || p;
    ctx.push(p);
    total += u.totalTokens ?? 0;
    for (const k of Object.keys(cost)) cost[k] += u.cost?.[k] ?? 0;
  }
  return fp ? { tokens: total, firstPrompt: fp, ctx, cost } : null;
}

const birth = (f) => { const s = fs.statSync(f); return s.birthtimeMs || s.ctimeMs; };

// 지표 한 벌. queues 의 카드·로그·세션만 센다. since(ms) 가 있으면 그 뒤만이다.
//   카드: 첫 결과 시각이 since 뒤 · 전이 로그: at 이 since 뒤(첫 검토 판정은 카드의 첫 note 가 since 뒤) · 세션: 파일 이름 시각이 since 뒤이거나 센 카드의 것.
export function metrics({ home, sessions, queues, since = null, born = birth, events = null, sess = null, everything = false }) {
  // everything: 로그 줄과 세션은 큐 폴더가 없는 큐(지운 시험 큐 등)의 것까지 센다. measure.py 와 같은 「전체」다.
  const inQ = { has: (q) => everything || queues.includes(q) };
  const after = (t) => since == null || (t != null && t >= since);
  const rows = [], cards = [], firstRes = [], waits = [];
  const cause = Object.fromEntries(CAUSES.map((c) => [c, { n: 0, cards: 0 }]));
  const conflicts = [];
  let ownerAnswers = 0;
  for (const q of queues) {
    for (const name of listDir(path.join(home, q, "done"), (e) => e.name.endsWith(".md"))) {
      const f = path.join(home, q, "done", name);
      const t = fs.readFileSync(f, "utf8");
      const bl = cardBlocks(t);
      const res = bl.filter((b) => b.kind === "결과");
      if (!res.length || !after(res[0].at)) continue;
      const d = (res[0].at - born(f)) / 3600000;
      if (d >= 0) firstRes.push(d);
      let seen = false, between = [];
      const mine = new Set();
      for (const b of bl) {
        if (b.kind === "결과") {
          if (seen) { const c = causeOf(between); cause[c] ??= { n: 0, cards: 0 }; cause[c].n++; mine.add(c); }
          seen = true; between = [];
        } else between.push(b);
      }
      for (const c of mine) cause[c].cards++;
      for (let i = 0; i + 1 < bl.length; i++) {
        if (bl[i].kind === "질문" && bl[i + 1].kind === "답" && bl[i + 1].who === "owner") waits.push((bl[i + 1].at - bl[i].at) / 60000);
      }
      const own = bl.filter((b) => b.kind === "답" && b.who === "owner" && !EVENT_ANSWER.test(b.body)).length;
      ownerAnswers += own;
      const nConf = [...t.matchAll(/^## 자동 · [^\n]*\n+한 일: 돌려보냄: PR #\d+ 충돌/gm)].length;
      if (nConf) conflicts.push([`${q}/done/${name}`, nConf]);
      const ev = evidenceOf(t);
      const id = Number((name.match(/^(\d+)-/) ?? [])[1]);
      rows.push({ results: res.length, ...ev });
      cards.push({ queue: q, id, file: f, results: res.length, owner_answers: own, conflicts: nConf, evidence: ev.tot ? `${ev.ok}/${ev.tot}` : null, tokens: null, cost: null });
    }
  }
  const n = rows.length;
  const dist = {};
  for (const r of rows) { const k = String(Math.min(r.results - 1, 4)); dist[k] = (dist[k] ?? 0) + 1; }
  const ac = rows.filter((r) => r.tot);
  conflicts.sort((a, b) => b[1] - a[1]);

  // 전이 로그: 카드별 첫 검토 판정(note 줄 to 의 첫 낱말).
  // 첫 판정은 로그 전체에서 카드마다 고른 뒤 since 로 거른다. 기간 안의 재검토를 첫 판정으로 세지 않는다.
  const qRows = (events ?? readEvents(home)).filter((r) => inQ.has(r.q));
  const evRows = qRows.filter((r) => after(Date.parse(r.at)));
  const first = new Map();
  for (const r of qRows) if (r.kind === "note" && !first.has(`${r.q}/${r.id}`)) first.set(`${r.q}/${r.id}`, r);
  const verdicts = {};
  for (const r of first.values()) if (after(Date.parse(r.at))) { const v = (r.to || "없음").split(" ")[0]; verdicts[v] = (verdicts[v] ?? 0) + 1; }

  // 일꾼 세션. 카드 표의 토큰 칸은 그 카드 세션의 합이다. 세션이 없으면 비운다(null).
  // 세션은 시작 시각이 since 뒤이거나, since 전에 시작했어도 센 카드의 것이면 센다.
  const picked = new Set(cards.map((c) => `${c.queue}/${c.id}`));
  const ss = (sess ?? sessionFiles(sessions)).filter((s) => inQ.has(s.queue) && (after(s.at) || picked.has(`${s.queue}/${s.id}`)));
  const tok = [], fps = [], reqs = [], allctx = [], costs = [];
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const byCard = new Map();
  for (const s of ss) {
    const u = s.usage !== undefined ? s.usage : sessionUsage(s.file);
    if (!u) continue;
    tok.push(u.tokens); fps.push(u.firstPrompt); reqs.push(u.ctx.length); allctx.push(...u.ctx); costs.push(u.cost.total);
    for (const k of Object.keys(cost)) cost[k] += u.cost[k];
    const key = `${s.queue}/${s.id}`, c = byCard.get(key) ?? { tokens: 0, cost: 0 };
    c.tokens += u.tokens; c.cost += u.cost.total; byCard.set(key, c);
  }
  for (const c of cards) { const u = byCard.get(`${c.queue}/${c.id}`); if (u) { c.tokens = u.tokens; c.cost = u.cost; } }
  allctx.sort((a, b) => a - b);

  return {
    cards: n,
    first_pass: rows.filter((r) => r.results === 1).length,
    rework_dist: dist,
    causes: cause,
    intervention: { owner_answers: ownerAnswers, per_card: n ? ownerAnswers / n : null },
    wait_min: { n: waits.length, p50: median(waits), p90: pct(waits, 0.9) },
    evidence: { cards_ok: ac.filter((r) => r.ok === r.tot).length, cards: ac.length, ok: ac.reduce((a, r) => a + r.ok, 0), total: ac.reduce((a, r) => a + r.tot, 0) },
    first_result_h: { n: firstRes.length, p50: median(firstRes), p90: pct(firstRes, 0.9), approx: "카드 파일 birthtime" },
    conflicts: { sum: conflicts.reduce((a, c) => a + c[1], 0), cards: conflicts.length, top: conflicts.slice(0, 3) },
    review: { log_from: evRows[0]?.at ?? null, log_to: evRows.at(-1)?.at ?? null, rows: evRows.length, first: verdicts },
    sessions: {
      n: tok.length, tokens_p50: median(tok), tokens_p90: pct(tok, 0.9), cost_p50: median(costs),
      first_prompt_p50: median(fps), reqs_p50: median(reqs), reqs_p90: pct(reqs, 0.9),
      ctx_p50: allctx.length ? allctx[Math.floor(allctx.length / 2)] : null, ctx_p90: pct(allctx, 0.9), ctx_max: allctx.at(-1) ?? null,
      cost, cache_read_share: cost.total ? cost.cacheRead / cost.total : null,
    },
    card_list: cards,
  };
}

export function readEvents(home) {
  let text = "";
  try { text = fs.readFileSync(path.join(home, ".events.jsonl"), "utf8"); } catch { return []; }
  return text.split("\n").filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

// 큐마다 한 벌, --queue 가 없으면 모두 합친 한 벌(all)을 더 낸다. all 의 로그·세션은 큐 폴더가 없는 큐 것도 센다. 로그·세션은 한 번만 읽는다.
export function stats({ home, sessions, since = null, queue = null, born = birth }) {
  const all = queuesOf(home);
  if (queue && !all.includes(queue)) throw new Error(`큐가 없다: ${queue} (${home})`);
  const qs = queue ? [queue] : all;
  const events = readEvents(home);
  const sess = sessionFiles(sessions).filter((s) => !queue || s.queue === queue).map((s) => ({ ...s, usage: sessionUsage(s.file) }));
  const per = {};
  for (const q of qs) {
    const m = metrics({ home, sessions, queues: [q], since, born, events, sess });
    if (m.cards || m.sessions.n || m.review.rows) per[q] = m;
  }
  return { home, sessions, since: since == null ? null : new Date(since).toISOString(), queue, queues: per, ...(queue ? {} : { all: metrics({ home, sessions, queues: qs, since, born, events, sess, everything: true }) }) };
}

// 글 출력. 큐 한 벌이 일곱 줄 안팎이다.
const r1 = (x) => (x == null ? "-" : (Math.round(x * 10) / 10).toString());
const big = (x) => (x == null ? "-" : x >= 1e6 ? `${r1(x / 1e6)}M` : x >= 1e3 ? `${r1(x / 1e3)}k` : String(x));
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const md = (iso) => { const d = new Date(iso); return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export function render(name, m, since) {
  const pc = (a, b) => (b ? ` (${Math.round((a / b) * 100)}%)` : "");
  const causes = [["owner 답", "주인 답"], ["PR 충돌", "충돌"], ["chief 답", "chief"], ["검토 주의 [고침]", "검토"], ["시험 출력 없음", "시험 출력"], ["트리거 없음", "그 밖"]]
    .filter(([k]) => m.causes[k]?.n).map(([k, l]) => `${l} ${m.causes[k].n}`);
  const s = m.sessions, w = m.wait_min, f = m.first_result_h;
  const verdicts = Object.entries(m.review.first).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`);
  return [
    `${name} · ${since == null ? "처음" : ymd(since)}~ · 끝난 카드 ${m.cards}`,
    `첫 결과 그대로    ${m.first_pass}/${m.cards}${pc(m.first_pass, m.cards)}`,
    `재작업 원인       ${causes.join(" · ") || "없음"}`,
    `주인 개입         카드당 ${m.intervention.per_card == null ? "-" : m.intervention.per_card.toFixed(1)}번 · 질문→답 ${w.n ? `p50 ${Math.round(w.p50)}분 p90 ${Math.round(w.p90)}분` : "-"}`,
    `완료 조건 증거    ${m.evidence.ok}/${m.evidence.total}`,
    `첫 결과까지       ${f.n ? `p50 ${r1(f.p50)}시간 p90 ${r1(f.p90)}시간 (근사)` : "-"}`,
    `일꾼 토큰         ${s.n ? `카드당 p50 ${big(s.tokens_p50)} · 비용 p50 $${r1(s.cost_p50)}` : "-"}`,
    `첫 검토 판정      ${verdicts.length ? `${verdicts.join(" · ")} (${md(m.review.log_from)}부터)` : "-"}`,
  ].join("\n");
}

// q stats [--since YYYY-MM-DD] [--queue <큐>] [--json]
export function main(args, { home, sessions }) {
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const sinceArg = opt("--since"), queue = opt("--queue");
  let since = null;
  if (sinceArg != null) {
    const m = String(sinceArg).match(/^(\d{4})-(\d\d)-(\d\d)$/);
    if (!m) throw new Error(`--since 는 YYYY-MM-DD 꼴이다: ${sinceArg}`);
    since = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  }
  if (args.includes("--queue") && !queue) throw new Error("--queue 뒤에 큐 이름을 준다");
  const out = stats({ home, sessions, since, queue });
  if (args.includes("--json")) return JSON.stringify(out, null, 2);
  const parts = Object.entries(out.queues).map(([q, m]) => render(q, m, since));
  if (out.all && Object.keys(out.queues).length > 1) parts.push(render("전체", out.all, since));
  return parts.join("\n\n") || "센 카드가 없다";
}
