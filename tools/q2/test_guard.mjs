// 반목표 가드 시험: 에이전트는 리포 코드를 고치거나 맡긴 일 없이 main 머지를 하지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHolds, commandOf } from './hold.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const soul = fs.readFileSync(path.join(dir, 'q2-soul.md'), 'utf8');
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'q2guard-')), 'holds.json');

const item = (o = {}) => ({ queue: 'dotagents', id: 350, state: 'inbox', pr: 'https://github.com/o/r/pull/9',
  ci: { state: 'success', head: 'aaaaaaa1', stale: false }, ...o });
function rig(items) {
  const calls = [];
  const cur = { items };
  const h = createHolds({ file: tmp(), machine: 'm1',
    read: async () => JSON.stringify(cur.items), exec: async (a) => { calls.push(a); return { code: 0, stdout: 'ok', stderr: '' }; } });
  return { h, calls, cur };
}

test('soul: 반목표 규칙이 명시돼 있다', () => {
  assert.match(soul, /리포 코드는 고치지 않는다/);
  assert.match(soul, /리포에서 edit·write, 커밋, push, 브랜치 checkout 을 하지 않는다/);
  assert.match(soul, /일꾼이 하는 중인 카드는 고치지 않는다/);
  assert.match(soul, /주인이 말하지 않은 main 머지와 `q ok`는 하지 않는다/);
  assert.match(soul, /q2 hold add/);
  assert.match(soul, /head를 다시 보고/);
  assert.match(soul, /주인이 말하지 않은 워크플로는 돌리지 않는다/);
});

test('맡긴 일이 없으면 tick 이 머지를 실행하지 않는다', async () => {
  const { h, calls } = rig([item()]);
  await h.tick(); await h.tick();
  assert.equal(calls.length, 0);
});

test('주인 말(--said) 없이는 맡긴 일이 등록되지 않는다', async () => {
  const { h, calls } = rig([item()]);
  await assert.rejects(h.add({ card: 'dotagents/350', action: 'merge' }), /said/);
  await h.tick();
  assert.equal(h.holds.length, 0);
  assert.equal(calls.length, 0);
});

test('다른 기기 카드의 맡긴 일은 거절된다', async () => {
  const { h, calls } = rig([item()]);
  await assert.rejects(h.add({ card: 'other/dotagents/350', action: 'merge', said: '머지해' }), /기기 카드/);
  assert.equal(calls.length, 0);
});

test('허락 때 head 와 다르면 머지하지 않고 멈춘다', async () => {
  const { h, calls, cur } = rig([item()]);
  await h.add({ card: 'dotagents/350', action: 'merge', said: 'CI 초록이면 머지해', head: 'aaaaaaa1' });
  cur.items = [item({ ci: { state: 'success', head: 'bbbbbbb2', stale: false } })];
  await h.tick();
  assert.equal(calls.length, 0);
  assert.equal(h.holds[0].status, 'paused');
});

test('CI 가 초록이 아니면 머지하지 않는다', async () => {
  const { h, calls } = rig([item({ ci: { state: 'pending', head: 'aaaaaaa1' } })]);
  await h.add({ card: 'dotagents/350', action: 'merge', said: '머지해', head: 'aaaaaaa1' });
  await h.tick();
  assert.equal(calls.length, 0);
  assert.equal(h.holds[0].status, 'waiting');
});

test('맡긴 일이 있고 head·CI 가 맞을 때만 q pr --run 이 나간다', async () => {
  const { h, calls } = rig([item()]);
  await h.add({ card: 'dotagents/350', action: 'merge', said: '머지해', head: 'aaaaaaa1' });
  await h.tick();
  assert.deepEqual(calls, [['pr', 'dotagents/350', '--run']]);
  assert.deepEqual(commandOf({ action: 'merge', qcard: 'x/1' }), ['pr', 'x/1', '--run']);
});

test('취소한 맡긴 일은 실행되지 않는다', async () => {
  const { h, calls } = rig([item()]);
  const x = await h.add({ card: 'dotagents/350', action: 'merge', said: '머지해', head: 'aaaaaaa1' });
  await h.cancel(x.id);
  await h.tick();
  assert.equal(calls.length, 0);
});
