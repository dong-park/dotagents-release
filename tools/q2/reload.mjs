// 코드가 바뀌면 다시 뜬다. q2d 와 q2 앱이 같이 쓴다.
// dirs 의 .mjs 파일(이름·크기·수정 시각)이 바뀌고 quietMs 동안 더 바뀌지 않으면 onChange 를 한 번 부른다.
// 저장할 때마다 뜨지 않게 마지막 바뀜 뒤 조용해질 때까지 기다린다. Q2_RELOAD=0 이면 지켜보지 않는다.
import fs from 'node:fs';
import path from 'node:path';

const sigOf = (dirs) => dirs.flatMap((d) => {
  try {
    return fs.readdirSync(d).filter((f) => f.endsWith('.mjs')).sort().map((f) => {
      const st = fs.statSync(path.join(d, f));
      return `${d}/${f}:${st.size}:${st.mtimeMs}`;
    });
  } catch { return []; }
}).join('\n');

export function watchCode({ dirs, onChange, quietMs = 2000, env = process.env } = {}) {
  if (env.Q2_RELOAD === '0') return { close() {} };
  let sig = sigOf(dirs), timer = null, fired = false;
  const check = () => {
    timer = null;
    const now = sigOf(dirs);
    if (now === sig || fired) return;
    fired = true;
    onChange();
  };
  const watchers = dirs.map((d) => {
    try {
      const w = fs.watch(d, (_, f) => {
        if (f && !String(f).endsWith('.mjs')) return;
        clearTimeout(timer); timer = setTimeout(check, quietMs); timer.unref?.();
      });
      w.unref?.();
      return w;
    } catch { return null; }
  }).filter(Boolean);
  return { close() { clearTimeout(timer); for (const w of watchers) w.close(); }, get changed() { return fired; } };
}
