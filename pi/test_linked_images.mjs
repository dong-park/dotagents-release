// node --test pi/test_linked_images.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";

// pi 밖에서는 @earendil-works/pi-tui 가 없다. 그리는 쪽은 시험하지 않으므로 빈 모듈로 바꾼다.
const stub = "data:text/javascript," + encodeURIComponent("class X {}; export const Container = X, Image = X, MouseRegion = X, Spacer = X, Text = X; export const getCapabilities = () => ({}), getCellDimensions = () => ({}), getImageDimensions = () => null;");
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, next) { return s === "@earendil-works/pi-tui" ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(s, c); }`));
const { remoteOpen, viewerArgs, superseded, imageLinks, imageUrlPath, allAppsLocal, capped } = await import("./extensions/linked-images.ts");

test("Rex 블록 안이면 rex open <경로> 로 주인 화면에 연다. REX_BIN_DIR 의 rex 를 먼저 쓴다", () => {
  assert.deepEqual(remoteOpen("/tmp/a.png", { REX_BLOCK: "block:1", REX_BIN_DIR: "/opt/rex/bin" }), { cmd: "/opt/rex/bin/rex", args: ["open", "/tmp/a.png"] });
  assert.deepEqual(remoteOpen("/tmp/a.png", { REX_BLOCK: "block:1" }), { cmd: "rex", args: ["open", "/tmp/a.png"] });
});

test("Rex 블록 밖이면 이 기기에서 연다(null)", () => {
  assert.equal(remoteOpen("/tmp/a.png", {}), null);
});

test("뷰어 인자: 시작 번호, 보일 사본들, -- 뒤에 같은 순서의 원본들", () => {
  assert.deepEqual(viewerArgs(1, ["/c/a.jpg", "/b.png"], ["/a.png", "/b.png"]), ["1", "/c/a.jpg", "/b.png", "--", "/a.png", "/b.png"]);
});

test("같은 사용자 메시지 아래에 글이 있는 답이 뒤에 또 오면 앞 이미지는 가린다", () => {
  const user = (id) => ({ type: "message", id, message: { role: "user", content: "hi" } });
  const reply = (id, content) => ({ type: "message", id, message: { role: "assistant", content } });
  const img = { type: "custom", id: "img", customType: "linked-images" };
  const note = { type: "custom_message", id: "bg", customType: "background-job" };
  const tools = reply("t", [{ type: "toolCall" }]);
  assert.equal(superseded([user("u"), reply("a", [{ type: "text", text: "끝" }]), img], "img"), false);
  assert.equal(superseded([user("u"), img, note, tools], "img"), false);
  assert.equal(superseded([user("u"), img, note, tools, reply("b", [{ type: "text", text: "다시 끝" }])], "img"), true);
  assert.equal(superseded([user("u"), img, user("u2"), reply("b", [{ type: "text", text: "새 답" }])], "img"), false);
});

test("그림 문법은 답 아래에 띄우지 않고, figures 를 켜면 뷰어 목록에 나온 순서대로 넣는다", () => {
  const text = "![격차](/tmp/a.png)\n[표](/tmp/b.jpg) 그리고 [글](/tmp/c.md)";
  assert.deepEqual(imageLinks(text, "/"), ["/tmp/b.jpg"]);
  assert.deepEqual(imageLinks(text, "/", true), ["/tmp/a.png", "/tmp/b.jpg"]);
});

test("공백이 든 경로는 <> 로 감싼 링크에서 그대로 읽는다. Rex 가 %20 을 풀지 않아서다", () => {
  const text = "[a](</tmp/rex 시험/a.png>) [b](<file:///tmp/rex 시험/b.png>) ![c](</tmp/rex 시험/c.png>)";
  assert.deepEqual(imageLinks(text, "/"), ["/tmp/rex 시험/a.png", "/tmp/rex 시험/b.png"]);
  assert.deepEqual(imageLinks(text, "/", true), ["/tmp/rex 시험/a.png", "/tmp/rex 시험/b.png", "/tmp/rex 시험/c.png"]);
});

test("file:// 이미지 주소만 경로로 바꾼다. 웹 주소와 이미지가 아닌 파일은 null", () => {
  assert.equal(imageUrlPath("file:///tmp/%EA%B2%A9%EC%B0%A8.png"), "/tmp/격차.png");
  assert.equal(imageUrlPath("file:///tmp/a.pdf"), null);
  assert.equal(imageUrlPath("https://example.com/a.png"), null);
});

test("붙은 Rex 앱이 모두 unix 소켓이면 이 기기에서 본다. 다른 기기 앱이 하나라도 있으면 아니다", () => {
  const app = (transport) => ({ info: { kind: "app" }, principal: { transport }, connection_state: "connected" });
  const cli = { principal: { transport: "unix" }, connection_state: "connected" };
  assert.equal(allAppsLocal(JSON.stringify({ clients: [app("unix"), cli] })), true);
  assert.equal(allAppsLocal(JSON.stringify({ clients: [app("unix"), app("tcp")] })), false);
  assert.equal(allAppsLocal(JSON.stringify({ clients: [cli] })), false);
  assert.equal(allAppsLocal("not json"), false);
});

test("답 아래 그림 사본은 보이는 칸(80칸×30줄, 칸 하나 16×32픽셀)에 드는 크기까지만 줄인다", async () => {
  const { longSide, INLINE_BOX } = await import("./extensions/linked-images.ts");
  assert.deepEqual(INLINE_BOX, { w: 1280, h: 960 });
  assert.equal(longSide({ w: 852, h: 3320 }, INLINE_BOX), 960, "세로로 긴 그림은 세로가 칸에 든다");
  assert.equal(longSide({ w: 3200, h: 1200 }, INLINE_BOX), 1280, "가로로 긴 그림은 가로가 칸에 든다");
  assert.equal(longSide({ w: 800, h: 600 }, INLINE_BOX), 800, "칸보다 작으면 키우지 않는다");
  assert.equal(longSide({ w: 4000, h: 3000 }, 2560), 2560, "숫자 한도는 긴 변만 본다");
  assert.equal(longSide({ w: 1000, h: 500 }, 2560), 1000);
});

test("60칸보다 좁은 화면에서는 답 아래 그림 대신 글 한 줄만 그린다", async () => {
  const { gate, NARROW_COLS } = await import("./extensions/linked-images.ts");
  assert.equal(NARROW_COLS, 60);
  let cleared = 0;
  const image = { render: () => ["그림 줄 1", "그림 줄 2"], invalidate: () => cleared++ };
  const line = { render: () => ["a.png · 크게 보기"], invalidate() {} };
  const wide = gate(image, (w) => w >= NARROW_COLS);
  const narrow = gate(line, (w) => w < NARROW_COLS);
  assert.deepEqual([wide.render(49), narrow.render(49)], [[], ["a.png · 크게 보기"]]);
  assert.deepEqual([wide.render(95), narrow.render(95)], [["그림 줄 1", "그림 줄 2"], []]);
  wide.invalidate();
  assert.equal(cleared, 1);
});

test("그림에 넘기는 폭은 상한에서 멈춘다. 넓은 창끼리 오가면 같은 폭이라 그림을 다시 보내지 않는다", () => {
  const seen = [];
  const image = capped({ render: (w) => (seen.push(w), []) }, 82);
  for (const w of [239, 117, 82, 70]) image.render(w);
  assert.deepEqual(seen, [82, 82, 82, 70]);
});

test("겹침 창이 떠 있어도 그림 줄을 통째로 지우지 않는다", async () => {
  const { keepImages } = await import("./extensions/linked-images.ts");
  const image = "\x1b_Ga=T,i=1;AAAA\x1b\\";
  class Tui {
    overlay = true;
    hasOverlay() { return this.overlay; }
    // pi-fold 의 가드처럼 겹침 창이 보이면 그림 줄을 비운다.
    compositeOverlays(lines) { return lines.map((l) => (this.hasOverlay() && l.includes("\x1b_G") ? "" : l)); }
  }
  const tui = new Tui();
  assert.deepEqual(tui.compositeOverlays([image]), [""]);
  keepImages(tui);
  keepImages(tui);
  assert.deepEqual(tui.compositeOverlays([image, "글"]), [image, "글"]);
  assert.equal(tui.hasOverlay(), true);
  assert.equal(Object.hasOwn(tui, "hasOverlay"), false);
});
