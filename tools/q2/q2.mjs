// q2 메인 앱: 사이드바(기기 그룹) + 대화 + 모달 + 기기 연결을 묶는다.
import { createSidebar, GLOBAL, keysOfHangul } from './sidebar.mjs';
import { createChatStore } from './chat.mjs';
import { decideList, decideKeyOf, stampOf, decideStats, DECIDE } from './decide.mjs';
import { createModal, boardOf, modalRows } from './modal.mjs';
import { readCardFile, pickText, questionOf, progressLines, redoText, sendsNow } from './cardbox.mjs';
import { createLink, loadMachines, sockTransport, sshTransport, LOCAL } from './machines.mjs';

// opts: {sock, machineNames, transports?:{name:fn}, sshBin, retryMs, now, onRender}
export function createApp(opts = {}) {
  const { sock, sshBin = 'ssh', retryMs = 2000, now = Date.now, onRender = () => {} } = opts;
  const names = opts.machineNames ?? loadMachines(opts.machinesFile);
  const data = new Map();   // name -> {name, link, snap, holds, unread}
  const links = new Map();
  const records = new Map(); // `${machine}|${card}` -> records[]
  let active = LOCAL;       // 대화가 붙은 기기
  const view = { machine: LOCAL, card: GLOBAL };
  const list = [LOCAL, ...names.filter((n) => n !== LOCAL)];
  for (const n of list) data.set(n, { name: n, link: { state: 'down' }, snap: { queues: [] }, holds: [], unread: new Set() });

  const sendTo = (m, msg) => links.get(m)?.send(msg) ?? false;
  const run = async (machine, req) => {
    const id = Date.now() + Math.random();
    return sendTo(machine, { type: 'cmd', id, cmd: 'sidebar', args: req }) ? { ok: true, text: `${machine} 로 보냄` } : { ok: false, text: `${machine} 연결 끊김` };
  };
  // 「정할 것」 묶음: 내 확인이 필요한 작업만 한 장씩. on 묶음 안 · hold 반영/답을 하러 판을 잠깐 닫음 · cur 지금 장.
  const decide = { on: false, hold: false, cur: null, skipped: [], acted: new Map() };
  const dList = () => decideList([...data.values()], decide);
  const sidebar = createSidebar({
    machines: [...data.values()], now, run,
    decide: (ms) => ({ n: decideList(ms, decide).length, work: decideStats(ms).work }),
    // 방금 처리해 큐가 아직 안 바뀐 장은 목록에서도 뺀다. 상태 줄 수와 「# 내 차례」 줄 수가 같다.
    hide: (machine, card, it) => decide.acted.get(`${machine}|${card}`) === stampOf(it),
    onOpen: ({ machine, card }) => (card === DECIDE ? openDecide() : open(machine ?? view.machine, card)),
  });
  // 대화 저장소는 기기마다 따로(같은 카드 이름이 겹쳐도 안 섞인다). 고른 기기의 것이 현재 대화다.
  const stores = new Map(list.map((m) => [m, createChatStore({
    load: (card) => records.get(`${m}|${card}`) ?? [],
  })]));
  // 판을 Esc 로 닫으면 묶음에서 나온다. 반영·답을 하러 닫은 것(hold)은 묶음이 이어진다.
  const modal = createModal({ onChange: (open) => { if (!open && !decide.hold) decide.on = false; onRender(); } });
  const refresh = () => {
    // 처리해 둔 장: 큐에서 내 차례가 끝났거나 새 결과가 왔으면 표시를 지운다.
    const mine = new Map(decideList([...data.values()]).map((x) => [decideKeyOf(x), stampOf(x.it)]));
    for (const [k, st] of decide.acted) if (mine.get(k) !== st) decide.acted.delete(k);
    decide.skipped = decide.skipped.filter((k) => mine.has(k));
    sidebar.update([...data.values()]);
    // 열린 장이 다른 데서 처리돼 사라졌으면 다음 장으로. 남아 있으면 장 수만 맞춘다(찍은 표시는 그대로).
    if (decide.on && modal.card?.deck) {
      const list = dList(), i = list.findIndex((x) => decideKeyOf(x) === decide.cur);
      if (i < 0) openDecide(modal.card.deck.i); else modal.card.deck = { i, n: list.length };
    }
    onRender();
  };

  function open(machine, card = GLOBAL) {
    if (machine && stores.has(machine)) active = machine;
    view.machine = active; view.card = card;
    data.get(active)?.unread.delete(card);
    sidebar.select(card === GLOBAL ? null : active, card);
    stores.get(active).open(card); refresh();
  }

  function onMessage(machine, msg) {
    if (msg.type !== 'event') return;
    const d = data.get(machine);
    if (msg.event === 'snapshot' && msg.snap) { d.snap = msg.snap; d.holds = msg.snap.tasks ?? []; refresh(); return; }
    const rec = msg.event === 'record' ? msg.record : null;
    if (!rec?.card) return;
    const k = `${machine}|${rec.card}`;
    if (!records.has(k)) records.set(k, []);
    records.get(k).push(rec);
    if (stores.get(machine).ingest(rec) && machine === active) onRender();
    if (!(machine === view.machine && rec.card === view.card)) { d.unread.add(rec.card); refresh(); }
  }
  const onLink = (name, l) => { data.get(name).link = l; refresh(); };

  for (const n of list) {
    const transport = opts.transports?.[n] ?? (n === LOCAL ? sockTransport(sock) : sshTransport(n, { sshBin }));
    // 붙을 때마다 그 기기에서 마지막으로 본 seq 뒤부터 다시 받는다(처음이면 0 → 전부).
    const attachMsg = () => ({ type: 'attach', after: stores.get(n).lastSeq || 0 });
    links.set(n, createLink({ name: n, transport, now, retryMs, attachMsg, onMessage, onLink }));
  }
  // 큐 카드(q ls --json 한 장) → 카드 모달이 읽는 모양.
  function cardView(r) {
    const it = r.it;
    const status = it.state === 'inbox' ? `내 확인 필요${it.questions?.length ? ' · 물음' : it.pr ? ' · 결과' : ''}`
      : it.state === 'todo' ? (it.running ? '진행 중' : '할 일') : it.state === 'done' ? '끝' : it.state;
    const ciOf = (c) => (!c ? null : c.state === 'success' ? 'pass' : c.state === 'failure' ? 'fail' : null);
    const prs = it.pr ? [{ repo: String(it.repo ?? '').split('/').pop(), num: (String(it.pr).match(/(\d+)$/) || [])[1], base: it.base ?? 'main', ci: ciOf(it.ci) }] : [];
    const review = it.review || it.caution_n ? { cautions: it.caution_n || 0, head: it.check?.head?.slice(0, 7) } : null;
    return { ...it, id: r.card, title: it.title ?? '', status, prs, review, ci: it.ci?.checks ?? [], stem: it.topic ?? null };
  }
  // 카드 한 장 → 카드 판. 진행(PR·CI·맡긴 일)은 e 로 펼친 화면에 붙는다.
  const boxOf = (r) => ({ cardbox: true, it: r.it, card: r.card, machine: r.machine, local: r.machine === LOCAL,
    body: r.machine === LOCAL ? readCardFile(r.it?.file) : null, expanded: false, scroll: 0, progress: progressLines(modalRows(cardView(r), now())) });
  // 「정할 것」 묶음의 i 번째 장을 연다. 없으면 판을 닫고 맨 위 상태 줄(「내 차례 없음.」)에 선다. 아래에 따로 알리지 않는다.
  function openDecide(i = 0) {
    const list = dList();
    if (!list.length) {
      decide.on = false; decide.hold = false; decide.cur = null;
      modal.close(); sidebar.select(null, DECIDE);
      onRender(); return null;
    }
    const x = list[Math.max(0, Math.min(i, list.length - 1))];
    decide.on = true; decide.hold = false; decide.cur = decideKeyOf(x);
    sidebar.select(x.machine, x.card);   // m·o·a 가 이 카드에 간다
    modal.open({ ...boxOf(x), deck: { i: list.indexOf(x), n: list.length } });
    return x;
  }
  const dIndex = () => dList().findIndex((x) => decideKeyOf(x) === decide.cur);
  function decideStep(d = 1) { const n = dList().length, i = dIndex(); return n ? openDecide(i < 0 ? 0 : (i + d + n) % n) : openDecide(); }
  // 나중에: 지금 장을 맨 뒤로 보낸다. 큐는 바꾸지 않는다.
  function decideSkip() {
    const i = dIndex(); if (i < 0) return openDecide();
    decide.skipped = [...decide.skipped.filter((k) => k !== decide.cur), decide.cur];
    return openDecide(i);
  }
  // 반영·확인·답을 하러 판을 닫기 직전에 부른다.
  function decideHold() { if (decide.on) decide.hold = true; }
  // 그 일이 끝나 목록으로 돌아왔을 때 부른다. acted 면 그 장을 빼고 다음 장, 취소했으면 같은 장을 다시 연다.
  function decideResume(acted = false) {
    if (!decide.on || !decide.hold || sidebar.mode !== 'list') return false;
    const list = dList(), i = list.findIndex((x) => decideKeyOf(x) === decide.cur);
    if (acted && i >= 0) { decide.acted.set(decide.cur, stampOf(list[i].it)); sidebar.update([...data.values()]); }   // 목록에서도 뺀다
    openDecide(Math.max(0, i));
    return true;
  }
  // 카드 줄 위에서 i → 카드 모달. 전체·줄기 줄 위에서 i → 현황판. 「정할 것」 줄 위에서 i → 묶음.
  function modalKey(key) {
    const r = sidebar.selected;
    let target = null;
    if (!modal.isOpen && key === 'i' && r?.kind === 'decide') { openDecide(); return true; }
    if (r?.kind === 'card') target = boxOf(r);
    else if (r?.kind === 'global') target = boardOf([...data.values()], { now: now() });
    else if (r?.kind === 'stem') target = boardOf([...data.values()].filter((d) => d.name === r.machine), { stem: r.card, now: now() });
    return modal.handleKey(key, target);
  }
  // 결정 판의 「다시」: ✗ 항목을 q say 로 한 번 보낸다. 머지는 부르지 않는다. 보내면 카드 판을 닫는다(찍은 표시는 사라진다).
  async function redo(box = modal.card) {
    const text = box?.cardbox ? redoText(box) : null;
    if (!text) return null;
    if (box.deck) decideHold();
    modal.close();
    const r = await run(box.machine, { action: 'say', card: box.card, text });
    decideResume(r?.ok !== false);   // 묶음이면 다음 장으로
    onRender();
    return r;
  }
  return {
    sidebar, get chat() { return stores.get(active); }, modal, modalKey, redo, data, links, get view() { return { ...view }; },
    openDecide, decideStep, decideSkip, decideHold, decideResume, decideCount: () => dList().length, get decideOn() { return decide.on; },
    start() { for (const l of links.values()) l.start(); },
    stop() { for (const l of links.values()) l.stop(); },
    open, render: (o) => ({ sidebar: sidebar.render(o), chat: stores.get(active).render(o) }),
  };
}

// ── TTY entry point ──
if (import.meta.url === `file://${process.argv[1]}`) {
  const { IMG_MARK, parseImgMark, viewLabel, strWidth, wrap, promptLines, pickOf, pickKey, pickHint, pickButtons, pickCycle, barLines, sideColumn } = await import('./chat.mjs');
  const { fit, pad, strip, cellWidth } = await import('../q/tui.mjs');
  const { decideKey, decideState, decideTap, primaryOf, optsOf } = await import('./cardbox.mjs');
  const { spawn, spawnSync } = await import('node:child_process');
  if (!process.stdin.isTTY) { console.error('q2: 터미널(TTY)에서 실행해 주세요'); process.exit(1); }

  const sock = process.env.Q2_SOCK || `${process.env.HOME}/.q2/q2d.sock`;
  const chatCache = { st: null, key: '', exp: -1, lines: [] };   // 접어 둔 대화 줄
  // 그림(kitty 그래픽). 보낸 그림은 id 로 기억하고, 놓을 자리가 바뀌었거나 그 줄을 다시 썼을 때만 다시 놓는다.
  const { canDraw, pngOf: imgPng, transmit, place, clearAll: imgClear } = await import('./img.mjs');
  const IMG = { on: canDraw(), ids: new Map(), key: '' };
  function placePics(list, diff) {
    if (!IMG.on) return '';
    const key = list.map((p) => `${p.path}@${p.row}`).join('|');
    const touched = list.some((p) => diff.includes(`\x1b[${p.row};1H`));
    if (key === IMG.key && !touched) return '';
    IMG.key = key;
    let o = imgClear(false);
    for (const p of list) {
      const png = imgPng(p.path); if (!png) continue;
      if (!IMG.ids.has(p.path)) { IMG.ids.set(p.path, 7000 + IMG.ids.size); o += transmit(IMG.ids.get(p.path), png.buf); }
      o += `\x1b[${p.row};4H` + place(IMG.ids.get(p.path), p.cols, p.rows);
    }
    return o;
  }
  const frame = { rows: [], size: '' };   // 지난번 그린 줄들(바뀐 줄만 다시 보낸다)
  // 밝은 바탕이면 옅은 색을 짙게 바꿔 그린다. Q2_THEME=light|dark 가 먼저고, 없으면 터미널 바탕색(OSC 11)을 5초마다 묻는다.
  const { lightRow, bgIsLight, OSC11 } = await import('./theme.mjs');
  const THEME = process.env.Q2_THEME;
  let light = THEME === 'light' || (THEME !== 'dark' && process.platform === 'darwin'
    && spawnSync('defaults', ['read', '-g', 'AppleInterfaceStyle'], { encoding: 'utf8' }).stdout.trim() !== 'Dark');
  const setLight = (v) => { if (v === null || v === light) return; light = v; frame.rows = []; draw(); };
  if (THEME !== 'light' && THEME !== 'dark') { const ask = () => process.stdout.write('\x1b]11;?\x07'); ask(); setInterval(ask, 5000).unref(); }
  let oscBuf = '';
  // 키로 바뀐 화면은 바로 그린다. 데몬 소식(에이전트가 글을 흘려 쓰는 중 등)은 30ms 에 한 번까지만 그린다.
  let scheduled = false, soonT = null, lastPaint = 0;
  const draw = () => { if (scheduled) return; scheduled = true; clearTimeout(soonT); soonT = null; setImmediate(() => { scheduled = false; lastPaint = performance.now(); paint(); }); };
  const drawSoon = () => { if (scheduled || soonT) return; soonT = setTimeout(() => { soonT = null; draw(); }, Math.max(0, 30 - (performance.now() - lastPaint))); };
  const app = createApp({ sock, onRender: drawSoon });

  let focus = 'side';     // 'side' | 'chat'
  let input = '';

  const dot = (st) => (st === 'live' ? '\x1b[32m●\x1b[0m' : st === 'sleep' ? '\x1b[33m●\x1b[0m' : '\x1b[31m●\x1b[0m');

  // Q2_PROF=<파일>: 그린 장마다 「ms 바이트 이유」를 남긴다(속도 재기용).
  const PROF = process.env.Q2_PROF ? (await import('node:fs')).createWriteStream(process.env.Q2_PROF, { flags: 'a' }) : null;
  if (PROF) { let last = performance.now(); setInterval(() => { const n = performance.now(), lag = n - last - 50; last = n; if (lag > 15) PROF.write(`lag ${lag.toFixed(0)}\n`); }, 50).unref(); }
  function paint() {
    if (!PROF) return paint0();
    const t = performance.now(), w0 = process.stdout.bytesWritten ?? 0;
    paint0();
    PROF.write(`${(performance.now() - t).toFixed(2)} ${(process.stdout.bytesWritten ?? 0) - w0} w${(globalThis.__wms ?? 0).toFixed(1)}\n`);
  }
  function paint0() {
    const W = process.stdout.columns || 120, H = process.stdout.rows || 40;
    // 목록·대화·카드 판 가운데 하나만 온 폭으로 그린다. 창 폭과 상관없이 폰과 같다.
    // 정할 것이 있으면 그 묶음부터 보인다. 큐를 처음 읽었을 때 한 번만이다.
    if (!layout.greeted && [...app.data.values()].some((d) => d.snap?.queues?.length)) {
      layout.greeted = true;
      if (focus === 'side' && !app.modal.isOpen && app.sidebar.mode === 'list' && app.decideCount() > 0) app.openDecide();
    }
    const pane = app.modal.isOpen ? 'modal' : focus === 'chat' || app.sidebar.mode === 'input' ? 'chat' : 'list';
    // 누르는 단추는 화면마다 오른쪽 위에 세로로 쌓는다. 폰에서 키보드를 올리지 않고 고른다.
    // 맨 아래 줄에는 대화의 선택지 단추만 둔다. 글이 길어 세로 칸에 들어가지 않는다.
    const bar = barLines(pane === 'chat' ? barItems(pane) : [], W);
    layout.bodyH = H - 1 - bar.lines.length;
    layout.bar = { top: H - bar.lines.length + 1, hits: bar.hits };
    // 목록과 대화에는 테두리 단추가 없다. 머리줄 오른쪽 글자(「m 말하기 · ? 도움말」, 「Esc 목록 · 현황 …」)가 그 일을 한다.
    const listOnly = pane === 'list' && app.sidebar.mode === 'list';
    // 현황·도움 같은 판(결정 판이 아닌 것)도 머리줄 오른쪽 「Esc 닫기」로 닫는다.
    const plainModal = pane === 'modal' && !app.modal.card?.cardbox;
    const sideIt = pane === 'chat' || listOnly || plainModal ? [] : barItems(pane).filter(([label]) => label !== '\n');
    // 테두리 단추를 빈 줄 없이 붙여 쌓는다(테두리가 단추를 가른다). 판 높이에 다 들어가지 않으면 테두리 없이 쌓는다.
    const n = sideIt.length, fits = [{ box: true, h: 3 * n }, { h: n }];
    const side = sideColumn(sideIt, fits.find((f) => f.h <= layout.bodyH) ?? {});
    layout.side = side.cells.length ? { x0: W - side.width + 2, hits: side.hits } : null;
    // 단추 칸은 판 위에 떠 있다(fixed). 판은 온 폭으로 그리고, 단추가 있는 줄만 그 오른쪽을 단추가 덮는다.
    const cw = W;
    layout.sw = pane === 'chat' ? -1 : pane === 'modal' ? W + 1 : W;   // 마우스 좌표: 대화만 그리면 1열부터 대화다
    const bodyH = H - 1 - bar.lines.length;   // 위 1줄(q2 · 기기 · 복사 알림) · 판 하나 · 단추 줄

    // 목록: 끝까지 내려간다.
    const sLines = app.sidebar.render({ width: cw, height: bodyH, color: true, active: focus === 'side' });
    const footRow = sLines.findLastIndex((l) => strip(l).startsWith('> '));

    // 대화: 머리줄 · 대화(위에서 내려옴) · 입력줄 · 안내줄
    // 입력칸: 여러 줄이면 위로 자란다(최대 8줄, 넘치면 앞쪽은 「… 위 N줄」).
    const MAXIN = Math.max(3, Math.min(8, Math.floor(bodyH / 3)));
    let prompt, caret = null;   // caret: 입력칸 글자 끝의 화면 칸(대화칸 안 0부터)
    const sideIn = app.sidebar.mode === 'input' ? app.sidebar.pending : null;   // 답·새 카드 입력은 오른쪽 입력칸에 보인다
    // 에이전트의 마지막 답이 선택지로 끝났으면 숫자 키로 고른다(입력줄이 비었을 때만).
    const picks = sideIn ? [] : pickOf(app.chat.state());
    // 입력줄은 목록 맨 아래와 같은 것(promptLines)을 쓴다. 말하는 중이 아니면 커서만 그리고 고를 것 수를 안내한다.
    const text = focus === 'chat' || sideIn ? (sideIn ? app.sidebar.input : input) : '';
    const hint = picks.length && text === '' ? (focus === 'chat' ? pickHint(picks) : `Tab 으로 말하기 · 고를 것 ${picks.length}개`) : '';
    const pl = promptLines(text, { width: cw, hint, max: MAXIN });
    prompt = pl.lines;
    if (focus === 'chat' || sideIn) caret = pl.caret.col;
    if (sideIn) prompt.unshift(` \x1b[1;33m${sideIn.action === 'answer' ? `${sideIn.card} 에 답` : `${sideIn.queue} 새 작업`}\x1b[0m\x1b[90m · Enter 보내기 · Alt+Enter 줄바꿈 · Esc 그만\x1b[0m`);
    const foot = ['', ...prompt];
    const room = bodyH - 2 - foot.length;   // 머리줄 + 빈 줄
    // 대화 줄은 대화·폭이 그대로면 다시 접지 않는다(스크롤 한 칸마다 전부 다시 접으면 굼뜨다).
    const st = app.chat.state(), ckey = `${app.view.machine}|${app.view.card}|${cw}`;
    if (chatCache.st !== st || chatCache.key !== ckey || chatCache.exp !== app.chat.expandedSize) {
      // 대화 줄은 머리줄(「demo/010 · 로컬」)과 같은 칸에서 시작한다.
      const lines = app.chat.render({ width: cw - 2, color: true, images: IMG.on }).map((l) => ' ' + l);
      // 위로 올려 보는 중에 새 줄이 붙으면 보던 자리를 지킨다.
      if (chatCache.key === ckey && scroll > 0 && lines.length > chatCache.lines.length) {
        const add = lines.length - chatCache.lines.length; scroll += add; scrollTarget += add;
      }
      Object.assign(chatCache, { st, key: ckey, exp: app.chat.expandedSize, lines });
    }
    const cAll = chatCache.lines;
    const maxScroll = Math.max(0, cAll.length - room); layout.maxScroll = maxScroll;
    scroll = Math.max(0, Math.min(scroll, maxScroll)); scrollTarget = Math.max(0, Math.min(scrollTarget, maxScroll));
    const shown = cAll.slice(Math.max(0, cAll.length - room - scroll), cAll.length - scroll);
    const head = `\x1b[1m ${viewLabel(app.view.card)}\x1b[0m\x1b[90m · ${app.view.machine}${scroll ? `   ↑ ${scroll}줄 위` : ''}\x1b[0m`;
    const cLines = [head, '', ...shown];
    // 그림 자리: 표시 줄은 비우고, 그 줄(화면 r+2 줄, 4칸)에 kitty 그림을 놓는다. 판이 떠 있거나 목록이면 놓지 않는다.
    const pics = [];
    cLines.forEach((l, r) => { const m = l.startsWith(` ${IMG_MARK}`) ? parseImgMark(l.slice(1)) : null; if (m) { pics.push({ ...m, row: r + 2 }); cLines[r] = ''; } });
    const picRoom = bodyH - foot.length + 1;   // 그림 아래 끝이 입력줄을 덮지 않게 넘치는 그림은 놓지 않는다
    for (let i = pics.length - 1; i >= 0; i--) if (pics[i].row + pics[i].rows - 1 > picRoom) pics.splice(i, 1);
    while (cLines.length < bodyH - foot.length) cLines.push('');
    cLines.push(...foot);
    layout.chat = cLines.map((l) => strip(l)); layout.chatRows = bodyH - foot.length;

    const box = app.modal.card?.cardbox;
    const mStr = box ? app.modal.render({ width: cw - 1, height: bodyH, color: true, progress: app.modal.card.progress })
      : app.modal.render({ width: cw - 6, height: bodyH - 2 });   // 현황·도움은 온 폭으로 위에 붙여 그린다
    const mLines = mStr ? mStr.split('\n') : [];
    // 결정 판이 넘치는지는 그려 봐야 안다. 바뀌었으면 단추 줄(▲▼)을 맞추려고 한 번 더 그린다.
    if (box && !!app.modal.card.over !== layout.over) { layout.over = !!app.modal.card.over; setImmediate(draw); }
    if (!box) layout.over = false;
    const mTop = box ? 0 : 1;

    // 머리줄: 「q2/로컬 ●」 · 오른쪽 끝에 목록이면 「m 말하기  ? 도움말」, 대화면 「Esc 목록  현황  줄바꿈  Enter 보내기」. 글자를 눌러도 그 키와 같다.
    //   키가 빈 글자(현황·줄바꿈)는 누르기만 한다. 대화에서는 글자 키가 입력칸으로 간다.
    const status = [...app.data.values()].map((d) => `${d.name} ${dot(d.link?.state)}`).join(' ');
    const left = ` \x1b[1mq2\x1b[0m/${status}${flash ? `   \x1b[32m${flash}\x1b[0m` : ''}${newCode ? '   \x1b[33m새 버전 · r 다시 켜기\x1b[0m' : ''}`;
    const heads = listOnly ? headKeys() : pane === 'chat' ? chatKeys() : plainModal ? [['Esc', '닫기', () => onKey('\x1b')]] : [];
    const keyText = (key, label) => (key ? `${key} ${label}` : label);
    const rText = heads.map(([key, label]) => (key ? `\x1b[32m${key}\x1b[0m ${label}` : label)).join('  ');
    const rw = strWidth(strip(rText));
    layout.head = [];
    let out = '';
    if (rw && W > rw + 8) {
      let x = W - rw;   // 1부터 세는 칸
      for (const [key, label, run] of heads) { const w = strWidth(keyText(key, label)); layout.head.push({ x0: x, x1: x + w - 1, run }); x += w + 2; }
      out += pad(fit(left, W - rw - 1), W - rw - 1) + rText + ' \x1b[K\n';
    } else out += fit(left, W) + '\x1b[K\n';
    for (let r = 0; r < bodyH; r++) {
      let c = cLines[r] ?? '';
      // 판이 떠 있으면 뒤의 대화는 그리지 않는다. 판 밖 줄은 비운다.
      if (mLines.length) c = r >= mTop && r < mTop + mLines.length ? (box ? ' ' : '  ') + mLines[r - mTop] : '';
      if (sel && !mLines.length) c = paintSel(r, c, cw);
      // 온 폭을 빈칸까지 채우고 \x1b[K 는 쓰지 않는다. 줄바꿈을 끈 터미널은 커서가 마지막 칸에 남아 그 글자를 지운다.
      const body = pane === 'list' ? sLines[r] ?? '' : c, cell = side.cells[r];
      out += cell ? pad(under(body, W - side.width), W - side.width) + cell : pad(body, W);
      if (r < bodyH - 1) out += '\n';
    }
    for (const l of bar.lines) out += '\n' + pad(l, W);
    // 숨긴 커서를 입력칸 글자 끝으로 옮긴다. 폰 키보드는 조합 중인 한글을 커서 자리에 그리기 때문이다.
    const mc = box ? app.modal.card.caret : null;   // 결정 판의 쓰는 줄
    const caretSeq = mc ? `\x1b[${2 + mc.row};${Math.min(W, mc.col + 2)}H`
      : caret !== null && !mLines.length && pane !== 'list' ? `\x1b[${bodyH + 1};${Math.min(W, caret + 1)}H`
      // 목록: 커서를 맨 아래 「> 」 칸에 둔다. 한글 자판으로 누른 조합 글자가 그 자리에 뜬다(줄기 줄 끝에 뜨지 않는다).
      : listOnly && footRow >= 0 ? `\x1b[${footRow + 2};3H` : '';
    // 바뀐 줄만 보낸다. 한 장을 통째로 다시 쓰면 터미널(특히 SSH·폰)이 그걸 다 삼키느라 굼뜨다.
    const rows = out.split('\n').map((r) => (light ? lightRow(r) : r)), size = `${W}x${H}`;
    if (frame.size !== size) { frame.rows = []; frame.size = size; }
    let diff = '';
    // 줄을 먼저 지우고 쓴다. 쓴 뒤 \x1b[K 는 온 폭 줄의 마지막 칸을 지운다(줄바꿈을 끈 터미널은 커서가 그 칸에 남는다).
    for (let i = 0; i < rows.length; i++) if (frame.rows[i] !== rows[i]) diff += `\x1b[${i + 1};1H\x1b[2K${rows[i]}`;
    for (let i = rows.length; i < frame.rows.length; i++) diff += `\x1b[${i + 1};1H\x1b[K`;
    frame.rows = rows;
    out = '\x1b[?2026h' + diff + placePics(pane === 'chat' && !app.modal.isOpen ? pics : [], diff) + caretSeq + '\x1b[?2026l';
    const tw = performance.now(); process.stdout.write(out); globalThis.__wms = performance.now() - tw;
  }

  // 단추 줄: [글, 누르면 할 일]. 대화 화면은 입력칸이 키를 먹으므로 따로 정한다. 나머지는 키 안내를 단추로 바꾼다.
  function barItems(pane) {
    const k = (ch) => () => onKey(ch);
    if (pane === 'chat') {
      const sideIn = app.sidebar.mode === 'input', r = app.sidebar.selected;
      // 고를 것이 있으면 선택지 글이 든 단추를 맨 앞에 둔다. 누르면 입력줄에 채우고, 「보내기」로 보낸다.
      const W = process.stdout.columns || 120;
      const picks = sideIn ? [] : pickButtons(app.chat.state(), input, W).map(([label, key]) => [label, k(key)]);
      return picks;   // 선택지 단추만 아래 줄에 둔다. 나머지는 chatKeys 가 머리줄 오른쪽에 둔다
    }
    // 정할 카드: 답은 카드 안의 줄을 누른다. 아래 단추는 넘기기·물어보기·닫기만 한 줄로 둔다.
    const gb = app.modal.card?.cardbox ? app.modal.card : null;
    if (pane === 'modal' && gb && !gb.expanded && optsOf(gb).length && !decideState(gb).editing) {
      const turn = (ch) => () => { for (let i = Math.max(1, layout.bodyH - 6); i > 0; i--) onKey(ch); };
      return [...(gb.over ? [['▲', turn('k')], ['▼', turn('j')]] : []), ...(gb.deck ? [['다음 ›', k('n')]] : []),
        ['물어보기', k('\t')], ...(gb.over ? [] : [['자세히', k('e')]]), ['닫기', k('\x1b')]];
    }
    const CODE = { Enter: '\r', Esc: '\x1b', Tab: '\t', Space: ' ' }, out = [];
    for (const [key, label] of keyList()) {
      if (key === 'q') continue;   // 잘못 눌러 끝나지 않게 끝은 단추로 두지 않는다
      // 펼친 카드 판은 길다. ▲▼ 는 한 화면씩 넘긴다.
      const page = (ch) => () => { for (let i = Math.max(1, layout.bodyH - 6); i > 0; i--) onKey(ch); };
      if (key === 'j/k') { if (pane === 'modal') out.push(['▲', page('k')], ['▼', page('j')]); continue; }
      if (/^1~\d$/.test(key)) { for (let i = 1; i <= Number(key.slice(2)); i++) out.push([String(i), k(String(i))]); continue; }
      if (key.includes('/')) { for (const o of key.split('/')) out.push([o, k(o)]); continue; }
      out.push([label, k(CODE[key] ?? key), key]);
    }
    // 목록: 자주 쓰는 단추만 한 줄로 둔다(정할 것 · 작업 보기/현황 · 대화). 나머지는 「⋯」 뒤에 있다.
    if (pane === 'list' && app.sidebar.mode === 'list') {
      const kind = app.sidebar.selected?.kind;
      const first = new Set(['d', 'i', 'Enter', ...(kind === 'queue' ? ['Space'] : []), ...(kind === 'decide' ? ['Tab'] : [])]);
      const main = out.filter((x) => first.has(x[2])), rest = out.filter((x) => !first.has(x[2]));
      if (!rest.length) return main;
      return [...main, ...(layout.more ? [['\n'], ...rest] : []), [layout.more ? '⋯ 접기' : '⋯', () => { layout.more = !layout.more; }]];
    }
    return out;
  }

  // 대화 화면 머리줄 오른쪽 글자 단추: [키, 글, 누르면 할 일]. 목록의 HEAD_KEYS 와 같은 꼴이다.
  function chatKeys() {
    const k = (ch) => () => onKey(ch);
    const sideIn = app.sidebar.mode === 'input', r = app.sidebar.selected;
    return [['Esc', '목록', sideIn ? () => app.sidebar.key('esc') : () => { focus = 'side'; }],
      ...(sideIn ? [] : [['', r?.kind === 'card' ? '작업 보기' : '현황', () => { focus = 'side'; app.modalKey('i'); }]]),
      ['', '줄바꿈', sideIn ? () => app.sidebar.key('newline') : () => { input += '\n'; }], ['Enter', '보내기', k('\r')]];
  }

  // 키 안내: 지금 누를 수 있는 키만. 단추 줄이 이것으로 단추를 만든다.
  function keyList() {
    let keys;
    if (app.modal.card?.cardbox) {
      const b = app.modal.card, { q } = questionOf(b.it), d = decideState(b);
      keys = b.expanded ? [['j/k', '넘기기'], ['e', '접기'], ['Tab', '대화'], ['Esc', '닫기']]
        : d.editing ? [['Enter', '보내기'], ['Esc', '그만']]
        : d.panel ? [...(b.over ? [['j/k', '넘기기']] : []), ['1', primaryOf(b).label], ['2', '고쳐 달라고 하기'], ...(b.deck ? [['3', '나중에']] : []), ['e', '자세히'], ['Esc', '닫기']]
        : [...(q?.options?.length ? [[q.options.map((o) => o.key).join('/'), '고르기']] : []), ['a', '답'],
          ...(b.it?.state === 'inbox' && b.it?.pr && !q ? [['m', '반영']] : []), ['e', '펼치기'], ['Tab', '대화'], ['Esc', '닫기']];
      if (b.deck && !b.expanded && !d.editing)
        keys = [...keys.filter(([key]) => key !== 'Esc' && key !== 'Tab'), ['p', '‹ 이전'], ...(d.panel ? [] : [['s', '나중에']]), ['Tab', '물어보기'], ['n', '다음 ›'], ['Esc', '닫기']];
    } else if (app.modal.isOpen) keys = [['Esc', '닫기']];
    else if (focus === 'chat') keys = [];   // 말하는 중에는 키 줄을 비운다. 키는 ? 도움에 있다.
    else if (app.sidebar.mode === 'confirm') keys = [['y', '한다'], ['n', '안 한다']];   // 단추는 바로 정한다. 키는 ←→ 와 Enter 도 먹는다
    else if (app.sidebar.mode === 'input') keys = [['Enter', '보내기'], ['Esc', '그만']];
    else {
      const r = app.sidebar.selected, dn = app.decideCount();
      // 정할 것이 없으면 Enter 는 아무것도 하지 않는다. 단추로 두지 않는다(목록 맨 위 줄이 「정할 것 없음」을 보인다).
      keys = r?.kind === 'decide' ? [['j/k', '이동'], ...(dn ? [['Enter', `정할 것 ${dn} 보기`]] : []), ['m', '말하기']]
        : [['j/k', '이동'], ['Enter', '대화'], ['m', '말하기'], ['i', r?.kind === 'card' ? '작업 보기' : '현황']];
      if (r?.kind === 'card' && r.it?.state === 'inbox') keys.push(['o', '확인'], ['F', '답']);
      if (r?.kind === 'card' || r?.kind === 'stem') keys.push(['a', '새 작업']);
      if (r?.kind === 'stem' && !r.live && !r.ended) keys.push(['X', '빼기']);
      if (dn && r?.kind !== 'decide') keys.unshift(['d', `정할 것 ${dn}`]);
      keys.push(['?', '도움'], ['q', '끝']);
    }
    return keys;
  }
  const HELP = { board: true, title: '키', sections: [
    { label: '목록 묶음', lines: ['# 내 차례          내가 정할 것 (제목이 굵다)', '# 작업 중          일꾼이 도는 중', '# 기다림           CI·판정·예약·할 일', '# 줄기             진행 중인 작업 묶음 (Enter 로 묶음 대화)', '# 운영 반영만 남음  작업 묶음 반영만 남음 (X 로 빼기 · y 로 확인)', '줄: 시각 제목 @큐/번호 꼬리 (오늘이 아니면 월/일)'] },
    { label: '목록', lines: ['j/k ↓↑   작업 옮기기', 'Enter    그 작업 대화 열기 (맨 위 줄은 정할 것)', 'm · Tab  말하기 (맨 위 줄에서는 전체 대화)', 'i        작업 상태(작업) · 현황(작업 묶음)', 'e        끝난 줄기 (날짜별 · Enter 대화 · a 새 작업으로 다시 살리기 · e·Esc 진행 목록)', 'd        정할 것만 한 장씩 (n 다음 · p 이전 · s 나중에)', '끌기     대화 긁어 복사 · 두 번 누르면 말 한 덩이', '붙여넣기 여러 줄 그대로 · Alt+Enter·Ctrl+J 줄바꿈', 'q        끝'] },
    { label: '작업 (내 확인 필요)', lines: ['i → m    반영 (y 로 확인)', 'o        확인함 기록 (y 로 확인)', 'F        답 보내기', 'a        새 작업 넣기'] },
    { label: '말하기', lines: ['Enter    보내기', 'Esc      목록으로'] },
  ] };

  // 마우스: 목록 줄 클릭으로 열기 · 대화 위 휠로 위아래.
  const fs = await import('node:fs');
  const layout = { sw: 0, bodyH: 0 };
  // 말하기: 상태 줄에 서 있으면 전체 대화로, 아니면 지금 대화로 간다.
  function talk() {
    if (app.sidebar.selected?.kind === 'decide' || !app.sidebar.selected) app.open(LOCAL, GLOBAL);
    focus = 'chat';
  }
  // 목록 머리줄 글자 단추. e 는 진행 목록 ↔ 끝난 줄기.
  const headKeys = () => [['m', '말하기', () => talk()], ['e', app.sidebar.view === 'ended' ? '진행 목록' : '끝난 줄기', () => app.sidebar.toggleView()], ['?', '도움말', () => app.modal.open(HELP)]];
  let scroll = 0, scrollTarget = 0, scrollT = null;
  // 부드러운 스크롤: 휠은 목표만 옮기고, 16ms 마다 남은 거리의 1/3 씩(적어도 한 줄) 다가간다.
  function scrollBy(d) {
    scrollTarget = Math.max(0, Math.min((layout.maxScroll ?? Infinity), scrollTarget + d));
    if (scrollT) return;
    const step = () => {
      const diff = scrollTarget - scroll;
      if (!diff) { scrollT = null; return; }
      scroll += Math.sign(diff) * Math.max(1, Math.round(Math.abs(diff) / 3));
      paint(); scrollT = setTimeout(step, 16);
    };
    step();
  }
  const scrollReset = () => { scroll = 0; scrollTarget = 0; };
  // 대화 긁기: 대화칸에서 끌어 고르고, 놓으면 복사한다(OSC 52 + 맥이면 pbcopy). 두 번 누르면 그 말 한 덩이.
  let sel = null, flash = '', lastClick = { t: 0, r: -1 };
  const cellsOf = (str) => { const o = []; for (const ch of str) { const w = cellWidth(ch.codePointAt(0)); o.push(ch); if (w === 2) o.push(''); } return o; };
  const ordered = () => { const a = sel.a, b = sel.b; return a.r < b.r || (a.r === b.r && a.c <= b.c) ? [a, b] : [b, a]; };
  function rangeOn(r) {
    const [a, b] = ordered();
    if (r < a.r || r > b.r) return null;
    return [r === a.r ? a.c : 0, r === b.r ? b.c + 1 : Infinity];
  }
  // 단추 밑에 깔린 줄: 「…」 없이 n 칸에서 끊는다. 단추가 덮은 것처럼 보인다.
  function under(s, n) {
    const f = fit(s, n + 1);
    return strWidth(strip(s)) > n ? f.replace(/…((?:\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;]*m)*)$/, '$1') : f;
  }
  function paintSel(r, c, cw) {
    const rg = rangeOn(r); if (!rg) return c;
    const cells = cellsOf((layout.chat[r] ?? '').padEnd(1));
    const [x0, x1] = [Math.max(0, rg[0]), Math.min(cells.length, rg[1])];
    if (x0 >= x1) return layout.chat[r] ?? '';
    return cells.slice(0, x0).join('') + '\x1b[7m' + cells.slice(x0, x1).join('') + '\x1b[0m' + cells.slice(x1).join('');
  }
  const CONT = /^\s*\u200b/;
  function selectedText() {
    const [a, b] = ordered(), lines = [];
    let gap = false;   // 앞 줄이 띄어쓰기에서 접혔으면 이을 때 그 칸을 되살린다
    for (let r = a.r; r <= b.r; r++) {
      const [x0, x1] = rangeOn(r), full = layout.chat[r] ?? '';
      const seg = cellsOf(full).slice(x0, x1 === Infinity ? undefined : x1).join('');
      const text = seg.replace(/\u200b/g, '').replace(/\s+$/, '');
      const was = gap; gap = / $/.test(seg);
      if (CONT.test(full) && lines.length && r > a.r) lines.at(-1).text += (was ? ' ' : '') + (seg.includes('\u200b') ? seg.slice(seg.indexOf('\u200b') + 1) : seg.replace(/^\s+/, '')).replace(/\s+$/, '');
      else lines.push({ text: x0 === 0 ? text : text.replace(/^\s+/, ''), whole: x0 === 0 });
    }
    // 대화 들여쓰기는 걷는다(줄 처음부터 고른 줄만)
    const whole = lines.filter((l) => l.whole && l.text.trim());
    const ind = whole.length ? Math.min(...whole.map((l) => l.text.match(/^ */)[0].length)) : 0;
    return lines.map((l) => (l.whole ? l.text.slice(ind) : l.text)).join('\n').replace(/^\n+|\n+$/g, '');
  }
  function copy(text) {
    if (!text) return;
    // 시험용: Q2_CLIP_FILE 이 있으면 진짜 클립보드 대신 그 파일에 쓴다.
    if (process.env.Q2_CLIP_FILE) { fs.writeFileSync(process.env.Q2_CLIP_FILE, text); flash = `복사함 · ${[...text].length}자`; setTimeout(() => { flash = ''; draw(); }, 1800); return; }
    process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
    if (process.platform === 'darwin' && !process.env.SSH_CONNECTION) { try { const p = spawn('pbcopy'); p.stdin.end(text); } catch {} }
    flash = `복사함 · ${[...text].length}자`; setTimeout(() => { flash = ''; draw(); }, 1800);
  }
  const chatCell = (x, y) => ({ r: y - 2, c: Math.max(0, x - layout.sw - 2) });
  const inChat = (x, y) => x > layout.sw + 1 && y >= 2 && y - 2 < layout.chatRows;

  function onMouse(b, x, y, up) {
    if (y === 1) {   // 머리줄 글자 단추
      if (up || (b & 3) !== 0 || (b & 32) || b >= 64) return;
      const h = (layout.head ?? []).find((t) => x >= t.x0 && x <= t.x1);
      if (h) { sel = null; h.run(); draw(); }
      return;
    }
    const sh = layout.side && x >= layout.side.x0 ? layout.side.hits.find((t) => t.row === y - 2) : null;
    if (sh) {
      if (up || (b & 3) !== 0 || (b & 32) || b >= 64) return;
      sel = null; sh.run(); draw(); return;
    }
    if (y >= layout.bar.top) {
      if (up || (b & 3) !== 0 || (b & 32) || b >= 64) return;
      const h = layout.bar.hits.find((t) => t.row === y - layout.bar.top && x >= t.x0 && x <= t.x1);
      if (h) { sel = null; h.run(); draw(); }
      return;
    }
    if (sel?.on) {
      if ((b & 32) && !up) { sel.b = chatCell(x, Math.max(2, Math.min(y, 1 + layout.chatRows))); return draw(); }
      if (up) {
        sel.on = false;
        if (sel.a.r === sel.b.r && sel.a.c === sel.b.c) {
          const now = Date.now(), dbl = now - lastClick.t < 700 && lastClick.r === sel.a.r;
          lastClick = { t: now, r: sel.a.r };
          if (!dbl) { sel = null; return draw(); }
          // 두 번 누름: 빈 줄 사이 한 덩이(말 하나·그림 하나)
          // 말 한 덩이: 머리줄(「q2  16:04」)과 빈 줄 사이. 머리줄을 눌렀으면 그 아래 덩이.
          const HEAD = /^ (q2|나|큐 소식)( {2}\d\d:\d\d)?\s*$/;
          const isBody = (r) => (layout.chat[r] ?? '').trim() && !HEAD.test(layout.chat[r]);
          let r0 = sel.a.r; if (!isBody(r0) && isBody(r0 + 1)) r0++;
          if (!isBody(r0)) { sel = null; return draw(); }
          let r1 = r0;
          while (r0 > 1 && isBody(r0 - 1)) r0--;
          while (r1 < layout.chatRows - 1 && isBody(r1 + 1)) r1++;
          sel = { a: { r: r0, c: 0 }, b: { r: r1, c: 1e4 } };
        }
        copy(selectedText()); draw(); return;
      }
    }
    if (up) return;
    const cbox = app.modal.card?.cardbox ? app.modal.card : null;
    if (cbox && (b === 64 || b === 65)) { cbox.scroll = Math.max(0, (cbox.scroll ?? 0) + (b === 64 ? -3 : 3)); return draw(); }   // 결정 판 위의 휠·쓸기
    if (b === 64 || b === 65) {                                             // 휠
      if (x > layout.sw + 1) { sel = null; scrollBy(b === 64 ? 3 : -3); return; }
      else app.sidebar.key(b === 64 ? 'k' : 'j');
      return draw();
    }
    if ((b & 3) !== 0 || (b & 32)) return;                                 // 왼쪽 누름만
    // 목록 맨 아래 「> 」 입력줄을 누르면 말하기다.
    if (x <= layout.sw && y === 1 + layout.bodyH && !app.modal.isOpen && app.sidebar.mode === 'list') { talk(); return draw(); }
    if (x <= layout.sw && y >= 2 && y < 2 + layout.bodyH && !app.modal.isOpen) {
      const idx = app.sidebar.top + (y - 2), r = app.sidebar.rows[idx];
      if (r?.fold && (r.kind === 'queue' || x <= r.depth * 2 + 3)) { app.sidebar.foldAt(idx); return draw(); }
      focus = 'side';   // 목록 어디를 눌러도 목록이 활성
      if (r?.selectable) { app.sidebar.select(r.machine, r.card); scrollReset(); if (app.sidebar.key('enter')?.open) focus = 'chat'; }
      return draw();
    }
    // 결정 판: 항목 줄을 누르면 그 항목을 체크한다(숫자 키와 같다). 상자 줄 0 은 위 테두리다.
    if (cbox) {
      const t = decideTap(cbox, (cbox.scroll ?? 0) + (y - 2) - 1);
      if (t === 'go') return onKey('1');
      if (typeof t === 'string' && t.startsWith('key:')) return onKey(t.slice(4));
      if (t === 'skip') app.decideSkip();
      if (t) draw();
      return;
    }
    if (app.modal.isOpen) return;
    if (inChat(x, y)) { focus = 'chat'; const p = chatCell(x, y); sel = { a: p, b: p, on: true }; return draw(); }   // 대화칸 누르면 말하기 활성
    if (x > layout.sw + 1 && y >= 2 + layout.chatRows) { focus = 'chat'; return draw(); } // 입력줄 클릭
  }

  const quit = () => { app.stop(); process.exit(0); };
  // 코드가 바뀌면 새 코드로 다시 뜬다. 글을 쓰는 중이거나 판이 떠 있으면 머리줄에 「새 버전 · r 다시 켜기」만 띄운다.
  //   다시 뜰 때는 보던 대화를 ~/.q2/resume.json 에 적고 75 로 끝낸다. q2 셸이 75 를 받으면 다시 띄운다.
  const RESUME = `${process.env.HOME}/.q2/resume.json`;
  let newCode = false;
  const idle = () => input === '' && !app.modal.isOpen && app.sidebar.mode === 'list' && !sel;
  function reload() {
    fs.writeFileSync(RESUME, JSON.stringify({ machine: app.view.machine, card: app.view.card, focus, at: Date.now() }));
    app.stop(); process.exit(75);
  }
  const { watchCode } = await import('./reload.mjs');
  watchCode({ dirs: [import.meta.dirname, `${import.meta.dirname}/../q`], onChange: () => { newCode = true; if (idle()) reload(); else draw(); } });

  function parse(ch) {
    if (ch === '\x1b[A') return { name: 'up' };
    if (ch === '\x1b[B') return { name: 'down' };
    if (ch === '\x1b[C') return { name: 'right' };
    if (ch === '\x1b[D') return { name: 'left' };
    if (ch === ' ') return { name: 'space', text: ' ' };
    if (ch === '\x1b') return { name: 'esc' };
    if (ch === '\r') return { name: 'enter' };
    if (ch === '\n') return { name: 'newline' };
    if (ch === '\x7f' || ch === '\b') return { name: 'backspace' };
    if (ch === '\t') return { name: 'tab' };
    if (ch === '\x03') return { name: 'ctrl-c' };
    if (ch.length > 1 && !ch.startsWith('\x1b')) return { name: 'paste', text: ch };
    return { name: ch, text: ch };
  }

  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  // 한 번에 여러 키가 들어오면(빠른 입력·tmux) 키 하나씩 나눈다. 대화 입력 중의 긴 묶음은 붙여넣기다.
  const tokens = (d) => d.match(/\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[[0-9;]*[A-Za-z~]|\x1b[\s\S]|[\s\S]/gu) ?? [];
  // 붙여넣기: 터미널이 \x1b[200~ … \x1b[201~ 로 감싸 준다(bracketed paste). 조각으로 나뉘어 와도 이어 받는다.
  // 감싸 주지 않는 터미널에서는, 말하는 중 한 번에 들어온 여러 줄 묶음을 붙여넣기로 본다.
  let pasting = null;
  const norm = (t) => t.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  function onPaste(t) {
    t = norm(t).replace(/\n$/, '');   // 끝 줄바꿈 하나는 버린다(줄째 복사하면 붙어 온다)
    if (!t) return;
    if (app.sidebar.mode === 'input') { app.sidebar.key({ name: 'paste', text: t }); return draw(); }
    if (app.modal.card?.cardbox && decideKey(app.modal.card, { name: 'paste', text: t }) === true) return draw();
    if (app.modal.isOpen) return;
    focus = 'chat'; sel = null; input += t; draw();
  }
  process.stdin.on('data', (d) => {
    // 바탕색 대답은 키가 아니다. 덩이가 나뉘어 오면 남은 조각을 다음 덩이 앞에 붙인다.
    if (oscBuf || d.includes('\x1b]')) {
      d = oscBuf + d; oscBuf = '';
      for (let m; (m = OSC11.exec(d));) { setLight(bgIsLight(m[0])); d = d.slice(0, m.index) + d.slice(m.index + m[0].length); }
      const k = d.indexOf('\x1b]11;');
      if (k >= 0 && d.length - k < 64) { oscBuf = d.slice(k); d = d.slice(0, k); }
    }
    while (d) {
      if (pasting !== null) {
        const end = d.indexOf('\x1b[201~');
        if (end < 0) { pasting += d; return; }
        pasting += d.slice(0, end); d = d.slice(end + 6);
        const t = pasting; pasting = null; onPaste(t);
        continue;
      }
      const start = d.indexOf('\x1b[200~');
      const before = start < 0 ? d : d.slice(0, start);
      if (before) {
        // 지우기가 섞인 덩이는 붙여넣기가 아니다. 폰 키보드는 한글을 조합하며 「지우기+새 글자」를 한 덩이로 보낸다.
        if (focus === 'chat' && [...before].length > 1 && !/[\x1b\x7f\b]/.test(before) && /[^\r\n][\r\n]+[^\r\n]|^[^\r\n\t]+$/.test(before)) onPaste(before);
        else for (const t of tokens(before)) onKey(t);
      }
      if (start < 0) return;
      pasting = ''; d = d.slice(start + 6);
    }
  });
  function onKey(ch) {
    if (sel && !sel.on && !ch.startsWith('\x1b[<')) sel = null;
    const mm = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(ch);
    if (mm) return onMouse(+mm[1], +mm[2], +mm[3], mm[4] === 'm');
    const k = parse(ch);
    if (k.name === 'ctrl-c') return quit();
    if (focus === 'chat') {
      if (ch === '\x1b\r' || ch === '\n') { input += '\n'; return draw(); }   // Alt+Enter · Ctrl+J 줄바꿈
      if (k.name === 'esc' || k.name === 'tab') focus = 'side';
      else if (k.name === 'enter') {
        const text = input.replace(/^\n+|\s+$/g, ''); input = '';
        scrollReset();
        if (text) app.links.get(app.view.machine)?.send({ type: 'cmd', id: Date.now(), cmd: 'prompt', card: app.view.card === '_global' ? undefined : app.view.card, args: { text } });
      } else if (k.name === 'backspace') input = [...input].slice(0, -1).join('');
      else if ((k.name === 'up' || k.name === 'down') && pickCycle(app.chat.state(), input, k.name === 'down' ? 1 : -1) != null) input = pickCycle(app.chat.state(), input, k.name === 'down' ? 1 : -1);   // ↑↓ 로 선택지 고르기
      else if (pickKey(app.chat.state(), input, k.text) != null) input = pickKey(app.chat.state(), input, k.text);   // 채우기만 한다. 보내는 것은 Enter.
      else if (k.text && !/^[\x00-\x1f]/.test(k.text)) input += k.text;
      return draw();
    }
    // 한글 자판으로 누른 키(ㅓ·어)는 영문 키로 돌려 하나씩 누른다. 글을 쓰는 중(답 입력·결정 판 쓰기)에는 그대로 둔다.
    const writing = app.sidebar.mode === 'input' || (app.modal.card?.cardbox && decideState(app.modal.card).editing);
    const en = writing ? null : keysOfHangul(ch);
    if (en) { for (const c of en) onKey(c); return; }
    // 카드 판(i): A·B 는 답 입력줄에 선택지를 채운다(Enter 로 보낸다). a 답 · m 머지 · o 확인 · Tab/Enter 그 카드 대화.
    const box = app.modal.card?.cardbox ? app.modal.card : null;
    if (box && app.sidebar.mode === 'list') {
      // 결정 판: 숫자 키 찍기 · 「다시」 한 줄 입력 · ✗ 가 있으면 Enter 가 q say 로 보낸다.
      const dk = decideKey(box, k);
      if (dk === 'send') { app.redo(box).then((r) => { flash = r?.ok ? '고칠 것을 보냈어요' : (r?.text ?? ''); setTimeout(() => { flash = ''; draw(); }, 2500); draw(); }); return draw(); }
      if (dk === 'skip') { app.decideSkip(); return draw(); }
      if (dk === true) return draw();
      const HAN = { 'ㅁ': 'a', 'ㅡ': 'm', 'ㅐ': 'o', 'ㅜ': 'n', 'ㅔ': 'p', 'ㄴ': 's' };
      // 첫 번째 답(1)은 그 카드의 반영(m)이나 확인(o)이다. 목록의 y/n 확인을 거친다.
      const key = dk === 'go' ? primaryOf(box).key : typeof dk === 'string' && dk.startsWith('key:') ? dk.slice(4) : HAN[k.name] ?? k.name;
      // 「정할 것」 묶음: n 다음 · p 이전 · s 나중에(맨 뒤로, 큐는 그대로).
      if (box.deck && !box.expanded) {
        if (key === 'n' || key === ']' || key === 'right') { app.decideStep(1); return draw(); }
        if (key === 'p' || key === '[' || key === 'left') { app.decideStep(-1); return draw(); }
        if (key === 's') { app.decideSkip(); return draw(); }
      }
      app.sidebar.select(box.machine, box.card);
      // 반영·확인·답은 판을 닫고 목록의 확인·입력으로 간다. 묶음이면 끝난 뒤 다음 장으로 돌아온다(decideResume).
      if (/^[A-Z]$/.test(key) && pickText(box.it, key)) {
        const text = pickText(box.it, key);
        app.decideHold(); app.modal.close();
        // 질문이 하나면 고르는 즉시 보낸다. 여럿이면 입력줄에 채워 나머지를 이어 쓴다.
        const now = sendsNow(box.it) ? app.sidebar.answerNow(text) : null;
        if (now) now.then((r) => { flash = r?.ok === false ? (r?.text ?? '') : '답을 보냈어요'; setTimeout(() => { flash = ''; draw(); }, 2500); app.decideResume(r?.ok !== false); draw(); }, draw);
        else app.sidebar.answer(text);
        return draw();
      }
      if (key === 'a') { app.decideHold(); app.modal.close(); app.sidebar.answer(''); return draw(); }
      if ((key === 'm' || key === 'o') && box.it?.state === 'inbox') {
        app.decideHold(); app.modal.close(); app.sidebar.key(key);
        if (dk === 'go') app.sidebar.confirmAs(primaryOf(box).ask);   // 판에서 물은 말 그대로 한 번 더 묻는다
        return draw();
      }
      if (key === 'tab' || key === 'enter') { app.modal.close(); app.sidebar.key('enter'); focus = 'chat'; scrollReset(); return draw(); }
    }
    // 모달이 열려 있으면 모달이 먼저 먹는다
    if (app.modal.isOpen || (k.name === 'i' || k.name === 'ㅑ')) { if (app.modalKey(k.name === 'esc' ? 'escape' : k.name === 'ㅑ' ? 'i' : k.name)) return draw(); }
    if (app.sidebar.mode === 'list') {
      if (k.name === '?') { app.modal.open(HELP); return draw(); }
      // m·Tab 말하기. 목록의 m 은 반영이 아니다(반영은 i 작업 판·d 정할 것에서 m·1).
      if (k.name === 'tab' || ((k.name === 'm' || k.name === 'ㅡ') && !app.modal.isOpen)) { talk(); return draw(); }
      if (k.name === 'q') return quit();
      if (newCode && (k.name === 'r' || k.name === 'ㄱ') && !app.modal.isOpen) return reload();
      if ((k.name === 'd' || k.name === 'ㅇ') && !app.modal.isOpen) { app.openDecide(); return draw(); }   // 어디서든 「정할 것」
    }
    const r = app.sidebar.key(k);
    if (r?.open) { focus = 'chat'; scrollReset(); }   // 카드를 열면 대화로 넘어간다
    // 「정할 것」 묶음에서 반영·확인·답을 했으면 다음 장, 취소했으면 같은 장으로 돌아온다.
    if (r && typeof r.then === 'function') r.then((x) => { app.decideResume(x?.ok !== false); draw(); }, draw);
    else app.decideResume(false);
    draw();
  }

  // 창 크기가 바뀌면 터미널이 옛 줄을 다시 접어 놓으므로 지우고 새로 그린다.
  process.stdout.on('resize', () => { process.stdout.write('\x1b[2J'); frame.rows = []; draw(); });
  process.stdout.write('\x1b[?1049h\x1b[?7l\x1b[?25l\x1b[2J\x1b[?1002h\x1b[?1006h\x1b[?2004h');
  process.on('exit', () => process.stdout.write((IMG.on ? imgClear(true) : '') + '\x1b[?2004l\x1b[?1002l\x1b[?1006l\x1b[?7h\x1b[?25h\x1b[?1049l'));
  process.on('SIGTERM', quit);
  app.start();
  // 새 코드로 다시 떴으면(1분 안에 적은 resume) 보던 대화로 연다. 아니면 맨 위 「정할 것」 줄에 선 채로 연다.
  let resume = null;
  try { resume = JSON.parse(fs.readFileSync(RESUME, 'utf8')); fs.rmSync(RESUME); } catch {}
  if (resume && Date.now() - resume.at < 60_000) {
    app.open(resume.machine ?? LOCAL, resume.card ?? '_global');
    if (resume.card === '_global') app.sidebar.select(null, '_decide');   // 카드·줄기는 app.open 이 그 줄에 세운다
    focus = resume.focus === 'chat' ? 'chat' : 'side';
  } else {
    app.open(LOCAL, '_global');
    app.sidebar.select(null, '_decide');
  }
  paint();
}
