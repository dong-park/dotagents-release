// 장면 값. q ls --json --watch 가 내는 카드 항목 꼴이다(일꾼 상태 live·exited·now·waiting_on 포함).
// 가상 시나리오다. 레시피 노트 앱(myrepo)과 이 도구(dotagents) 큐의 카드를 지었다. 실제 작업 기록이 아니다.
// 장면 1: 결과를 확인한 뒤 바뀐 카드와 마감이 임박한 일꾼 카드. 장면 2: 질문·에이전트 질문·머지할 PR·일꾼 차례. 장면 3: 일꾼이 오류로 멈추고 마감이 지났을 때.
const K = (s) => Date.parse(`${s}+09:00`);
const MAC = "someuser-workstation-01", DP = "homeserv";
const item = (o) => ({ kind: null, top: null, at: null, mtime: 0, summary: "", pr: null, repo: null, due: null, questions: [], result_hash: null, evidence: null, check: null,
  live: false, running: false, talking: false, role: null, now: null, since: null, plan: null, exited: null, waiting_on: [], file: `/x/${o.id}.md`, ...o });
const agents = (n, extra = []) => [...Array.from({ length: n }, (_, i) => ({ address: `${MAC}/t${i}`, name: `pi ${i}`, status: i < 3 ? "working" : "done" })), ...extra];
const PR = (n) => `https://github.com/example-org/recipe-note/pull/${n}`;
// 머리 줄은 판 폭(68칸)만큼만 보인다. 오른쪽 판으로 이어지는 뒤는 자른다.
const header = (hms, rest) => [[`관제판 ${hms}`, "1"], [" ", ""], ["●", "32"], [` ${MAC} 실시간 `, ""], ...rest];

export const SCENES = [
  {
    // 장면 1 · 2027-02-16 12:24:10 · 확인 뒤 바뀐 결과 카드와 일꾼 카드
    at: "2027-02-16T12:24:10+09:00", self: MAC, W: 68, H: 25, window: 163,
    header: header("12:24:10", [["●", "32"], [" homeserv 8초 전 ", ""], ["○", "31"], [" ma", ""]]),
    read: [
      { machine: MAC, snap: { cap: 3, queues: [
        { name: "dotagents", inbox: 0, items: [item({ state: "todo", id: "030", title: "도움말 창이 키 목록을 묶어 보인다", mtime: K("2027-02-16T12:15:00"), due: "2027-02-16T11:10:00.000Z",
          live: true, running: true, role: "work", since: K("2027-02-16T12:22:00"), now: { at: K("2027-02-16T12:23:40"), text: "grep -n 'KEYS' tools/q/tui.mjs | head -20; node --test --test-name-pattern=도움말 tools/q/test_q.mjs" } })] },
        { name: "myrepo", inbox: 1, items: [item({ state: "inbox", id: "470", title: "재료 줄에 계량 단위 배지가 붙는다", top: "답", at: K("2027-02-16T12:07:00"), mtime: K("2027-02-16T12:07:10"),
          summary: "그렇게 해 줘", pr: PR(61), repo: "example-org/recipe-note", due: "2027-02-16T11:10:00.000Z", result_hash: "7d3e0a91c4b25f68", evidence: "ok",
          check: { verdict: "미검증", hash: "e1b94c0d27a8f315", head: "4f1c2e9b71d06a35c8e2f4d19b07a6c3e5d28f10" },
          exited: { terminal: "t3kp", at: K("2027-02-16T12:08:20"), code: 0, signal: null, last: "로컬 DB 컨테이너가 꺼져 있어 시험 DB recipe_tmp_7a1c 는 지우지 못했다" } })] },
      ] } },
      { machine: DP, snap: { cap: 3, queues: [] } },
    ],
    heads: { [PR(61)]: "4f1c2e9b71d06a35c8e2f4d19b07a6c3e5d28f10" },
    agents: agents(10),
  },
  {
    // 장면 2 · 질문 · 에이전트 질문 · 머지할 PR · 일꾼 차례가 함께 있을 때
    at: "2027-02-16T13:40:00+09:00", self: MAC, W: 68, H: 25, window: 163,
    header: header("13:40:00", [["●", "32"], [" homeserv 12초 전", ""]]),
    read: [
      { machine: MAC, snap: { cap: 3, queues: [
        { name: "myrepo", inbox: 1, items: [item({ state: "inbox", id: "150", title: "밤 백업이 실패하면 메일로 알린다", kind: "result", top: "결과", at: K("2027-02-16T12:50:00"),
          summary: "밤 2시 백업이 실패하면 운영 메일함에 제목 「백업 실패」로 알린다", pr: PR(58), result_hash: "aa01", evidence: "ok",
          check: { verdict: "확인함", hash: "aa01", head: "b4d2c61" } })] },
      ] } },
      { machine: DP, snap: { cap: 3, queues: [
        { name: "myrepo", inbox: 2, items: [
          item({ state: "inbox", id: "160", title: "백업이 멈춘 자리에서 다시 이어 받는다", kind: "question", top: "질문", at: K("2027-02-16T11:30:00"),
            summary: "이 제안을 진행할까? 진행하면 이 파일을 스펙으로 삼아 일한다.",
            questions: [{ label: "진행", prompt: "이 제안을 진행할까? 진행하면 이 파일을 스펙으로 삼아 일한다.", options: [{ key: "A", label: "진행한다 · 할 일로 보낸다" }, { key: "B", label: "하지 않는다 · 끝으로 보낸다", end: true }] }] }),
          item({ state: "inbox", id: "180", title: "시험 서버에서 장보기 메모가 저장된다", top: "답", at: K("2027-02-16T13:32:00"), summary: "B로 하자", result_hash: "bb02", evidence: "ok",
            live: true, talking: true, role: "talk", since: K("2027-02-16T13:34:00"), now: { at: K("2027-02-16T13:39:00"), text: "gh run view 7310982 --log-failed" } }),
        ] },
      ] } },
    ],
    heads: { [PR(58)]: "b4d2c61" },
    agents: agents(6, [{ address: `${MAC}/t1z3`, name: "pi · recipe-note-web", status: "blocked", cwd: "/Users/someuser/recipe-note-web" }]),
  },
  {
    // 장면 3 · 일꾼이 오류로 멈추고 마감이 지났을 때
    at: "2027-02-17T21:20:00+09:00", self: MAC, W: 68, H: 25, window: 163,
    header: header("21:20:00", [["●", "32"], [" homeserv 5초 전", ""]]),
    read: [
      { machine: MAC, snap: { cap: 3, queues: [
        { name: "dotagents", inbox: 0, items: [
          item({ state: "todo", id: "030", title: "도움말 창이 키 목록을 묶어 보인다", mtime: K("2027-02-17T20:30:00"), due: "2027-02-17T11:10:00.000Z",
            live: true, running: true, role: "work", since: K("2027-02-17T20:40:00"), now: { at: K("2027-02-17T21:19:00"), text: "node --test tools/q/test_q.mjs" } }),
          item({ state: "todo", id: "060", title: "꺼진 일꾼의 마지막 화면 줄을 남긴다", mtime: K("2027-02-17T20:50:00"),
            exited: { terminal: "t4ab", at: K("2027-02-17T21:12:00"), code: 1, signal: null, last: "Error: ENOENT: no such file or directory, open 'tools/q/x.mjs'" } }),
        ] },
        { name: "myrepo", inbox: 1, items: [item({ state: "inbox", id: "490", title: "레시피 목록에서 태그 칩을 누르면 거른다", top: "답", at: K("2027-02-17T21:00:00"),
          summary: "좁은 화면 캡처도 다시 찍어 줘", pr: PR(64), result_hash: "cc03", evidence: "ok",
          exited: { terminal: "t4cd", at: K("2027-02-17T21:05:00"), code: 1, signal: null, last: "pi: 529 overloaded_error · 다시 시도하세요" } })] },
      ] } },
      { machine: DP, snap: { cap: 3, queues: [] } },
    ],
    heads: {},
    agents: agents(5),
  },
];
