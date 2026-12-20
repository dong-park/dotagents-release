// q2 must never write the queue files (~/.queue/) itself; it only shells out to `q`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const sources = fs.readdirSync(dir).filter(f => f.endsWith('.mjs') && !/^test/.test(f));
const WRITE = /\b(writeFileSync|writeFile|appendFileSync|appendFile|renameSync|rename|mkdirSync|mkdir|copyFileSync|copyFile|rmSync|unlinkSync|createWriteStream)\s*\(([^;\n]*)/g;
const QUEUE_REF = /\.queue\b|QUEUE_DIR|queueDir|queueRoot|['"`/]queue['"`/]/i;

const read = f => fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\s*\/\/.*$/gm, '');

test('sources discovered', () => assert.ok(sources.length >= 8, sources.join()));

test('no source references ~/.queue as a path', () => {
  for (const f of sources) {
    assert.doesNotMatch(read(f), /~\/\.queue|['"`]\.queue['"`]|\/\.queue\//, `${f} mentions ~/.queue`);
  }
});

test('no write/rename/mkdir call targets the queue directory', () => {
  let calls = 0;
  for (const f of sources) {
    for (const m of read(f).matchAll(WRITE)) {
      calls++;
      assert.doesNotMatch(m[2], QUEUE_REF, `${f}: ${m[1]}(${m[2]}) targets queue`);
    }
  }
  assert.ok(calls > 0, 'expected to find some write calls (q2 own state)');
});

test('write targets are limited to q2 own state (events, session, holds, socket, ui)', () => {
  const allowed = { 'agent.mjs': ['eventsPath', 'sessionDir'], 'hold.mjs': ['file', 'tmp'], 'q2d.mjs': ['sock'], 'feed.mjs': ['statePath', 'tmp'], 'q2.mjs': ['UI_FILE', 'Q2_CLIP_FILE', 'Q2_PROF'] };
  for (const f of sources) {
    for (const m of read(f).matchAll(WRITE)) {
      assert.ok((allowed[f] || []).some(a => m[2].includes(a)), `${f}: unexpected write ${m[1]}(${m[2]})`);
    }
  }
});

test('queue mutations go through the q CLI, not fs', () => {
  assert.match(read('sidebar.mjs'), /args:\s*\['add'/);
});
