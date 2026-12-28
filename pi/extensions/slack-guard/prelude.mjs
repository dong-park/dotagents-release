// ego-browser 스크립트 앞에 붙는다. 슬랙 화면에서 에이전트가 글을 보내는 입력(Enter, 보내기 버튼)만 막는다. 초안 쓰기와 검색은 된다.
// 차단은 에이전트가 조작하는 동안만 건다. 사용자가 직접 누르는 것은 막지 않는다.
const HOST = /^https:\/\/([\w-]+\.)*slack\.com\//;
const SEND_API = /chat\.(postMessage|scheduleMessage|postEphemeral|meMessage|shareMessage)|files\.(completeUpload|share)/;
const MSG = "슬랙 전송 차단: 글은 사용자가 직접 보낸다. 초안만 입력창에 넣거나 답에 적는다. 우회하지 않는다.";
const owner = new WeakMap(), patched = new WeakSet();
let raw;

const arm = () => {
  if (window.__agentSlackGuard) return;
  const g = (window.__agentSlackGuard = { hits: [] });
  const inSearch = (t) => !!t?.closest?.('[data-qa="focusable_search_input"],[data-qa="search_input_box"]');
  const stop = (e, what) => { e.preventDefault(); e.stopImmediatePropagation(); g.hits.push(what); };
  g.key = (e) => {
    if ((e.key === "Enter" || e.keyCode === 13) && !(e.shiftKey && !e.metaKey && !e.ctrlKey) && !inSearch(e.target)) stop(e, "Enter");
  };
  g.click = (e) => {
    const b = e.target?.closest?.('button,[role="button"],[role="menuitem"]');
    if (!b) return;
    const label = (b.getAttribute("aria-label") || b.innerText || "").trim();
    if (/^(texty_send|schedule|send_|share_message)/.test(b.dataset.qa || "") || /^(지금 보내기|보내기|전송|전달|메시지 (보내기|전송)|나중에 예약|메시지 예약|send|schedule|forward)/i.test(label)) stop(e, label || b.dataset.qa);
  };
  for (const t of ["keydown", "keypress"]) window.addEventListener(t, g.key, true);
  for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) window.addEventListener(t, g.click, true);
};
const disarm = () => {
  const g = window.__agentSlackGuard;
  if (!g) return [];
  for (const t of ["keydown", "keypress"]) window.removeEventListener(t, g.key, true);
  for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) window.removeEventListener(t, g.click, true);
  delete window.__agentSlackGuard;
  return g.hits;
};

const wrap = (proto, name, pageOf) => {
  const orig = proto[name];
  if (typeof orig !== "function") return;
  proto[name] = async function (...a) {
    const page = pageOf(this);
    if (!page) throw new Error(MSG + " (어느 탭인지 알 수 없는 입력)");
    if (!HOST.test(String(await raw.url.call(page)))) return orig.apply(this, a);
    if (["evaluate", "fetch", "cdp"].includes(name) && SEND_API.test(a.map((x) => (typeof x === "function" ? String(x) : JSON.stringify(x) ?? "")).join(" "))) throw new Error(MSG);
    await raw.evaluate.call(page, arm);
    let out, err;
    try { out = await orig.apply(this, a); } catch (e) { err = e; }
    const hits = await raw.evaluate.call(page, disarm).catch(() => []);
    if (hits.length) throw new Error(`${MSG} (막은 입력: ${[...new Set(hits)].join(", ")})`);
    if (err) throw err;
    return adopt(out);
  };
};
const patchPage = (page) => {
  owner.set(page.mouse, page); owner.set(page.keyboard, page);
  const P = Object.getPrototypeOf(page);
  if (patched.has(P)) return;
  patched.add(P);
  raw = { url: P.url, evaluate: P.evaluate };
  for (const n of ["click", "dblclick", "press", "fill", "dragAndDrop", "selectOption", "setInputFiles", "evaluate", "fetch", "cdp"]) wrap(P, n, (x) => x);
  const wait = P.waitForEvent;
  P.waitForEvent = async function (...a) { return adopt(await wait.apply(this, a)); };
  const by = (x) => owner.get(x);
  for (const n of ["down", "up", "press", "type", "paste", "insertText"]) wrap(Object.getPrototypeOf(page.keyboard), n, by);
  for (const n of ["click", "down", "up"]) wrap(Object.getPrototypeOf(page.mouse), n, by);
};
const adopt = (x) => {
  if (Array.isArray(x)) x.forEach((v) => adopt(v?.page ?? v));
  else if (x && typeof x === "object" && x.mouse && x.keyboard && typeof x.evaluate === "function") patchPage(x);
  return x;
};
const patchTask = (task) => {
  const T = task && Object.getPrototypeOf(task);
  if (!T || patched.has(T)) return task;
  patched.add(T);
  for (const n of ["page", "userPage", "newPage", "pages", "tabs"]) {
    const f = T[n];
    if (typeof f !== "function") continue;
    T[n] = function (...a) { const r = f.apply(this, a); return r?.then ? r.then(adopt) : adopt(r); };
  }
  return task;
};
for (const n of ["createTaskSpace", "useTaskSpace", "claimTaskSpace", "takeOverTaskSpace"]) {
  const f = globalThis[n];
  if (typeof f === "function") globalThis[n] = async (...a) => patchTask(await f(...a));
}
