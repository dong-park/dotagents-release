// q2 진행 모달: 카드 위에서 i → 열기, Esc → 닫기. 순수 렌더 + 키 처리.
import { renderCardBox, decideKey } from './cardbox.mjs';
import { fit, pad as tpad } from '../q/tui.mjs';
import { poText } from './sidebar.mjs';
const dur = (ms) => { const m = Math.floor(ms / 60000); return m < 1 ? '방금' : m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간 ${m % 60}분`; };
const MARK = { pass: '✓', fail: '✗', pending: '…' };
const CI = { pass: 'CI✓', fail: 'CI✗' };
const wid = (s) => [...s].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);

export function modalRows(card, now = Date.now()) {
  const r = [];
  const w = card.worker;
  r.push(['상태', w ? `진행 중 · ${dur(now - w.startedAt)}` : (card.status || '—')]);
  if (w) {
    r.push(['모델', [w.model, w.effort].filter(Boolean).join(' ') || '—']);
    r.push(['단계', w.step || '—']);
  }
  const prs = card.prs || [];
  r.push(['PR', prs.length ? prs.map(p => `${p.repo} #${p.num} → ${p.base} ${CI[p.ci] || 'CI…'}${p.files != null ? ` ${p.files}파일` : ''}`) : '아직 없음']);
  const ci = card.ci || [];
  r.push(['CI', ci.length ? ci.map(c => `${MARK[c.status] || '?'} ${c.name}`) : '없음']);
  const rv = card.review;
  r.push(['검토', rv ? `${rv.cautions ? `주의 ${rv.cautions}` : '주의 없음'}${rv.recommend ? ` · 추천 ${rv.recommend}` : ''}${rv.head ? ` · head ${rv.head}` : ''}` : '아직 없음']);
  const t = card.tasks || [];
  r.push(['맡긴 일', t.length ? t.map(x => `${x.desc} · ${x.status}`) : '없음']);
  if (card.stem) r.push(['작업 묶음', card.stem]);
  return r;
}

export function renderModal(card, { now = Date.now(), width = 52 } = {}) {
  const pad = (s) => s + ' '.repeat(Math.max(0, width - wid(s)));
  const lines = [`┌${'─'.repeat(width + 2)}┐`, `│ ${pad(`${card.id} ${card.title}`.slice(0, width - 5) + '  Esc')} │`, `├${'─'.repeat(width + 2)}┤`];
  for (const [l, v] of modalRows(card, now)) {
    const vs = Array.isArray(v) ? v : [v];
    vs.forEach((x, i) => {
      const label = i ? '' : l;
      lines.push(`│ ${pad(label + ' '.repeat(Math.max(0, 10 - wid(label))) + x)} │`);
    });
  }
  lines.push(`└${'─'.repeat(width + 2)}┘`);
  return lines.join('\n');
}

export function createModal({ onChange } = {}) {
  let card = null;
  const m = {
    get isOpen() { return card !== null; },
    open(c) { card = c; onChange?.(true); },
    close() { if (card) { card = null; onChange?.(false); } },
    // 키 처리. 소비했으면 true. 열려 있으면 모든 키를 먹고 Esc만 닫는다.
    get card() { return card; },
    handleKey(key, selected) {
      if (card?.cardbox) {
        // 결정 판: 숫자 키로 찍고, 「다시」 항목의 한 줄 입력을 받는다. Enter('send')는 앱이 보낸다.
        const dk = decideKey(card, key);
        if (dk) return dk;
        if (key === 'escape' || key === '\x1b' || key === 'i') m.close();
        else if (key === 'e' || key === 'ㄷ') { card.expanded = !card.expanded; card.scroll = 0; }
        else if (key === 'j' || key === 'down' || key === 'ㅓ') card.scroll = (card.scroll ?? 0) + 1;
        else if (key === 'k' || key === 'up' || key === 'ㅏ') card.scroll = Math.max(0, (card.scroll ?? 0) - 1);
        else if (key === 'space' || key === 'pagedown') card.scroll = (card.scroll ?? 0) + 10;
        return true;
      }
      if (card) { if (key === 'escape' || key === '\x1b') m.close(); return true; }
      if (key === 'i' && selected) { m.open(selected); return true; }
      return false;
    },
    render(opts) { return !card ? '' : card.cardbox ? renderCardBox(card, opts).join('\n') : card.board ? renderBoard(card, opts) : renderModal(card, opts); },
  };
  return m;
}

// 현황판(전체·줄기 줄에서 i). board: {title, sections:[{label, lines:[]}]}. 줄이 많으면 height 에서 자른다.
export function renderBoard(board, { width = 52, height = 0 } = {}) {
  // 색 코드가 든 줄(키 도움의 점 색)도 폭을 맞춘다.
  const pad = (s) => tpad(fit(s, width), width);
  const body = [];
  for (const sec of board.sections) {
    if (!sec.lines.length) continue;
    if (body.length) body.push('');
    body.push(`${sec.label}${sec.count != null ? ` ${sec.count}` : ''}`);
    for (const l of sec.lines) body.push(`  ${l}`);
  }
  if (!body.length) body.push('바뀐 것 없음');
  const room = height > 6 ? height - 4 : body.length;
  const shown = body.length > room ? [...body.slice(0, room - 1), `  … ${body.length - room + 1}줄 더`] : body;
  return [`┌${'─'.repeat(width + 2)}┐`, `│ ${pad(`${board.title}`.slice(0, width - 5) + '  Esc')} │`, `├${'─'.repeat(width + 2)}┤`,
    ...shown.map((l) => `│ ${pad(l)} │`), `└${'─'.repeat(width + 2)}┘`].join('\n');
}

// app.data(기기마다 snap) → 현황판. stem 이 있으면 그 줄기 카드만.
const hhmm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
export function boardOf(machines, { stem = null, now = Date.now() } = {}) {
  const sec = { me: [], work: [], ci: [], hold: [], auto: [], down: [] };
  for (const m of machines) {
    if (m.link?.state !== 'live') sec.down.push(`${m.name} · ${m.link?.state === 'sleep' ? '잠듦' : '연결 끊김'}`);
    for (const q of m.snap?.queues ?? []) for (const it of q.items ?? []) {
      if (stem && it.base !== stem && `_stem/${String(it.base ?? '').replace(/^(stem|batch)\//, '')}` !== stem) continue;
      const id = `${q.name}/${it.id}`, name = it.short || it.title || '';
      const ci = it.ci?.state === 'pending' && !it.ci.stale;
      if (it.state === 'inbox' && !ci) sec.me.push(`${id} ${name}${it.questions?.length ? ' · 물음' : it.pr ? ' · 결과 PR' : ''}`);
      else if (it.state === 'inbox' && ci) sec.ci.push(`${id} ${name}`);
      else if (it.state === 'todo' && (it.running || it.live)) sec.work.push(`${id} ${name}`);
      for (const t of it.tasks ?? []) sec.hold.push(`${id} ${t.desc} · ${t.status}`);
    }
    if (!stem) for (const a of (m.snap?.auto ?? []).slice().sort((x, y) => y.at - x.at).slice(0, 8)) {
      sec.auto.push(`${hhmm(a.at)} ${a.queue ? `${a.queue}/${a.id} ` : ''}${poText(a.did, [a.title])}`);
    }
  }
  return { board: true, title: stem ? `작업 묶음 ${stem.slice(6)} · 현황` : '현황', sections: [
    { label: '내 차례', count: sec.me.length, lines: sec.me },
    { label: '진행 중', count: sec.work.length, lines: sec.work },
    { label: 'CI 기다림', count: sec.ci.length, lines: sec.ci },
    { label: '맡긴 일', count: sec.hold.length, lines: sec.hold },
    { label: '자동으로 한 일', lines: sec.auto },
    { label: '기기', lines: sec.down },
  ] };
}
