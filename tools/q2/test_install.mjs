// install.sh 시험: 데몬이 이미 돌 때 다시 깔아도 q2d 가 launchd 에 남는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));

// 진짜 launchctl 처럼 bootout 은 바로 돌아오고 데몬은 1초 뒤에 내려간다. 그 사이 bootstrap 은 5 로 실패한다.
const FAKE = `#!/bin/sh
st="$FAKE_STATE"; now=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000')
loaded() { [ -f "$st/loaded" ] || return 1; [ -f "$st/dying" ] || return 0; [ "$now" -lt "$(cat "$st/dying")" ]; }
[ -f "$st/dying" ] && ! loaded && rm -f "$st/loaded" "$st/dying"
case "$1" in
  bootout) loaded && echo $((now + 1000)) > "$st/dying"; exit 0 ;;
  bootstrap) if loaded; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi; : > "$st/loaded"; exit 0 ;;
  print) loaded && { echo "state = running"; exit 0; }; exit 113 ;;
esac
exit 0
`;

test('install.sh: 돌고 있는 q2d 를 다시 깔아도 launchd 에 남는다', { skip: process.platform !== 'darwin' && 'launchd 는 macOS 에만 있다' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'q2install-'));
  const home = path.join(tmp, 'home'), state = path.join(tmp, 'state');
  fs.mkdirSync(home); fs.mkdirSync(state);
  const fake = path.join(tmp, 'launchctl');
  fs.writeFileSync(fake, FAKE, { mode: 0o755 });
  fs.writeFileSync(path.join(state, 'loaded'), '');
  const r = spawnSync('sh', [path.join(dir, 'install.sh')], {
    encoding: 'utf8', env: { ...process.env, HOME: home, LAUNCHCTL: fake, FAKE_STATE: state },
  });
  assert.equal(r.status, 0, r.stderr);
  const p = spawnSync(fake, ['print', 'gui/0/com.dotagents.q2d'], { env: { ...process.env, FAKE_STATE: state } });
  assert.equal(p.status, 0, 'q2d 가 launchd 에 없다');
});
