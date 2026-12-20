// Card tagging for q2 events. One pi session per device; events are split per card by ID.
// Card IDs: `큐/번호` (e.g. myrepo/040), `_stem/<토픽>`, or `_global`.
//
// Precedence for a pi event:
//   1. card IDs in tool call args (tool_execution_*; remembered by toolCallId for update/end)
//   2. the cards of the prompt being answered (turn: focus at prompt time, or the cards of a [관제 소식])
//   3. current focus from the app
//   4. _global
export const GLOBAL = '_global';

// URL/path words that look like `<word>/<number>` but are not queues.
const NOT_QUEUE = new Set(['pull', 'pulls', 'issues', 'issue', 'pr', 'commit', 'commits', 'tree', 'blob',
  'runs', 'run', 'jobs', 'job', 'actions', 'checks', 'compare', 'releases', 'tag', 'tags', 'refs', 'heads', 'stem', '_stem']);
const CARD_RE = /(?<![\w.-])([A-Za-z_][\w.-]*)\/(\d{1,4})(?![\w-])/g;
const STEM_RE = /(?<![\w.-])_?stem\/([A-Za-z][\w.-]*)/g;

export function extractCards(text, { queues } = {}) {
  if (text == null) return [];
  const s = typeof text === 'string' ? text : JSON.stringify(text);
  const out = [];
  const add = (id) => { if (!out.includes(id)) out.push(id); };
  for (const m of s.matchAll(STEM_RE)) add(`_stem/${m[1]}`);
  for (const m of s.matchAll(CARD_RE)) {
    const q = m[1];
    if (NOT_QUEUE.has(q.toLowerCase())) continue;
    if (queues && !queues.has(q)) continue;
    add(`${q}/${m[2]}`);
  }
  return out;
}

export function normalizeCard(card) {
  if (!card || card === GLOBAL) return null;
  return String(card);
}

export function createTagger({ queues } = {}) {
  let focus = null;           // card ID or null
  let turn = null;            // cards of the prompt pi is answering now
  const pending = [];         // [{id, cards}] prompts sent, not yet started (FIFO)
  const toolCards = new Map(); // toolCallId -> cards

  const base = () => turn || (focus ? [focus] : [GLOBAL]);

  return {
    get focus() { return focus; },
    setFocus(card) { focus = normalizeCard(card); },
    current: base,
    extract: (x) => extractCards(x, { queues }),

    // Called when a prompt is sent to pi. Returns the cards it will be tagged with.
    promptSent(id, cards) {
      const c = cards && cards.length ? cards : base();
      pending.push({ id, cards: c });
      return c;
    },

    // Cards for a [관제 소식] text: every mentioned card, else _global.
    newsCards(text) {
      const c = extractCards(text, { queues });
      return c.length ? c : [GLOBAL];
    },

    // Tag one pi stdout event. Returns an array of card IDs (duplicated per card).
    tag(ev) {
      if (!ev || typeof ev !== 'object') return base();
      switch (ev.type) {
        case 'response':
          // prompt rejected or handled without a run: drop its pending turn
          if (ev.command === 'prompt' && (!ev.success || ev.data?.disposition === 'handled')) {
            const k = pending.findIndex(p => p.id === ev.id);
            if (k >= 0) return pending.splice(k, 1)[0].cards;
          }
          { const p = pending.find(p => p.id === ev.id); if (p) return p.cards; }
          return base();
        case 'message_start':
          if (ev.message?.role === 'user' && pending.length) turn = pending.shift().cards;
          return base();
        case 'agent_settled': {
          const c = base();
          turn = null; toolCards.clear();
          return c;
        }
        case 'tool_execution_start':
        case 'tool_execution_update':
        case 'tool_execution_end': {
          let c = toolCards.get(ev.toolCallId);
          if (!c && ev.args !== undefined) {
            const found = extractCards(ev.args, { queues });
            if (found.length) c = found;
            if (ev.toolCallId) toolCards.set(ev.toolCallId, c || base());
          }
          if (ev.type === 'tool_execution_end') toolCards.delete(ev.toolCallId);
          return c || base();
        }
        default:
          return base();
      }
    },
  };
}
