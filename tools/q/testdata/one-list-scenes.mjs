// 관제판 한 목록 장면 값. q ls --json --watch 의 카드 항목 꼴이다.
// 가상 시나리오다. 식물 물주기 기록 앱(garden-log)과 이 도구(dotagents) 큐의 카드를 지었다. 실제 작업 기록이 아니다.
// 장면 1(09:20:30): 일꾼 셋이 돈다. 고른 카드 210 은 아직 대화가 없어 스펙 「목적」이 첫 「나」 말이다. 230 은 선행 210 을 기다린다. 큐 밖 에이전트 하나가 오류다.
// 장면 2(09:27:10): 210 결과가 왔고 판정이 끝났다. 제안 질문 240 이 왔다. 고른 카드는 240 이다.
// 창은 120칸 × 40줄이다. 기대 값은 one-list-expect.json 에 손으로 적었다.
const K = (s) => Date.parse(`2027-03-10T${s}+09:00`);
const ME = "studio-laptop";
const item = (o) => ({ kind: null, top: null, at: null, mtime: 0, summary: "", pr: null, repo: null, due: null, questions: [], result_hash: null, evidence: null, check: null,
  live: false, running: false, talking: false, role: null, now: null, since: null, plan: null, exited: null, waiting_on: [], file: `/x/${o.id}.md`, ...o });
const plan = (title, sts) => ({ v: 1, title, nodes: sts.map(([id, st]) => ({ id, st, name: id })) });
const PR = (n) => `https://github.com/example-org/garden-log/pull/${n}`;
const HEAD210 = "a41c07e9d25b3f86c0e1d74b92a5f3c08e6d1b27";

export const SHORT = {
  "garden-log/210": "물 준 날 달력", "garden-log/220": "화분 사진 붙이기", "garden-log/230": "달력 색 범례",
  "garden-log/240": "비 오는 날 알림 끄기", "garden-log/200": "화분 이름 바꾸기",
  "dotagents/080": "로그 파일 돌려 쓰기", "dotagents/070": "도움말 오타",
};
// 할 일 카드에 아직 대화가 없을 때 첫 「나」 말로 보일 스펙 「## 목적」 첫 문장.
export const SPEC = { "garden-log/210": "물을 언제 줬는지 기억나지 않아 같은 화분에 이틀 연속 물을 준다. 달력에 물 준 날이 보이면 겹치지 않는다." };

const done = [
  item({ state: "done", id: "200", title: "화분 이름을 목록에서 바로 바꾼다", mtime: K("09:05:00") }),
];
const dots = [
  item({ state: "todo", id: "080", title: "로그 파일이 10MB 를 넘으면 새 파일로 돌려 쓴다", live: true, running: true, role: "work", since: K("08:50:30"),
    now: { at: K("09:19:50"), text: "node --test tools/q/test_q.mjs --test-name-pattern=로그" } }),
  item({ state: "done", id: "070", title: "도움말 오타를 고친다", mtime: K("08:40:00") }),
];
const c220 = item({ state: "todo", id: "220", title: "물 준 기록에 화분 사진을 붙인다", live: true, running: true, role: "work", since: K("09:15:00"),
  now: { at: K("09:20:00"), text: "npm run test -- photo" } });
const c230 = item({ state: "todo", id: "230", title: "달력 칸 색이 무엇인지 범례로 보인다", waiting_on: ["210"] });

export const SCENES = [
  {
    at: "2027-03-10T09:20:30+09:00", self: ME, W: 120, H: 40, chat: ["garden-log|210", "210@1"], remoteAgo: 4000,
    read: [{ machine: ME, snap: { cap: 3, queues: [
      { name: "garden-log", inbox: 0, items: [
        item({ state: "todo", id: "210", title: "달력에 물 준 날이 점으로 보인다", due: "2027-03-10T03:00:00.000Z", live: true, running: true, role: "work", since: K("09:02:30"),
          now: { at: K("09:19:40"), text: "npx vitest run calendar --reporter=dot" },
          plan: plan("물 준 날 달력", [["N1", "PASS"], ["N2", "PASS"], ["N3", "PASS"], ["N4", "PASS"], ["N5", "PASS"], ["N6", "WORKING"], ["N7", "TODO"]]) }),
        c220, c230, ...done,
      ] },
      { name: "dotagents", inbox: 0, items: dots },
    ] } }, { machine: "nas-box", snap: { cap: 3, queues: [] } }],
    heads: {},
    agents: [{ address: "t7a1", name: "pi · 사진 줄이기", status: "working", cwd: "/w/photos" }, { address: "t7e2", name: "sync-job-3", status: "error", cwd: "/w/sync" }],
  },
  {
    at: "2027-03-10T09:27:10+09:00", self: ME, W: 120, H: 40, chat: ["garden-log|240", "240@2"], remoteAgo: 11000,
    read: [{ machine: ME, snap: { cap: 3, queues: [
      { name: "garden-log", inbox: 2, items: [
        item({ state: "inbox", id: "210", title: "달력에 물 준 날이 점으로 보인다", kind: "result", top: "결과", at: K("09:24:00"), due: "2027-03-10T03:00:00.000Z", pr: PR(17),
          summary: "달력 칸마다 물 준 날에 파란 점을 찍는다. 같은 날 두 번이면 점이 두 개다", result_hash: "5e0d2b7c", evidence: "ok",
          check: { verdict: "확인함", hash: "5e0d2b7c", head: HEAD210 } }),
        c220, c230,
        item({ state: "inbox", id: "240", title: "비가 오는 날에는 물 주기 알림을 건너뛴다", kind: "question", top: "질문", at: K("09:25:00"),
          summary: "### 진행 이 제안을 진행할까? 진행하면 이 파일을 스펙으로 삼아 일한다. - A: 진행한다 · 할 일로 보낸다",
          questions: [{ label: "진행", prompt: "이 제안을 진행할까? 진행하면 이 파일을 스펙으로 삼아 일한다.",
            options: [{ key: "A", label: "진행한다", desc: "할 일로 보낸다", end: false }, { key: "B", label: "하지 않는다", desc: "끝으로 보낸다", end: true }] }] }),
        ...done,
      ] },
      { name: "dotagents", inbox: 0, items: dots },
    ] } }, { machine: "nas-box", snap: { cap: 3, queues: [] } }],
    heads: { [PR(17)]: HEAD210 },
    agents: [{ address: "t7a1", name: "pi · 사진 줄이기", status: "working", cwd: "/w/photos" }],
  },
];

for (const sc of SCENES) for (const r of sc.read) for (const q of r.snap.queues) for (const it of q.items) {
  const short = SHORT[`${q.name}/${it.id}`];
  if (short) it.short = short;
}
