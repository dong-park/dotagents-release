# mods

Claude Code 모드(플러그인 hooks 모듈)를 둔다. 모드는 채팅 옆 패널, 입력창 위 띠, 상태줄, 슬래시 명령, 도구 호출 가로채기를 만든다. Claude Code 2.1.287 이상에서 돈다.

| 모드 | 하는 일 | 여는 법 |
|---|---|---|
| `session-history` | 이 세션의 흐름을 턴마다 한 줄씩 지하철 노선도처럼 그린다. 한 줄 요약은 haiku가 붙인다. 터미널이 좁으면 숨었다가 110칸 넘게 넓어지면 채팅 오른쪽에 다시 뜬다. | `/history` |

## 설치

한 번만 한다. 레포 루트의 `.claude-plugin/marketplace.json`이 이 폴더를 가리킨다.

```bash
claude plugin marketplace add ~/dotagents
claude plugin install session-history@dotagents
```

설치한 모드는 복사본이 아니라 이 폴더에서 읽힌다. 파일을 고친 뒤 세션에서 `/reload-plugins`를 치면 반영된다.

## 새 모드 만들기

1. Claude Code에서 "패널 만들어줘"처럼 요청한다. `plugin-authoring` 스킬이 이 세션 전용 폴더 `~/.claude/dev-mods/<세션>/`에 모드를 쓴다.
2. 마음에 들면 `mods/<이름>/`으로 옮긴다. `.claude-plugin/types/`는 엔진이 만드는 파일이라 옮기지 않는다.
3. `marketplace.json`의 `plugins`에 한 줄 더하고 `claude plugin install <이름>@dotagents`를 돌린다.
4. `claude plugin validate mods/<이름>`으로 검사한다. README·LICENSE 경고는 배포할 때만 문제다.

## 모드를 처음 만들 때 걸린 것

- 도구 입력은 `e.input`이 아니라 `e`에 바로 붙어 있다. Bash 명령은 `e.command`, 파일 경로는 `e.file_path`다.
- 패널은 터미널 폭이 110~144칸을 넘어야 채팅 오른쪽에 붙는다. 좁으면 입력창 위로 내려간다. 패널 위치는 읽기 전용이라 모드가 고를 수 없다.
- 좁을 때 숨기려면 `ui.render`에서 `e.props.placement === 'inline'`이면 `$.ui.close` 뒤 `$.ui.open`을 다시 부른다. 사람이 열지 않은 패널은 터미널이 넓어질 때까지 그려지지 않고 기다린다.
- `session.start`에서 `$.ui.open`을 부르면 모드를 켠 모든 세션에 패널이 자동으로 열린다. 원하는 세션에만 띄우려면 그 호출을 빼고 슬래시 명령으로만 연다.
- 한글은 터미널에서 두 칸을 차지한다. 패널 폭에 맞춰 자를 때 글자 수가 아니라 칸 수로 센다.
- `$.state`에 담는 값의 형식을 바꾸면 그전 기록은 패널에서 사라진다.
