// node --test pi/test_cc_transcript.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

// 확장과 pi-fold 가 가져오는 pi 패키지를 전역 설치본에서 찾게 한다.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      import { execSync } from "node:child_process";
      import { pathToFileURL } from "node:url";
      const parentURL = pathToFileURL(execSync("npm root -g").toString().trim() + "/@earendil-works/pi-coding-agent/dist/index.js").href;
      export async function resolve(spec, ctx, next) {
        return spec.startsWith("@earendil-works/") ? next(spec, { ...ctx, parentURL }) : next(spec, ctx);
      }`),
);
const { foldWorkHeader, hideFoldedWork } = await import("./extensions/cc-transcript.ts");

// pi-fold 의 WorkStripHeader 와 같은 모양이다. node 는 node_modules 안 .ts 를 못 읽는다.
class WorkStripHeader {
  open = true;
  manual = false;
  state = "history";
  toggle() { this.manual = true; this.open = !this.open; }
  finish(following) { if (following && !this.manual && this.state === "completed") this.open = false; }
}

test("일하는 중에도 작업 줄은 접혀 있다", () => {
  const header = new WorkStripHeader();
  header.state = "working";
  foldWorkHeader(header);
  assert.equal(header.open, false);
  header.finish(false);
  assert.equal(header.open, false);
});

test("사용자가 펼친 작업 줄은 펼친 채로 둔다", () => {
  const header = new WorkStripHeader();
  foldWorkHeader(header);
  header.toggle();
  header.finish(true);
  assert.equal(header.open, true);
});

test("작업 줄이 아닌 것은 건드리지 않는다", () => {
  const other = { open: true, manual: false };
  foldWorkHeader(other);
  assert.equal(other.open, true);
});

class WorkChild {
  constructor(content) { this.children = [{ lastMessage: { content } }]; }
}

test("접힌 채 일하는 중에는 작업 줄 한 줄만 남는다", () => {
  const header = new WorkStripHeader();
  header.state = "working";
  foldWorkHeader(header);
  const tool = new WorkChild([{ type: "toolCall" }]);
  const answer = new WorkChild([{ type: "text", text: "답" }]);
  const user = { render() {} };
  assert.deepEqual(hideFoldedWork([user, header, tool, new WorkChild([]), answer]), [user, header, answer]);
});

test("펼친 작업 줄과 끝난 작업 줄은 줄을 그대로 보인다", () => {
  const open = new WorkStripHeader();
  open.state = "working";
  open.open = false;
  open.toggle();
  const done = new WorkStripHeader();
  done.state = "completed";
  done.open = false;
  const a = new WorkChild([{ type: "toolCall" }]);
  const b = new WorkChild([{ type: "toolCall" }]);
  assert.deepEqual(hideFoldedWork([open, a, done, b]), [open, a, done, b]);
});
