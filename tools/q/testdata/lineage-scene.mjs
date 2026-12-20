// 관제판 줄기 묶음 장면. 2026-12-02 16:02:49 KST, 창 127칸 × 64줄이다. q ls --json --watch 의 카드 항목 꼴이다.
// 가상 시나리오다. 이 도구(dotagents) 큐의 「휴지통」 일과 레시피 노트 앱(myrepo) 큐 카드를 지었다. 실제 작업 기록이 아니다.
// 줄기: prereq(선행 번호)·from(같은 큐 찾은 곳 번호)으로 잇는다.
//   220 ← 200(찾은 곳), 250 ← 220(선행·찾은 곳), 260 ← 240(선행·찾은 곳), 270 ← 260(찾은 곳), 280 ← 250·260(찾은 곳), 640 ← myrepo/610(찾은 곳).
//   250 은 답을 받고 선행 220 을 할 일에서 기다린다(회색 기다림).
// 대화는 lineage-chats.json(카드 6장의 q chat --json 을 16:02:49 까지 자른 꼴)이다.
const K = (s) => Date.parse(`2026-12-02T${s}+09:00`);
export const MAC = "someuser-workstation-01";
const item = (o) => ({ kind: null, top: null, at: null, mtime: 0, summary: "", pr: null, repo: null, due: null, questions: [], result_hash: null, evidence: null, check: null,
  live: false, running: false, talking: false, role: null, now: null, since: null, plan: null, exited: null, waiting_on: [], queued: 0, file: `/x/${o.id}.md`,
  prereq: [], from: [], ...o });
const AE = (n) => `https://github.com/example-org/samples/pull/${n}`, RN = (n) => `https://github.com/example-org/recipe-note/pull/${n}`;
const T220 = "지운 카드의 첨부 파일이 휴지통에 하루 남았다가 사라진다";
export const LINEAGE_SCENE = {
  at: new Date(K("16:02:49")).toISOString(), self: MAC, window: 127, H: 64, ago: 3000,
  read: [
    { machine: MAC, snap: { cap: 10, queues: [
      { name: "dotagents", inbox: 4, items: [
        item({ state: "inbox", id: "220", title: T220, kind: "result", top: "결과", at: K("16:00:00"), pr: AE(31), repo: "example-org/samples",
          summary: "#33 을 합쳐 충돌 두 곳을 풀었고, 목록을 접어도 휴지통 줄이 맨 아래에 남는다. PR 은 MERGEABLE·CLEAN 이다", result_hash: "r220", evidence: "ok", from: ["200"] }),
        item({ state: "todo", id: "250", title: "휴지통 목록이 지운 시각 순서로 보인다", repo: "example-org/notes", waiting_on: ["220"], prereq: ["220"], from: ["220"] }),
        item({ state: "inbox", id: "260", title: "휴지통 비우기도 확인 창을 거친다", top: "답", at: K("15:55:00"), repo: "example-org/samples",
          summary: "선행 240(PR #32)이 아직 머지되지 않았습니다.", prereq: ["240"], from: ["240"],
          exited: { terminal: "t21q", at: K("15:55:40"), code: 0, signal: null, last: "#32가 머지되어 「시작」이라고 말씀하시면, 그때 최신 main에서 확인 창 문구와 완료 조건 ①②로 바로 시작하겠습니다." } }),
        item({ state: "inbox", id: "270", title: "휴지통에서 되살린 카드가 원래 큐 자리로 돌아간다", kind: "result", top: "결과", at: K("16:01:00"),
          repo: "example-org/samples", summary: "280 이 같은 일을 맡아 이 카드는 닫는다. 브랜치·PR 은 만들지 않았다", result_hash: "r270", evidence: "ok", from: ["260"] }),
        item({ state: "inbox", id: "280", title: "되살린 카드의 대화 기록도 함께 돌아온다", top: "답", at: K("16:01:00"), repo: "example-org/samples",
          summary: "완료 조건: A, 기록 범위: B", short: "되살린 카드 대화도 복구", live: true, talking: true, role: "talk", since: K("16:01:20"),
          now: { at: K("16:02:30"), text: "grep -n 'restore' tools/q/q.mjs" }, from: ["250", "260"] }),
        item({ state: "done", id: "240", title: "카드를 지우면 휴지통으로 옮긴다", pr: AE(32), mtime: K("16:00:30") }),
        item({ state: "done", id: "230", title: "관제판 목록이 큐마다 접힌다", pr: AE(33), mtime: K("15:50:10") }),
      ] },
      { name: "myrepo", inbox: 2, items: [
        item({ state: "inbox", id: "630", title: "레시피 상세에 조리 시간 막대가 보인다", top: "답", at: K("15:56:00"), pr: RN(70), summary: "다 된 거야?", result_hash: "5be20c7f19d43a86", evidence: "ok",
          check: { verdict: "확인함", hash: "5be20c7f19d43a86", head: "c7a90e3f52b1d84e6a0f39c2d71b5e8a04f6c13d" } }),
        item({ state: "inbox", id: "640", title: "재료 대체 표가 영어 이름도 받는다", kind: "result", top: "결과", at: K("15:52:00"), pr: RN(68),
          summary: "영어 이름 38개를 대체 표에 더했다. head 2c9e4f1 에서 unit 812/812 통과", result_hash: "0d8f3b6a2e71c945", evidence: "ok", from: ["610"] }),
      ] },
    ] } },
    { machine: "homeserv", snap: { cap: 10, queues: [] } },
  ],
  agents: [{ address: "t21n", name: "backup-job-064", status: "error", cwd: "/w/photo-backup" }, { address: "t21w", name: "backup-job-066", status: "error", cwd: "/w/photo-backup" }],
  heads: { [RN(70)]: "0000000000000000000000000000000000000000", [RN(68)]: "2c9e4f1a6b30d7e85c14f92a0e6d3b7c18a5f240", [AE(31)]: "8e14c0b7a29f53d61e0c4b8a7f3d92e5c06b1a47" },
};
