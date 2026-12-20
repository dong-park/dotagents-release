// node --test pi/test_work_hint.mjs
import assert from "node:assert/strict";
import test from "node:test";

const RUNNING = Symbol.for("pi-background.running");

// 확장을 가짜 pi 에 붙이고 session_start 까지 돌린다. 겹침 창의 옵션과 그리는 부품을 돌려준다.
async function mount(path = "./extensions/work-hint.ts") {
  const handlers = {};
  const state = { idle: true, editor: "" };
  const editor = { getText: () => state.editor, getPaddingX: () => 1, renderTopBorder: (w) => "─".repeat(w), renderBottomBorder: (w) => "─".repeat(w), borderColor: (s) => s };
  const tui = { children: [{ children: [], render: () => ["답"] }, { children: [editor], render: () => ["─", "", "─"] }], terminal: { columns: 80, rows: 24 }, requestRender() {} };
  const theme = { fg: (_c, s) => s, bold: (s) => s };
  let overlay;
  const ctx = {
    hasUI: true,
    isIdle: () => state.idle,
    ui: {
      setWorkingVisible() {},
      getEditorText: () => state.editor,
      custom: (factory, opts) => {
        overlay = { options: opts.overlayOptions, component: factory(tui, theme, null, () => {}) };
        return new Promise(() => {});
      },
    },
  };
  (await import(path)).default({ on: (name, fn) => (handlers[name] = fn) });
  await handlers.session_start({}, ctx);
  return { ...overlay, state, stop: () => handlers.session_shutdown() };
}

test("보일 글이 없으면 겹침 창을 숨긴다. pi-fold 가 겹침 창이 보이는 동안 화면의 그림을 지우기 때문이다", async () => {
  const hint = await mount();
  try {
    assert.equal(typeof hint.options.visible, "function");
    assert.equal(hint.options.visible(80, 24), false);
    assert.deepEqual(hint.component.render(80), []);
  } finally {
    hint.stop();
  }
});

test("쉬는 동안 백그라운드 작업이 돌고 입력창이 비었을 때만 겹침 창을 보인다", async () => {
  const hint = await mount();
  globalThis[RUNNING] = () => 2;
  try {
    assert.equal(hint.options.visible(80, 24), true);
    assert.deepEqual(hint.component.render(80), ["백그라운드 작업 2개 도는 중"]);
    hint.state.editor = "쓰는 중";
    assert.equal(hint.options.visible(80, 24), false);
    assert.deepEqual(hint.component.render(80), []);
    hint.state.editor = "";
    hint.state.idle = false;
    assert.equal(hint.options.visible(80, 24), false);
  } finally {
    delete globalThis[RUNNING];
    hint.stop();
  }
});
