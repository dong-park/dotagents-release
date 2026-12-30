// 데스크 화면. 키 처리와 그리기만 한다. 터미널은 side.mjs, 작업과 pi 는 cards.mjs 가 맡는다.
import { qwertyOf } from "../q/tui.mjs";
import { S, paint, pad, fit, cols, ground, look, wrapSpans, Editor } from "./text.mjs";
import { oneLine } from "./cards.mjs";

export const COLUMNS = [["needs", "NEEDS YOU"], ["review", "REVIEW"], ["progress", "WORKING"], ["done", "DONE"]];
// 사용자를 기다리는 작업이 위다. 묻는 작업끼리는 오래 기다린 것이 먼저다.
const RANK = { ask: 0, error: 1 }, rank = (c) => RANK[c.state] ?? 2;
const ORDER = { needs: (a, b) => rank(a) - rank(b) || a.at - b.at, review: (a, b) => b.at - a.at, progress: (a, b) => a.created - b.created, done: (a, b) => b.at - a.at };
const DONE_MAX = 20;
const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏", SWEEP_MS = 900, SWEEP_WIDE = 8, GHOST_MS = 500;
export const columnOf = (state) => (state === "done" ? "done" : state === "working" ? "progress" : state === "ask" || state === "error" ? "needs" : "review");
export const age = (at, now = Date.now()) => { const m = Math.floor(Math.max(0, now - at) / 60000); return !at ? "" : m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
export const took = (at, now = Date.now()) => { const m = Math.floor(Math.max(0, now - at) / 60000); return m < 1 ? "now" : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };
const plain = (s) => oneLine(String(s).split("\n").map((l) => l.replace(/^[#>\s*-]+/, "").replace(/\*\*|`/g, "")).find((l) => l.trim()) ?? "");

export class Panel {
  // io: { open(card), finish(card), create(text) 만든 작업의 id. 못 만들었으면 적은 글을 돌려놓는다, leave(), url(u), quit() }
  constructor({ width = 54, height = 40, name = "", io = {}, draw = () => {} } = {}) {
    Object.assign(this, { width, height, name, io, draw, cards: [], fold: new Set(["done"]), pick: null, top: 0, hits: [], search: new Editor(), searching: false, making: null, sure: null, flash: null, look: { pick: "", ask: S.yellow, rest: S.dim + S.yellow }, fresh: new Map(), ghosts: new Map(), anchor: null });
  }
  say(text, style = S.yellow, ms = 5000) { this.flash = { text, style, until: Date.now() + ms }; this.draw(); setTimeout(() => this.draw(), ms + 20).unref(); }
  // 새로 읽은 작업. 휠로 비운 선택은 그대로 둔다. 다시 고르면 화면이 그 작업으로 튄다.
  set(cards) {
    const first = !this.cards.length;
    // 하던 작업이 「NEEDS YOU」나 「REVIEW」로 온 때를 적는다.
    for (const c of cards) if (this.find(c.id)?.state === "working" && ["needs", "review"].includes(columnOf(c.state))) this.fresh.set(c.id, Date.now());
    // 구역을 옮긴 작업은 떠난 자리에 흐리게 잠깐 남는다. 글을 적거나 찾는 중에는 남기지 않는다.
    if (!this.making && !this.searching) for (const c of cards) { const was = this.find(c.id); if (was && columnOf(was.state) !== columnOf(c.state)) this.ghosts.set(c.id, { was, done: c.state === "done", at: Date.now() }); }
    this.cards = cards;
    if (this.pick ? this.pick[0] !== "#" && !this.find(this.pick) : first) { this.pick = null; this.move(0); }
  }
  find(id) { return this.cards.find((c) => c.id === id) ?? null; }
  // 아직 떠난 자리에 남아 있는 작업들.
  leaving(now) { return this.making || this.searching ? [] : [...this.ghosts.values()].filter((g) => now - g.at < GHOST_MS); }
  rows(now = Date.now()) {
    const words = this.search.text.toLowerCase().split(/\s+/).filter(Boolean), found = (c) => words.every((w) => `${c.title} ${c.prompt ?? ""}`.toLowerCase().includes(w)), hit = this.cards.filter(found), ghosts = this.leaving(now).filter((g) => found(g.was));
    return COLUMNS.flatMap(([id, name]) => {
      // 하는 중은 띄운 순서를 지킨다. 상태가 바뀔 때마다 자리가 뛰면 고르던 것을 놓친다.
      const list = hit.filter((c) => columnOf(c.state) === id).sort(ORDER[id]), draft = id === "progress" && this.making, left = ghosts.filter((g) => columnOf(g.was.state) === id && (words.length > 0 || !this.fold.has(id)));
      const open = draft || left.length > 0 || (list.length > 0 && (words.length > 0 || !this.fold.has(id))), shown = id === "done" ? list.slice(0, DONE_MAX) : list;
      // 정리한 작업은 떠난 자리에서 사라진 뒤에 센다.
      const count = list.length - (id === "done" ? ghosts.filter((g) => g.done).length : 0);
      const items = [...shown.map((card) => ({ card, key: card.id })), ...left.map((ghost) => ({ ghost }))].sort((a, b) => ORDER[id](a.card ?? a.ghost.was, b.card ?? b.ghost.was));
      return [{ section: id, key: `#${id}`, name, count, open, show: count > 0 || open }, ...(open ? items : []), ...(draft ? [{ draft }] : []), ...(shown.length < list.length && open ? [{ more: list.length - shown.length }] : [])];
    });
  }
  move(by) {
    const rows = this.rows().filter((r) => r.key && (r.card || r.count)), at = rows.findIndex((r) => r.key === this.pick);
    if (rows.length) this.pick = rows[at < 0 ? Math.max(0, rows.findIndex((r) => r.card)) : Math.max(0, Math.min(rows.length - 1, at + by))].key;
  }
  sub(c) {
    if (c.state === "working") return [[c.now, S.dim]];
    if (c.state === "ask") return [[`? ${plain(c.message) || "waiting for your answer"}`, this.look.ask]];
    if (c.state === "error") return [[`✗ ${plain(c.message) || "stopped with an error"}`, S.red]];
    if (c.state === "off") return [[`off · ${plain(c.said) || "enter to resume"}`, S.dim]];
    return [[plain(c.said) || "finished", S.dim]];
  }
  // 움직일 것이 있을 때만 다시 그린다. 적는 동안에는 멈춘다. 한글을 조합하는 칸이 흔들리지 않게 한다.
  animating(now = Date.now()) {
    for (const [id, at] of this.fresh) if (now - at > SWEEP_MS + 200) this.fresh.delete(id);
    for (const [id, g] of this.ghosts) if (now - g.at > GHOST_MS + 200) this.ghosts.delete(id);
    return !this.making && !this.searching && (this.fresh.size > 0 || this.ghosts.size > 0 || this.cards.some((c) => c.state === "working" || c.state === "ask"));
  }
  // 막 답이 온 작업의 제목을 빛이 한 번 훑는다.
  title(c, style, now) {
    const t = now - (this.fresh.get(c.id) ?? -Infinity);
    if (t >= SWEEP_MS) return [[c.title, style]];
    const ch = [...c.title], at = Math.floor((t / SWEEP_MS) * (ch.length + SWEEP_WIDE)) - SWEEP_WIDE;
    return [[ch.slice(0, Math.max(0, at)).join(""), style], [ch.slice(Math.max(0, at), Math.max(0, at + SWEEP_WIDE)).join(""), style + S.inverse], [ch.slice(Math.max(0, at + SWEEP_WIDE)).join(""), style]];
  }
  // 왼쪽 색 띠, 제목과 시간, 둘째 줄. 고른 작업만 제목과 답을 더 펼친다.
  item(c, on, now) {
    const w = this.width - 3, hot = c.state === "ask" ? this.look.ask : c.state === "error" ? S.red : "";
    const tone = hot || { idle: S.green, working: S.blue }[c.state] || S.dim;
    // 띠는 글자가 아니라 칸 배경이다. 줄 간격이 넓은 터미널에서도 줄 사이가 끊기지 않는다. 묻는 작업의 띠는 천천히 옅어졌다 돌아온다.
    const bar = paint((c.state === "ask" && now % 1200 >= 800 ? this.look.rest : tone) + S.inverse, " ");
    const style = on && !this.look.pick ? S.bold + S.blue : on || hot ? S.bold : c.state === "done" ? S.dim : "";
    const clip = (spans, room, max) => { const l = wrapSpans(spans, room); return l.length > max ? [...l.slice(0, max - 1), fit(`${l[max - 1]}${paint(spans.at(-1)[1], "…")}`, room)] : l; };
    const pr = c.pr ? `#${c.pr.split("/").pop()}` : "", when = c.state === "working" ? took(c.at, now) : age(c.at, now);
    const row = (text, end = "", link = false) => {
      const left = this.width - 1 - cols(end), line = `${pad(`${bar} ${text}`, left)}${end} `;
      return { key: c.id, url: link ? [left + 1, left + cols(pr), c.pr] : undefined, text: on ? ground(this.look.pick, pad(line, this.width)) : line };
    };
    const room = (tail) => Math.max(8, w - (tail ? cols(tail) + 2 : 0)), time = when && paint(S.dim, when), link = pr && paint(S.blue, pr);
    // 제목을 한 줄로 자를 때는 낱말 중간이라도 시간 앞까지 채운다.
    const title = on ? clip(this.title(c, style, now), room(time), 3) : [fit(this.title(c, style, now).map(([t, s]) => paint(s, t)).join(""), room(time))];
    const rows = title.map((t, i) => row(t, i ? "" : time));
    // 정리한 작업은 한 줄이다.
    if (c.state === "done") return rows;
    const spin = c.state === "working" ? `${paint(S.blue, SPIN[Math.floor(now / 100) % SPIN.length])} ` : "";
    // 하는 중은 자주 바뀌므로 고른 때도 한 줄로 고정해 판이 출렁이지 않게 한다.
    const sub = clip(this.sub(c), room(link) - (spin ? 2 : 0), c.state === "working" ? 1 : on ? 4 : hot ? 2 : 1);
    return [...rows, ...sub.map((t, i) => row(`${spin}${t}`, i ? "" : link, !i && Boolean(link)))];
  }
  // 떠난 자리의 흐린 작업. 정리한 작업은 ✓ 를 단다. 사라지기 직전에는 한 줄로 줄어 아래 작업이 한꺼번에 튀지 않는다.
  ghost(g, now) {
    const [first, ...rest] = this.item({ ...g.was, title: `${g.done ? "✓ " : ""}${g.was.title}` }, false, now), faint = ({ text }) => ({ text: paint(S.dim, text.replace(/\x1b\[[0-9;]*m/g, "")) });
    return [first, ...(now - g.at < GHOST_MS * 0.6 ? rest : [])].map(faint);
  }
  // 새 일을 적는 칸. 작업이 생길 자리에 작업 모양으로 연다.
  draft(e) {
    const l = e.layout(this.width - 3), max = Math.max(1, Math.min(8, this.height - 12)), from = Math.max(0, Math.min(l.row - max + 1, l.lines.length - max)), bar = paint(S.blue + S.inverse, " ");
    return (e.text ? l.lines.slice(from, from + max) : [paint(S.dim, "What should it do?")]).map((t, i) => ({ draft: true, caret: i === l.row - from ? 2 + l.col : null, text: ground(this.look.pick, pad(`${bar} ${t}`, this.width)) }));
  }
  foot() {
    const w = this.width;
    if (this.flash && this.flash.until > Date.now()) return wrapSpans([[this.flash.text, this.flash.style]], w - 3).slice(0, 4).map((l) => `  ${l}`);
    const keys = this.making ? [["enter", "send"], ["shift+enter", "newline"], ["esc", "cancel"]] : this.searching ? [["enter", "results"], ["esc", "clear"]] : [["→", "open"], ["←", "chat"], ["n", "new"], ["x", "done"], ["/", "find"]];
    const left = ` ${keys.map(([k, v]) => `${paint(S.bold, k)} ${paint(S.dim, v)}`).join(paint(S.dim, " · "))}`, close = `${paint(S.bold, "q")} ${paint(S.dim, "close")} `;
    const gap = w - cols(left) - cols(close), line = !this.making && !this.searching && gap > 0 ? `${left}${" ".repeat(gap)}${close}` : pad(left, w);
    return [line];
  }
  frame(now = Date.now()) {
    const w = this.width, lines = [];
    this.cursor = null;
    for (const r of this.rows(now)) {
      if (r.ghost || r.draft) { if (lines.at(-1)?.key?.[0] !== "#") lines.push({ text: "" }); lines.push(...(r.draft ? this.draft(r.draft) : this.ghost(r.ghost, now))); continue; }
      if (r.card) { if (lines.at(-1)?.key?.[0] !== "#" && r.card.state !== "done") lines.push({ text: "" }); lines.push(...this.item(r.card, r.key === this.pick, now)); continue; }
      if (r.more) { lines.push({ text: paint(S.dim, `  ${r.more} more · / to find`) }); continue; }
      if (!r.show) continue;
      if (lines.length) lines.push({ text: "" });
      const on = r.key === this.pick, count = paint(S.dim, `${r.count} ${r.open ? "▾" : r.count ? "▸" : " "} `);
      const label = ` ${on ? paint(S.blue, "▌") : ""}${paint(S.bold + (on ? S.blue : ""), r.name)} `;
      lines.push({ key: r.key, text: `${label}${paint(S.dim, "─".repeat(Math.max(0, w - cols(label) - cols(count) - 1)))} ${count}` });
    }
    if (!this.cards.length && !this.making) lines.splice(0, lines.length, { text: paint(S.dim, "  No tasks yet") }, { text: "" }, ...wrapSpans([["Ask in chat to hand off a task, or press n", S.dim]], w - 3).map((l) => ({ text: `  ${l}` })));
    const asking = this.cards.filter((c) => c.state === "ask" || c.state === "error").length, open = this.cards.filter((c) => c.state !== "done").length;
    const badge = ` ${paint(S.bold + S.inverse, " DESK ")} `, stats = `${paint(S.dim, `${open} open`)}${asking ? `  ${paint(this.look.ask, `● ${asking} need you`)}` : ""}`;
    const head = [`${badge}${paint(S.bold, fit(this.name, Math.max(4, w - cols(badge) - cols(stats) - 3)))}  ${stats}`, this.searching || this.search.text ? `  ${paint(S.blue, "/")} ${this.search.text}` : ""];
    if (this.searching) this.cursor = { row: 1, col: Math.min(w - 1, 4 + this.search.layout(1e4).col) };
    const foot = this.foot();
    const mine = (l) => (this.making ? l.draft : l.key && l.key === this.pick), room = Math.max(0, this.height - head.length - foot.length), a = lines.findIndex(mine), b = lines.findLastIndex(mine);
    // 적는 동안 위쪽 작업이 늘어도 입력칸은 화면의 같은 줄에 둔다. 한글을 조합하는 칸이 흔들리지 않게 한다.
    if (this.making && this.anchor !== null) this.top = a - this.anchor;
    if (a >= 0 && a < this.top) this.top = a <= 2 ? 0 : a;
    if (b >= this.top + room) this.top = b - room + 1;
    this.top = Math.max(0, Math.min(this.top, lines.length - room));
    this.anchor = this.making ? a - this.top : null;
    const shown = lines.slice(this.top, this.top + room), caret = shown.findIndex((l) => l.caret != null);
    this.hits = [null, null, ...shown];
    if (caret >= 0) this.cursor = { row: head.length + caret, col: Math.min(w - 1, shown[caret].caret) };
    const rows = [...head, ...shown.map((l) => l.text), ...Array(room - shown.length).fill(""), ...foot].slice(0, this.height);
    return { rows: rows.map((l) => pad(l, w)), cursor: this.cursor };
  }

  // ---------- 키 ----------
  key(k) {
    if (k.name === "osc") this.look = look(k.reply) ?? this.look;
    else if (k.name === "mouse") this.mouse(k);
    else if (k.name === "ctrl+c") return this.making ? ((this.making = null), this.draw()) : this.io.quit?.();
    else if (this.making) this.makeKey(k);
    else if (this.searching) this.searchKey(k);
    else this.listKey(k.name.length === 1 ? qwertyOf(k.name) ?? k.name : k.name);
    this.draw();
  }
  listKey(n) {
    const by = { j: 1, down: 1, k: -1, up: -1, g: -1e6, home: -1e6, G: 1e6, end: 1e6, pagedown: 5, pageup: -5 }[n], c = this.find(this.pick);
    if (n !== "x") this.sure = null;
    if (by) this.move(by);
    else if (n === "enter" || n === " " || n === "right") this.activate(this.pick);
    else if (n === "left") this.io.leave?.();
    else if (n === "/") this.searching = true;
    else if (n === "n") this.making = new Editor();
    else if (n === "esc") this.search.set("");
    else if (n === "p" && c?.pr) this.io.url?.(c.pr);
    else if (n === "x" && c && c.state !== "done") {
      if (["working", "ask"].includes(c.state) && this.sure !== c.id) { this.sure = c.id; return this.say(c.state === "ask" ? "This task is asking you. Press x again to close it" : "Still working. Press x again to stop and close it"); }
      this.sure = null;
      // 정리한 작업 다음 작업을 고른다. 마지막이면 앞 작업이다.
      const left = this.rows().filter((r) => r.card && r.card.state !== "done").map((r) => r.key), at = left.indexOf(c.id);
      this.io.finish?.(c);
      if (this.find(c.id)?.state === "done") this.pick = left[at + 1] ?? left[at - 1] ?? "#done";
    } else if (n === "q") this.io.quit?.();
  }
  activate(key) {
    if (!key) return this.move(0);
    if (key[0] === "#") { const id = key.slice(1); if (!this.fold.delete(id)) this.fold.add(id); } else { const c = this.find(key); if (c) this.io.open?.(c); }
  }
  searchKey(k) {
    if (k.name === "esc") { this.search.set(""); this.searching = false; }
    else if (k.name === "enter" || k.name === "down") { this.searching = false; this.pick = this.rows().find((r) => r.card)?.key ?? this.pick; }
    else if (k.text != null) this.search.insert(oneLine(k.text) || " ");
    else this.search.key(k.name);
  }
  makeKey(k) {
    const e = this.making;
    if (k.name === "esc") this.making = null;
    else if (k.name === "enter") { const t = e.text.trim(); if (t) { this.making = null; const id = this.io.create?.(t); if (id) { this.pick = id; this.flash = null; this.search.set(""); } else this.making = e; } }
    else if (["shift+enter", "alt+enter", "ctrl+j"].includes(k.name)) e.insert("\n");
    else if (k.text != null) e.insert(k.text);
    else e.key(k.name, this.width - 3);
  }
  mouse(k) {
    if (k.btn === 64 || k.btn === 65) { this.pick = null; this.top = Math.max(0, this.top + (k.btn === 64 ? -3 : 3)); return; }
    const h = k.btn === 0 && k.press ? this.hits[k.row - 1] : null;
    if (!h?.key) return;
    if (h.url && k.col >= h.url[0] && k.col <= h.url[1]) return this.io.url?.(h.url[2]);
    this.pick = h.key; this.activate(h.key);
  }
}
