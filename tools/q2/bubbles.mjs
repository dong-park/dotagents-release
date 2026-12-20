// q2 conversation: log records -> bubbles. Pure functions only (no I/O, no clock).
// Follows the shape of pharos agentReducer (state + event -> state, bubbles with kind/id,
// groupBubbles folds tool runs) but eats pi RPC events as logged by agent.mjs:
//   {seq, ts, card, src:'pi'|'q2', event}
// seq=null records are live-only (message_update, tool_execution_update) and never persisted.
//
// Bubble kinds:
//   user       {text}                       the owner's words
//   agent      {text}                       the agent's answer (left border)
//   thought    {text}                       thinking, folded by default
//   tool       {toolId, name, args, status: pending|running|completed|failed|orphaned, output}
//   ask        {askId, method, title, message, options, status: open|closed}
//   compaction {status: in_progress|done|failed|aborted, reason, summary, tokensBefore, tokensAfter}
//   context    {text}                       q2-injected [맥락] prompt, folded
//   news       {text}                       [관제 소식]
//   system     {text}                       q2 notes (agent start/exit, sidebar results)
//   error      {text}

export const GLOBAL = '_global';
export const CONTEXT_TAG = '[맥락]';
export const NEWS_TAG = '[관제 소식]';
export const MORNING_TAG = '[아침 요약]';
const DIALOGS = new Set(['select', 'confirm', 'input', 'editor']);

export function initialChat(card = GLOBAL) {
  return { card, bubbles: [], lastSeq: 0, n: 0, live: null, busy: false, queued: [] };
}

// Only records of exactly this view's card. `_global` and `_stem/<topic>` are their own
// conversations; agent.mjs already duplicates a multi-card event once per card.
export const belongs = (rec, card) => !!rec && rec.card === card;

export function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(c => c?.type === 'text').map(c => c.text).join('');
}

export function toolTitle(name, args) {
  const a = args || {};
  const main = a.command ?? a.path ?? a.file_path ?? a.pattern ?? a.query ?? a.url;
  const s = main != null ? String(main) : Object.keys(a).length ? JSON.stringify(a) : '';
  return s ? `${name} ${s.split('\n')[0]}` : String(name || 'tool');
}

function add(s, kind, fields) {
  const id = `${kind}-${s.n + 1}`;
  return { ...s, n: s.n + 1, bubbles: [...s.bubbles, { kind, id, ts: s.ts, ...fields }] };
}
function patchWhere(s, pred, fn) {
  let hit = false;
  const bubbles = s.bubbles.map(b => (pred(b) ? (hit = true, fn(b)) : b));
  return hit ? { ...s, bubbles } : s;
}
const findTool = (s, toolId) => s.bubbles.some(b => b.kind === 'tool' && b.toolId === toolId);
function closeOpen(s) {
  return patchWhere(s, b => (b.kind === 'tool' && (b.status === 'running' || b.status === 'pending'))
    || (b.kind === 'ask' && b.status === 'open') || (b.kind === 'compaction' && b.status === 'in_progress'),
  b => ({ ...b, status: b.kind === 'ask' ? 'closed' : b.kind === 'compaction' ? 'failed' : 'orphaned' }));
}

// One log record -> next state. Records at or below lastSeq are replays and are ignored,
// so a reconnect that overlaps what we already have never duplicates bubbles.
export function chatReducer(s, rec) {
  if (!rec || !rec.event) return s;
  if (rec.seq != null) {
    if (rec.seq <= s.lastSeq) return s;
    s = { ...s, lastSeq: rec.seq };
  }
  if (rec.ts) s = { ...s, ts: rec.ts };
  return rec.src === 'q2' ? reduceQ2(s, rec.event) : reducePi(s, rec.event);
}

export const replay = (records, card) =>
  records.filter(r => belongs(r, card)).reduce(chatReducer, initialChat(card));

function reduceQ2(s, ev) {
  switch (ev.type) {
    case 'q2.news': return add(s, 'news', { text: String(ev.text ?? '') });
    case 'q2.context': return add(s, 'context', { text: String(ev.text ?? '') });
    // 에이전트가 뜨고 지는 것은 대화가 아니다. 떠 있던 답만 닫는다.
    case 'q2.agent_start': return s;
    case 'q2.agent_exit': return closeOpen(s);
    case 'q2.agent_error': return add(s, 'error', { text: `에이전트 오류: ${ev.error}` });
    default: return add(s, 'system', { text: String(ev.text ?? ev.message ?? ev.type) });
  }
}

// pi 가 답하는 동안 보낸 주인 말은 followUp 줄에 선다. 맥락·소식·아침 요청은 주인 말이 아니다.
const ownerText = (t) => typeof t === 'string' && ![CONTEXT_TAG, NEWS_TAG, MORNING_TAG].some((x) => t.startsWith(x));
// q2d 가 주인 말 앞에 단 「[대화 …] 」 머리. 에이전트에게만 쓰고 대화 그림에는 뺀다.
const SCOPE = /^\[대화 [^\]\n]+\] /;
const ownerView = (t) => t.replace(SCOPE, '');
// 대기 줄은 에이전트 하나의 것이다. 대화마다 그 대화에서 보낸 말만 고른다.
// 머리 없는 말은 전체, 「[대화 <카드> · …]」는 그 카드, 「[대화 줄기 <토픽>]」은 그 줄기 대화다.
const scopeCard = (t) => {
  const m = t.match(/^\[대화 ([^\]\n]+)\] /);
  if (!m) return GLOBAL;
  const head = m[1].split(' · ')[0];
  return head.startsWith('줄기 ') ? `_stem/${head.slice(3)}` : head;
};
export const queuedFor = (card, list = []) => list.filter(ownerText).filter((t) => scopeCard(t) === card).map(ownerView);

function reducePi(s, ev) {
  switch (ev.type) {
    case 'agent_start': return { ...s, busy: true };
    case 'agent_end': return { ...s, busy: false };
    case 'queue_update':
      return { ...s, queued: queuedFor(s.card, [...(ev.steering || []), ...(ev.followUp || [])]) };
    case 'message_start':
      return ev.message?.role === 'assistant' ? { ...s, live: { text: '', thinking: '' } } : s;
    case 'message_update': {
      const a = ev.assistantMessageEvent; if (!a || !s.live) return s;
      if (a.type === 'text_delta') return { ...s, live: { ...s.live, text: s.live.text + a.delta } };
      if (a.type === 'thinking_delta') return { ...s, live: { ...s.live, thinking: s.live.thinking + a.delta } };
      return s;
    }
    case 'message_end': return messageEnd({ ...s, live: ev.message?.role === 'assistant' ? null : s.live }, ev.message || {});
    case 'tool_execution_start': {
      const f = { name: ev.toolName, args: ev.args || {}, status: 'running' };
      return findTool(s, ev.toolCallId)
        ? patchWhere(s, b => b.kind === 'tool' && b.toolId === ev.toolCallId, b => ({ ...b, ...f }))
        : add(s, 'tool', { toolId: ev.toolCallId, output: '', ...f });
    }
    case 'tool_execution_update':
      return patchWhere(s, b => b.kind === 'tool' && b.toolId === ev.toolCallId,
        b => ({ ...b, output: textOf(ev.partialResult?.content) }));
    case 'tool_execution_end': {
      const f = { status: ev.isError ? 'failed' : 'completed', output: textOf(ev.result?.content), durationMs: ev.durationMs };
      return findTool(s, ev.toolCallId)
        ? patchWhere(s, b => b.kind === 'tool' && b.toolId === ev.toolCallId, b => ({ ...b, ...f }))
        : add(s, 'tool', { toolId: ev.toolCallId, name: ev.toolName, args: {}, ...f });
    }
    case 'extension_ui_request':
      if (!DIALOGS.has(ev.method)) return s;
      return add(s, 'ask', { askId: ev.id, method: ev.method, title: ev.title || '', message: ev.message || '',
        options: ev.options || [], status: 'open' });
    case 'compaction_start': return add(s, 'compaction', { status: 'in_progress', reason: ev.reason });
    case 'compaction_end': {
      const r = ev.result;
      const f = r ? { status: 'done', summary: r.summary || '', tokensBefore: r.tokensBefore, tokensAfter: r.estimatedTokensAfter }
        : { status: ev.aborted ? 'aborted' : 'failed', error: ev.errorMessage };
      const open = b => b.kind === 'compaction' && b.status === 'in_progress';
      return s.bubbles.some(open) ? patchWhere(s, open, b => ({ ...b, ...f })) : add(s, 'compaction', { reason: ev.reason, ...f });
    }
    case 'auto_retry_end':
      return ev.success ? s : add(s, 'error', { text: `재시도 실패: ${ev.finalError || ''}` });
    case 'agent_settled': return closeOpen({ ...s, live: null, busy: false, queued: [] });
    default: return s;
  }
}

function messageEnd(s, m) {
  if (m.role === 'user') {
    let text = textOf(m.content);
    if (text.startsWith(NEWS_TAG)) return s; // q2.news already drew it
    if (text.startsWith(MORNING_TAG)) return s; // 데몬이 보낸 아침 요약 요청은 주인 말이 아니다
    if (text.startsWith(CONTEXT_TAG)) return add(s, 'context', { text });
    text = ownerView(text);
    const i = (s.queued || []).indexOf(text);
    if (i >= 0) s = { ...s, queued: s.queued.filter((_, j) => j !== i) };
    return add(s, 'user', { text });
  }
  if (m.role !== 'assistant') return s;
  for (const c of Array.isArray(m.content) ? m.content : []) {
    if (c.type === 'thinking' && c.thinking) s = add(s, 'thought', { text: c.thinking });
    else if (c.type === 'text' && c.text?.trim()) s = add(s, 'agent', { text: c.text });
    else if (c.type === 'toolCall' && !findTool(s, c.id))
      s = add(s, 'tool', { toolId: c.id, name: c.name, args: c.arguments || {}, status: 'pending', output: '' });
  }
  if (m.stopReason === 'error' || m.errorMessage) s = add(s, 'error', { text: m.errorMessage || '응답 오류' });
  return s;
}

// Consecutive non-failed tools fold into one group (pharos groupBubbles).
export function groupBubbles(bubbles) {
  const groups = []; let run = [];
  const flush = () => {
    if (run.length > 1) groups.push({ kind: 'fold', id: `fold-${run[0].id}`, tools: run,
      running: run.some(t => t.status === 'running' || t.status === 'pending') });
    else if (run.length) groups.push({ kind: 'single', bubble: run[0] });
    run = [];
  };
  for (const b of bubbles) {
    if (b.kind === 'tool' && b.status !== 'failed') { run.push(b); continue; }
    flush(); groups.push({ kind: 'single', bubble: b });
  }
  flush();
  return groups;
}

export function foldLabel(tools) {
  const by = new Map();
  for (const t of tools) by.set(t.name, (by.get(t.name) || 0) + 1);
  return `도구 ${tools.length}개: ${[...by].map(([k, v]) => (v > 1 ? `${k}×${v}` : k)).join(', ')}`;
}
