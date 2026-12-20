#!/usr/bin/env node
// 전이 로그 대조. 카드 파일과 <Q_HOME>/.events.jsonl, q2 기록(~/.q2/events.jsonl)을 맞대어 센다.
//   로그 누락: since 뒤에 생긴 카드 블록마다 block 줄이 있는가. 카드의 지금 폴더가 로그의 마지막 폴더와 같은가.
//   전달 누락: q2d 가 따라 읽기 시작한 뒤 깨울 사건(사고) 줄마다 q2.news 기록의 seqs 에 그 seq 가 있는가.
//   상태 묻기(참고): since 뒤 주인 말 중 상태를 묻는 말의 비율.
// 사용: node tools/q/qlog-check.mjs [--since <ISO>] [--home <큐 폴더>] [--q2 <q2 기록>] [--settle <ms>] [--json]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
process.env.Q_LIB = "1";
const { blocks } = await import("./q.mjs");
const { wakeOf, readRows } = await import("../q2/feed.mjs");

const STATES = ["todo", "inbox", "done"];
const idOf = (f) => (f.match(/^(\d+)-/) ?? [])[1] ?? null;
const minute = (t) => Math.floor(t / 60000) * 60000;

// 로그 누락. since(ms) 뒤 블록과 폴더를 본다.
export function logGaps(home, rows, since) {
  const byCard = new Map();
  for (const r of rows) {
    if (!r.q || r.id == null || Date.parse(r.at) < since) continue;
    const k = `${r.q}/${r.id}`;
    if (!byCard.has(k)) byCard.set(k, []);
    byCard.get(k).push(r);
  }
  const missing = [], folder = [], chain = [];
  let cards = 0, checked = 0;
  for (const q of fs.readdirSync(home, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name)) {
    for (const s of STATES) {
      let names = [];
      try { names = fs.readdirSync(path.join(home, q, s)).filter((f) => f.endsWith(".md") && idOf(f)); } catch {}
      for (const f of names) {
        const card = `${q}/${idOf(f)}`, ev = byCard.get(card) ?? [];
        let text;
        try { text = fs.readFileSync(path.join(home, q, s, f), "utf8"); } catch { continue; }
        cards++;
        // 블록 시각은 분 단위다. since 가 든 분의 블록은 그 전 것일 수 있어 세지 않는다.
        const want = blocks(text).filter((b) => b.at != null && b.at > minute(since));
        const born = ev.find((r) => r.kind === "add" || r.kind === "propose");
        let spare = born?.n ?? 0;
        const got = new Map();
        for (const r of ev) if (r.kind === "block") got.set(r.head, (got.get(r.head) ?? 0) + 1);
        const need = new Map();
        for (const b of want) need.set(b.head, (need.get(b.head) ?? 0) + 1);
        for (const [head, n] of need) {
          let short = n - (got.get(head) ?? 0);
          const use = Math.min(spare, Math.max(0, short)); spare -= use; short -= use;
          if (short > 0) missing.push({ card, head, n: short });
        }
        checked += want.length;
        // 폴더: 이동·생김 줄을 차례로 이어 마지막 폴더가 지금 폴더와 같아야 한다.
        let at = null;
        for (const r of ev) {
          if (r.kind === "add" || r.kind === "propose") at = r.to;
          else if (r.kind === "move") { if (at != null && r.from !== at) chain.push({ card, at: r.at, expected: at, from: r.from }); at = r.to; }
        }
        if (at != null && at !== s) folder.push({ card, log: at, file: s });
        // 로그에 생김·이동이 없는데 since 뒤 블록이 있으면 위 블록 대조가 잡는다.
      }
    }
  }
  return { cards, blocks: checked, missing, folder, chain };
}

// 전달 누락. q2.feed 기록(따라 읽기 시작)의 from 뒤 깨울 줄 seq 가 q2.news 의 seqs 에 있어야 한다.
// 마지막 settle(기본 2분) 안의 줄은 아직 가는 중일 수 있어 세지 않는다.
export function deliveryGaps(rows, q2Records, now = Date.now(), settle = 120_000) {
  const starts = q2Records.filter((r) => r.event?.type === "q2.feed").map((r) => r.event.from);
  if (!starts.length) return { started: false, wake: 0, missing: [], unknown: [] };
  const from = Math.min(...starts);
  const sent = new Set(q2Records.filter((r) => r.event?.type === "q2.news").flatMap((r) => r.event.seqs ?? []));
  const missing = [], unknown = new Map();
  let wake = 0;
  rows.forEach((r, i) => {
    const seq = i + 1;
    if (seq <= from || now - Date.parse(r.at) < settle) return;
    const w = wakeOf(r);
    if (w === "unknown") unknown.set(r.kind, (unknown.get(r.kind) ?? 0) + 1);
    if (w !== "wake") return;
    wake++;
    if (!sent.has(seq)) missing.push({ seq, card: `${r.q}/${r.id}`, kind: r.kind });
  });
  return { started: true, from, wake, missing, unknown: Object.fromEntries(unknown) };
}

// 상태 묻기(참고). 주인 말은 q2 기록의 user 메시지다. 여러 카드에 겹친 같은 말은 한 번 센다.
const ASK = /어때|어케|어떻게 됐|됐어|됐니|되고 있|하고 있|상황|상태|브리핑|뭐가 남|남았|진행상황|확인$|다시 확인|헤이|아아|끝났|왜 안|안붙|안 나왔|뭐지|뭐고|뭐야|언제/;
export function statusAsks(q2Records, since) {
  const seen = new Set();
  let total = 0, asks = 0;
  for (const r of q2Records) {
    const e = r.event;
    if (e?.type !== "message_end" || e.message?.role !== "user" || Date.parse(r.ts) < since) continue;
    let t = (e.message.content ?? []).map((c) => c.text ?? "").join("").trim().replace(/^\[대화 [^\]]*\]\s*/, "");
    if (/^\[(관제 소식|아침 요약|맥락)\]/.test(t) || seen.has(t)) continue;
    seen.add(t);
    // 붙여 넣은 값(여러 줄·긴 글), 한 마디 고르기, 「네가 해」는 뺀다.
    if (t.length > 200 || t.split("\n").length > 3 || /^[A-Za-z](\s|$|[.,])/.test(t) || /네가 해|니가 해|알아서 해/.test(t)) continue;
    total++;
    if (ASK.test(t)) asks++;
  }
  return { total, asks, ratio: total ? asks / total : null };
}

function readQ2(file, since) {
  let data;
  try { data = fs.readFileSync(file, "utf8"); } catch { return []; }
  const out = [];
  for (const l of data.split("\n")) {
    if (!l) continue;
    try { const r = JSON.parse(l); if (Date.parse(r.ts) >= since || r.event?.type === "q2.feed") out.push(r); } catch {}
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const home = opt("--home", process.env.Q_HOME || path.join(os.homedir(), ".queue"));
  const q2 = opt("--q2", path.join(os.homedir(), ".q2", "events.jsonl"));
  const rows = readRows(path.join(home, ".events.jsonl"));
  const since = Date.parse(opt("--since", rows[0]?.at ?? new Date(0).toISOString()));
  const recs = readQ2(q2, since);
  const out = { since: new Date(since).toISOString(), log: logGaps(home, rows, since), delivery: deliveryGaps(rows, recs, Date.now(), Number(opt("--settle", 120_000))), status: statusAsks(recs, since) };
  if (argv.includes("--json")) console.log(JSON.stringify(out, null, 2));
  else {
    const l = out.log, d = out.delivery, s = out.status;
    console.log(`since ${out.since}`);
    console.log(`로그 누락 ${l.missing.reduce((a, m) => a + m.n, 0)}건 · 폴더 어긋남 ${l.folder.length} · 이동 끊김 ${l.chain.length} (카드 ${l.cards}, 블록 ${l.blocks})`);
    for (const m of l.missing) console.log(`  블록 없음 ${m.card} ${m.head} ×${m.n}`);
    for (const m of l.folder) console.log(`  폴더 ${m.card} 로그 ${m.log} · 파일 ${m.file}`);
    for (const m of l.chain) console.log(`  이동 ${m.card} ${m.at} 앞 ${m.expected} · 줄 ${m.from}`);
    console.log(d.started ? `전달 누락 ${d.missing.length}건 (깨울 사건 ${d.wake}, seq ${d.from} 뒤)` : "전달: q2d 가 아직 로그를 따라 읽지 않았다");
    for (const m of d.missing ?? []) console.log(`  안 감 seq ${m.seq} ${m.card} ${m.kind}`);
    if (Object.keys(d.unknown ?? {}).length) console.log(`  표에 없는 종류: ${JSON.stringify(d.unknown)}`);
    console.log(`상태 묻기(참고) ${s.asks}/${s.total}${s.ratio == null ? "" : ` = ${(s.ratio * 100).toFixed(0)}%`}`);
  }
  const bad = out.log.missing.length || out.log.folder.length || out.log.chain.length || out.delivery.missing?.length;
  process.exit(bad ? 1 : 0);
}
