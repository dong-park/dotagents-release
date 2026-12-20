// 그림: 대화 글 속 그림 파일 경로를 찾아 에이전트에게 보내고(pi images), 대화칸에 kitty 그래픽으로 그린다.
// Rex·kitty·ghostty·wezterm 은 kitty 그래픽을 그린다. 못 그리는 터미널(Q2_IMAGES=0 포함)이면 경로 글만 남는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
// 글 속 절대 경로(공백 없는)로 끝이 그림 확장자인 것. Rex 는 붙여 넣은 그림을 /var/folders/…/rex-clipboard-….png 로 준다.
const PATH_RE = /(?:^|[\s(「"'])(\/[^\s"'」)]+\.(?:png|jpe?g|gif|webp))(?=$|[\s)」"',.])/gi;

// 글에서 지금 이 기기에 있는 그림 파일 경로를 순서대로(겹침 없이) 찾는다.
export function imagePaths(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(PATH_RE)) {
    const p = m[1];
    if (!out.includes(p) && isFile(p)) out.push(p);
  }
  return out;
}
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

// pi prompt 의 images 한 칸: {type:'image', data(base64), mimeType}.
export function imageContent(p) {
  const mimeType = MIME[path.extname(p).toLowerCase()];
  if (!mimeType) return null;
  return { type: 'image', data: fs.readFileSync(p).toString('base64'), mimeType };
}

// kitty 는 PNG(f=100)만 그대로 받는다. 다른 꼴은 맥 sips 로 PNG 로 바꿔 캐시에 둔다. 못 바꾸면 null.
const CACHE = path.join(os.tmpdir(), 'q2-img');
const pngCache = new Map();
export function pngOf(p) {
  if (pngCache.has(p)) return pngCache.get(p);
  let file = p, out = null;
  try {
    if (path.extname(p).toLowerCase() !== '.png') {
      fs.mkdirSync(CACHE, { recursive: true });
      file = path.join(CACHE, `${crypto.createHash('sha1').update(p).digest('hex').slice(0, 16)}.png`);
      if (!isFile(file)) execFileSync('sips', ['-s', 'format', 'png', p, '--out', file], { stdio: 'ignore' });
    }
    const buf = fs.readFileSync(file);
    // PNG IHDR: 너비·높이는 16·20번째 바이트의 4바이트 수다.
    if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') out = { file, buf, w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  } catch { out = null; }
  pngCache.set(p, out);
  return out;
}

// 대화칸에 차지할 칸 수. 칸 하나는 대개 세로가 가로의 두 배다. 폭은 maxCols, 높이는 maxRows 를 넘지 않는다.
export function cellsOf({ w, h }, { maxCols = 60, maxRows = 16 } = {}) {
  let cols = Math.max(4, Math.min(maxCols, Math.round(w / 10)));
  let rows = Math.max(2, Math.round((cols * h) / w / 2));
  if (rows > maxRows) { rows = maxRows; cols = Math.max(4, Math.round((rows * 2 * w) / h)); }
  return { cols, rows };
}

// ---------- kitty 그래픽 ----------
export const canDraw = (env = process.env) => env.Q2_IMAGES !== '0'
  && (/^(rex|ghostty|wezterm|kitty)$/i.test(env.TERM_PROGRAM ?? '') || Boolean(env.KITTY_WINDOW_ID) || env.Q2_IMAGES === '1');
const G = (ctl, payload = '') => `\x1b_G${ctl}${payload ? `;${payload}` : ''}\x1b\\`;
// 그림을 한 번 보내 둔다(i=id). 4096 글자씩 나눠 보낸다.
export function transmit(id, buf) {
  const b64 = buf.toString('base64'), parts = [];
  for (let i = 0; i < b64.length; i += 4096) parts.push(b64.slice(i, i + 4096));
  return parts.map((c, i) => G(i === 0 ? `a=t,f=100,i=${id},q=2,m=${i < parts.length - 1 ? 1 : 0}` : `m=${i < parts.length - 1 ? 1 : 0}`, c)).join('');
}
// 커서 자리에 보내 둔 그림을 cols×rows 칸으로 놓는다. 커서는 움직이지 않는다(C=1).
export const place = (id, cols, rows) => G(`a=p,i=${id},c=${cols},r=${rows},C=1,q=2`);
// 놓은 그림을 모두 걷는다(보낸 그림 데이터는 남긴다). 끝낼 때는 all=true 로 데이터까지 지운다.
export const clearAll = (all = false) => G(`a=d,d=${all ? 'A' : 'a'},q=2`);
