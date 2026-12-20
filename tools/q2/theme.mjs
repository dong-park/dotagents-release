// 밝은 바탕 터미널에서 옅은 글자색(회색·노랑·흐림·흰색)을 짙은 24비트 색으로 바꾼다.
// 그리는 코드는 그대로 두고, 화면에 보내기 직전 줄의 SGR 만 고친다. 어두운 바탕이면 손대지 않는다.
const DARK_ON_LIGHT = {
  2: '38;2;100;100;100', 90: '38;2;100;100;100', 97: '30', 37: '30',
  31: '38;2;190;30;30', 32: '38;2;20;125;45', 33: '38;2;165;90;0', 34: '38;2;30;80;190',
  35: '38;2;150;40;150', 36: '38;2;0;120;140', 92: '38;2;20;125;45', 93: '38;2;165;90;0',
};
const LIGHT_256 = { 215: '38;2;190;90;0' };

function remap(params) {
  const ps = params === '' ? ['0'] : params.split(';'), out = [];
  for (let i = 0; i < ps.length; i++) {
    const n = Number(ps[i]);
    if ((n === 38 || n === 48) && ps[i + 1] === '5') {
      const c = Number(ps[i + 2]);
      out.push(n === 38 && LIGHT_256[c] ? LIGHT_256[c] : ps.slice(i, i + 3).join(';')); i += 2;
    } else if ((n === 38 || n === 48) && ps[i + 1] === '2') { out.push(ps.slice(i, i + 5).join(';')); i += 4; }
    else out.push(DARK_ON_LIGHT[n] ?? ps[i]);
  }
  return out.join(';');
}
export const lightRow = (s) => String(s).replace(/\x1b\[([\d;]*)m/g, (_, p) => `\x1b[${remap(p)}m`);

// OSC 11 대답(「\x1b]11;rgb:ffff/ffff/ffff\x07」)에서 바탕이 밝은지 본다. 대답이 아니면 null.
export const OSC11 = /\x1b\]11;rgba?:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)(?:\/[0-9a-f]+)?(?:\x07|\x1b\\)/i;
export function bgIsLight(reply) {
  const m = OSC11.exec(String(reply ?? ''));
  if (!m) return null;
  const [r, g, b] = m.slice(1, 4).map((h) => parseInt(h, 16) / (16 ** h.length - 1));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5;
}
