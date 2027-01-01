# dotagents

내 에이전트 환경 전체다. 스킬, 지침, pi 확장, 터미널 도구, 설치 스크립트를 한 저장소에 둔다.
Claude Code, Codex, pi, Cursor, Grok, Gemini CLI, Capy가 같은 스킬과 지침을 읽는다.

## 설치

```sh
npx @dongpark/dotagents
```

저장소를 `~/dotagents`에 받아 **패키지가 검증한 커밋**으로 맞춘다. 받은 파일의 트리 해시가 그 커밋과 같을 때만 고르는 화면을 띄운다.
npm 없이 하려면 `curl -fsSL https://raw.githubusercontent.com/dong-park/dotagents-release/main/bootstrap.sh | sh`를 쓴다. 이때는 가장 새 태그를 받고, 커밋 검증은 하지 않는다.

```
  ╭──────────────────────────────────────────────────╮
  │ 설치할 것을 고른다                               │
  │ 에이전트                                         │
  │  ◉ Claude Code                                   │
  │  ◉ pi                                            │
  │ 구성 요소                                        │
  │  ◉ 스킬                                          │
  │  ○ q2d 데몬 (상주 서비스 등록)                   │
  ╰──────────────────────────────────────────────────╯
  ↑↓ 이동 · Space 선택 · a 전부 · Enter 설치 · q 그만
```

### 기기에 있던 것은 건드리지 않는다

- 같은 자리에 파일·폴더·다른 링크가 있으면 **남기고 건너뛴다.** 끝에 건너뛴 수를 알린다
- Claude 스킬 폴더(`~/.claude/skills`)는 통째로 바꾸지 않는다. 스킬마다 링크를 건다
- 바꾸고 싶으면 `--force`를 준다. 그때도 지우지 않고 `<이름>.pre-agent-skills-<시각>`으로 옮겨 둔다. `skills/`와 `extensions/` 안의 것은 에이전트가 백업까지 읽지 않게 `skills-backup/`, `extensions-backup/`으로 뺀다
- 미리 보기: `dotagents install --dry-run`. 홈에 아무것도 쓰지 않는다
- `~/.pi/agent/settings.json`은 공통값을 합친다. 합치기 전 사본을 `settings.json.pre-dotagents`로 남긴다
- `~/.claude/CLAUDE.md`에는 `@dotagents-global.md` 한 줄만 더한다

### 되돌리기

```sh
~/dotagents/uninstall.sh --restore
```

이 저장소를 가리키는 링크만 지운다. `--force`로 옮겨 둔 것과 `settings.json` 사본을 되돌리고, 설치가 만든 빈 폴더와 기록 파일, 셸 알림 줄을 지운다.
설치 때 `--agents`·`--components`를 골랐으면 같은 값을 준다.

### 업데이트

| 명령 | 하는 일 |
|---|---|
| `dotagents update` | 더 새 버전 태그가 있으면 바뀐 커밋을 보여 주고 올린다. 그다음 다시 동기화한다 |
| `dotagents check` | 새 버전이 있으면 한 줄 알린다. 셸을 열 때 하루 한 번 뒤에서 확인한다 |
| `dotagents install` | 고르는 화면을 다시 띄운다. `--yes`면 지난번 고른 대로 바로 깐다 |
| `dotagents doctor` | 고른 것만 점검한다 |

자리는 `DOTAGENTS_DIR`로 바꾼다. `DOTAGENTS_REF`(태그·브랜치)는 `bootstrap.sh`에만 쓴다. npx 런처는 받지 않는다.
런처는 손댄 저장소나 origin 이 다른 저장소는 건드리지 않고 멈춘다.

스킬만 받으려면 이 명령 하나면 된다.

```sh
npx skills add dong-park/dotagents-release -g
```

## Capy

Capy는 개인 드라이브(`~/.capy/drive/user-*`)의 `AGENTS.md`와 `skills/`를 읽는다. 드라이브는 Capy 스레드가 도는 동안 동기화하므로 **Capy 스레드에서** 돌린다.

```sh
~/dotagents/install.sh --agents capy --components skills,instructions
```

링크가 아니라 사본이라 원본을 고치면 다시 돌린다. 직접 만들거나 드라이브에서 고친 파일은 남긴다. 드라이브가 여러 개면 `CAPY_DRIVE`로 고른다.

## 개인 설정

저장소에는 기기 이름이나 계정을 넣지 않는다. 필요하면 아래 자리에 둔다.

| 무엇 | 자리 | 없으면 |
|---|---|---|
| `term`이 보는 기기 목록 | `~/.config/dotagents/machines.txt` | 이 기기만 본다. 견본은 `tools/term/machines.example.txt` |
| 큐 주인 이름 | `Q_OWNER` | `git config user.name` |
| `bot` 보드 | `BOT_BOARD=<owner>/<번호>` | 보드 명령이 멈추고 알린다 |
| `bot` 일꾼이 후속 그림을 올릴 저장소 | `BOT_ASSETS_REPO=<owner>/<repo>` (비공개 권장) | 그림을 올리지 않고 카드 노트 경로만 적는다 |
| 모델 역할 | `~/.pi/agent/model-roles.json` | `pi/model-roles.json` |

## 구성

| 폴더 | 내용 |
|---|---|
| `skills/` | 스킬 14개. `npx skills add`도 이 폴더를 읽는다 |
| `global/AGENTS.md`, `rules/`, `output-styles/` | 전역 작업 원칙, 계획·검증 규칙, 문장 규칙 |
| `pi/` | pi 확장 21개, 테마, 설정 공통값, `pi-role` |
| `tools/` | `q`, `q2`, `term`, `bot` 같은 명령과 선택 도구 |
| `hooks/` | Claude Code 상태 줄, 서브에이전트 화법 |
| `scripts/` | 설치가 부르는 동기화 스크립트와 시험 |

### 스킬

| 이름 | 하는 일 |
|---|---|
| `android-login` | Android 에뮬레이터에 1Password 항목으로 로그인한다 |
| `asis-tobe` | 바뀐 화면을 전후 그림으로 비교해 보여준다 |
| `delegate` | 터미널 블록에 하위 에이전트를 띄워 일을 맡긴다 |
| `desk` | 데스크에 작업을 맡기고, 돌아온 결과를 확인해 보고한다 |
| `ios-sim` | iOS 시뮬레이터를 AXe로 조작하고 화면을 찍는다 |
| `queue` | 리포마다 스펙 큐에 일을 넣고 결과를 확인한다 |
| `remote-view` | 로컬 결과 파일을 Tailscale 기기에서 열 주소로 내준다 |
| `shorts` | 내용을 1~2분 세로 영상으로 만든다 |
| `skill-authoring` | 스킬을 만들고 고치는 기준이다 |
| `slack-post` | 이슈 폴더마다 글과 이미지를 슬랙 입력창에 초안으로 넣는다 |
| `take` | `/skill:take 할 일`로 부르면 그 일을 바로 데스크에 맡긴다 |
| `ticktick` | 틱틱 할 일을 브라우저로 읽고 고친다 |
| `voice` | 정해진 인격과 문장 규칙으로 글을 쓴다 |
| `work-board` | GitHub 보드에 주간 계획과 문서 항목을 쓴다 |
| `worktree` | `~/worktrees/` 아래에 git 워크트리를 만든다 |

### 명령

| 명령 | 하는 일 |
|---|---|
| `q` | 리포마다 스펙 큐를 두고 일꾼을 띄운다. `tools/q/install.sh`가 1분 타이머와 함께 건다 |
| `q2`, `q2d` | 여러 기기의 큐를 한 화면에서 본다. `q2d`는 상주 데몬이다 |
| `term` | 터미널 블록을 열고 읽는다. 뒤는 Rex다 |
| `bot` | 봇 폴더를 만들고 고친다. 기본 자리는 `~/agents/<id>`다 |
| `dotagents` | 설치·업데이트·새 버전 확인 |

선택 설치: `--components lazygit`, `--components rex`, `--components shell`.

`shell`은 `~/.zshrc` 첫 줄에 `tools/shell/zshrc`를 불러오는 줄을 넣고, `~/.config/starship.toml`을 링크한다.
개인용 alias와 키는 `~/.zshrc`의 그 줄 아래에 둔다. 저장소에는 넣지 않는다.

### pi 확장

| 확장 | 하는 일 |
|---|---|
| `agent-status` | Rex 블록 안의 pi 상태를 파일에 남긴다. 큐 관제판과 `delegate`가 읽는다 |
| `auto-compact` | 컨텍스트가 기준을 넘으면 압축하고 하던 일을 이어서 한다 |
| `background` | 긴 명령을 뒤에서 돌리고 끝나면 알린다. 켜 두는 서버는 일하는 중으로 세지 않는다. pi-background 0.4.11 사본이다 (MIT) |
| `cc-transcript` | pi 대화 화면을 Claude Code처럼 블록 사이 한 줄로 보여 준다 |
| `compact-paste` | 붙인 이미지 경로와 긴 글을 짧게 보여 준다 |
| `doze` | 2시간 쉰 메인 대화의 pi를 끄고 그 칸에 안내 두 줄만 남긴다. Enter를 누르면 같은 대화가 그 자리에서 이어진다. 사람이 Rex 칸에서 연 대화만 재운다. 답이나 오류를 아직 읽지 않은 칸은 재우지 않는다. rexboard에서 그 칸으로 가거나 `m`을 누르면 읽음이 되고, 그때부터 2시간을 센다. 시간은 `~/.pi/agent/settings.json`의 `"doze": { "minutes": 120 }`으로 바꾼다. 0이면 재우지 않는다. 이미 켠 pi는 `/reload` 뒤에 새 값을 쓴다 |
| `heavy-slot` | 시험, 타입 검사, 번들, 빌드를 맥 전체에서 동시에 2개까지만 돌리고 나머지는 차례를 기다리게 한다. `HEAVY_SLOTS`로 개수를 바꾼다 |
| `lean-start` | 가끔 쓰는 것을 새 대화의 첫 요청에서 뺀다. 화면 조작 도구(`@nredd/pi-computer-use`)는 모델이 `computer_enable`을 부르면 켜진다. 파일 위쪽 `HIDDEN_SKILLS`의 스킬은 목록에 없고 `/skill:<이름>`으로 부른다. 한 줄을 지우면 다시 보인다 |
| `linked-images` | 답에 링크로 적은 로컬 이미지를 답 아래에 띄운다 |
| `mermaid-view` | mermaid 블록을 그림으로 보여 준다 |
| `model-fallback` | 모델 한도에 걸리면 역할의 다음 모델로 잇는다 |
| `pi-sessions` | `bot`이 pi 대화 기록 파일을 찾게 한다 |
| `plan-graph` | 의존성 그래프 계획을 체크리스트로 그린다 |
| `provider-limits` | provider 사용 한도를 아래 줄에 띄운다 |
| `quote-copy` | 답 속 인용 블록을 클릭하면 그 글만 클립보드에 넣는다. 전체화면 모드에서만 된다 |
| `rich-answer` | 제목과 비교 카드를 그려 답을 읽기 좋게 보여 준다 |
| `secret-input` | 비밀번호와 토큰을 가려진 창으로 받아 macOS 키체인에 넣는다. 모델에는 이름만 준다. 저장한 값이 명령 결과에 나오면 `[secret:이름]`으로 가린다. `/secret list`, `/secret set`, `/secret delete`로 다룬다. 맥에서만 된다 |
| `slack-guard` | 에이전트가 슬랙에 글을 보내지 못하게 막는다. 초안 쓰기와 검색은 된다. 슬랙 API와 웹훅을 부르는 `curl`도 막는다 |
| `task-title` | 터미널 탭 제목에 요청을 띄운다 |
| `taxi-horse` | 일하는 동안 입력창 위에 택시 미터기 말이 달린다 |
| `work-hint` | 일하는 동안 입력창 테두리에 띠가 돈다 |
| `work-side` | pi 가 일을 뒤에서 도는 pi 들에게 나눠 맡긴다. 빈 입력칸에서 `→`나 `/desk`로 여는 오른쪽 데스크에 맡긴 작업이 보이고, 작업을 누르면 그 pi 가 열린다 |

## 요구 사항

- macOS 또는 Linux, `git`, `python3`
- Node.js 22.20 이상: `q`, `q2`, `term`, `bot`, pi 확장, `npx skills`
- 스킬마다 필요한 도구는 각 `SKILL.md`에 적혀 있다
- `delegate`와 `term`은 Rex 앱이 있어야 돈다
- `q` 일꾼은 `pi`, `gh`, `tmux`가 있어야 돈다

## 시험

```sh
node tools/q/run-tests.mjs
node --test tools/dotagents/test_dotagents.mjs
python3 -m unittest discover -s scripts
node --test pi/test_*.mjs
```

`mermaid-view` 시험 전에 `npm ci --prefix pi/extensions/mermaid-view`를 한 번 돌린다.

## 라이선스

MIT
