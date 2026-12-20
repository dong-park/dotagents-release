// q2d line-delimited JSON protocol. One JSON object per line.
// Client -> daemon
export const C = Object.freeze({
  ATTACH: 'attach',   // {type, client?, card?}  subscribe to the event stream
  DETACH: 'detach',   // {type}
  CMD: 'cmd',         // {type, id?, card?, cmd, args?}
  PING: 'ping',
});
// Daemon -> client
export const S = Object.freeze({
  ATTACHED: 'attached', // {type, clientId, clients}
  DETACHED: 'detached',
  EVENT: 'event',       // {type, event, ...}
  ACK: 'ack',           // {type, id}
  ERROR: 'error',       // {type, error, id?}
  PONG: 'pong',
});
export const encode = (m) => JSON.stringify(m) + '\n';
export function parseLine(line) {
  let m;
  try { m = JSON.parse(line); } catch { return { error: 'bad json' }; }
  if (!m || typeof m !== 'object' || typeof m.type !== 'string') return { error: 'missing type' };
  return { msg: m };
}
