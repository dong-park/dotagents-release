// node --test pi/test_background_status.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { bgStatusSequence, rootStatusSequence, serviceStatusSequence } from "./extensions/background/status.ts";

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

test("작업이 돌면 id=bg 기록을 working 으로 보낸다", () => {
  const seq = bgStatusSequence([{ id: "bg8", command: "npm test" }]);
  assert.equal(seq, `\x1b]7501;state=working:id=bg:title=${b64("백그라운드")}:msg=${b64("bg8 · npm test")}\x1b\\`);
});

test("여러 개면 첫 작업과 남은 개수를 쓴다", () => {
  const seq = bgStatusSequence([{ id: "bg1", command: "a" }, { id: "bg2", command: "b" }, { id: "bg3", command: "c" }]);
  assert.ok(seq.includes(`msg=${b64("bg1 · a 외 2개")}`));
});

test("작업이 없으면 bg 기록을 지운다", () => {
  assert.equal(bgStatusSequence([]), "\x1b]7501;state=clear:id=bg\x1b\\");
});

test("msg 는 2048 바이트를 넘지 않는다", () => {
  const seq = bgStatusSequence([{ id: "bg1", command: "가".repeat(2000) }]);
  const msg = seq.match(/msg=([^\x1b:]+)/)[1];
  assert.ok(Buffer.from(msg, "base64").length <= 2048);
  assert.ok(msg.length <= 2732);
});

test("턴이 끝나도 작업이 돌면 루트 기록을 working 으로 둔다", () => {
  const seq = rootStatusSequence([{ id: "bg5", command: "./deploy.sh" }]);
  assert.equal(seq, `\x1b]7501;state=working:app=pi:msg=${b64("백그라운드 · bg5 · ./deploy.sh")}\x1b\\`);
});

test("작업이 다 끝나면 루트 기록을 done 으로 돌린다", () => {
  assert.equal(rootStatusSequence([]), "\x1b]7501;state=done:app=pi\x1b\\");
});

test("켜 두는 서버는 id=server 기록을 idle 로 보낸다", () => {
  const seq = serviceStatusSequence([{ id: "bg3", command: "npm run dev" }]);
  assert.equal(seq, `\x1b]7501;state=idle:id=server:title=${b64("서버")}:msg=${b64("bg3 · npm run dev")}\x1b\\`);
});

test("서버가 없으면 server 기록을 지운다", () => {
  assert.equal(serviceStatusSequence([]), "\x1b]7501;state=clear:id=server\x1b\\");
});
