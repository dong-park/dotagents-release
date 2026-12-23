---
name: delegate
description: Rex 블록에 하위 Pi를 띄워 일을 맡기고 결과를 받아온다. 탐색, 리뷰, 구현, 병렬 조사를 다른 에이전트에게 맡기거나 새 스레드로 떼어낼 때 쓴다. Rex 블록 안에서만 동작한다.
---

# delegate

하위 에이전트는 Rex 블록에서 도는 독립된 Pi다. 사용자는 그 블록에 들어가 직접 대화할 수 있다.
블록은 `term`으로만 다룬다. `term`이 PATH에 있어야 한다.

## 시작 전 확인

- `REX_BLOCK`이 비어 있으면 Rex 밖이다. 맡기지 말고 사용자에게 알린다.
- 맡길 일은 하위 에이전트가 이 대화를 모른다고 보고 쓴다. 목표, 범위, 관련 파일, 끝났을 때 보고할 내용을 모두 적는다.
- `term wait`는 pi 확장 `agent-status`가 남기는 상태로 끝을 안다. 확장이 `~/.pi/agent/extensions/`에 있어야 한다.

## 역할별 모델

모델은 `~/.pi/agent/model-roles.json`의 역할 순서에서 고른다. `--model`을 직접 적지 않고 `pi-role <역할>`로 띄운다. `pi-role`은 한도에 걸리지 않은 첫 모델로 pi를 띄운다.

| 역할 | 맡는 일 |
|---|---|
| recon | 코드 탐색, 자료 찾기 |
| coding | 구현 |
| review | 리뷰 |
| architecture | 설계, 원인 진단 |

- 역할마다 첫 모델과 다음 모델은 역할 파일에만 적는다. 지금 고를 모델은 `pi-role --pick <역할>`, 걸린 한도는 `pi-role --limits`로 본다.
- 리뷰는 작성한 모델과 다른 회사 모델에 맡긴다. `--author "$PI_PROVIDER/$PI_MODEL"`을 주면 그 회사 모델을 건너뛴다. 회사는 provider 가 아니라 모델 이름으로 본다. `devin/claude-*`도 anthropic 이다.
- 표에 없는 일은 부모와 같은 모델을 쓴다: `pi --model "$PI_PROVIDER/$PI_MODEL"`. 이때는 한도에서 다음 모델로 잇지 않는다.

## 한도

- 하위 pi가 모델 사용 한도에 걸리면 pi 확장 `model-fallback`이 같은 역할의 다음 모델로 같은 대화를 잇는다. 화면 알림과 `~/.local/state/q/model-fallback.log`에 `<모델> 한도 → <새 모델>` 한 줄이 남는다.
- 한도에 걸린 모델은 해제 시각 전까지 다음에 띄울 때도 건너뛴다.
- 쓸 모델이 없고 해제가 30분 안이면 해제 뒤 「모델 한도가 풀렸다. 멈춘 데서 이어서 한다.」를 보내 잇는다. 그 전에 `term wait`가 끝나면 화면의 `… 해제 HH:MM까지 N분 기다린다`를 보고 그 시각 뒤 다시 기다린다.
- 쓸 모델이 없고 해제가 30분 넘게 남으면 `쓸 모델 없음 · <역할> · <모델> 「<한도 문구>」 해제 <시각>`이 뜬다. 띄우기 전에 알면 `pi-role`이 띄우지 않고 이 줄을 남기고 끝난다. 사용자에게 이 줄을 그대로 알린다.
- 한도가 아닌 오류로 멈추면 모델을 바꾸지 않는다. 실패로 보고 사용자에게 알린다.

## 역할별 권한

| 역할 | 실행 옵션 | 작업 폴더 |
|---|---|---|
| recon, review | `--tools read,grep,find,ls` | 현재 폴더 |
| architecture | `--tools read,grep,find,ls` | 현재 폴더 |
| coding | 기본 도구 | 전용 워크트리 |

- 읽기 전용 역할은 파일을 고치거나 명령을 실행할 수 없다. 테스트 실행이 필요한 리뷰는 부모가 직접 돌린다.
- 구현은 작업마다 워크트리를 만든다. 원래 저장소 폴더에서 돌리지 않는다. 자리는 `worktree` 스킬이 정한다.
  ```bash
  WT="$(bash ~/.agents/skills/worktree/new.sh delegate/<주제> | tail -1)"
  term run --session delegates --name coding-<주제> --cwd "$WT" -- /usr/bin/env "PATH=$PATH" pi-role coding
  ```
- 구현이 끝나면 부모가 `git -C "$WT" diff`로 변경을 확인하고 사용자에게 보고한다. 합치기와 워크트리 삭제는 사용자가 정한다.

## 절차

1. 띄운다. 이름은 `역할-주제` 형식으로 짓는다. `--session delegates`를 빼지 않는다. 사용자가 보는 세션의 탭 줄에 워커가 뜨지 않게 하려는 것이다. `term run`은 블록 id를 주소로 낸다. 맡길 일은 여기서 넘기지 않는다. `pi-role`의 `--` 뒤가 pi 옵션이다.
   ```bash
   A=$(term run --session delegates --name recon-auth --cwd "$PWD" -- /usr/bin/env "PATH=$PATH" pi-role recon -- --tools read,grep,find,ls)
   B=$(term run --session delegates --name review-auth --cwd "$PWD" -- /usr/bin/env "PATH=$PATH" pi-role review --author "$PI_PROVIDER/$PI_MODEL" -- --tools read,grep,find,ls)
   ```
   사용자가 과정을 옆에서 보겠다고 할 때만 `--session delegates`를 빼고 띄운다.
2. pi가 뜰 때까지 기다린다: `term wait "$A" "$B" --timeout 60`. pi가 뜨기 전에 보낸 글은 사라질 수 있다.
3. 일을 보내고 끝날 때까지 기다린다. `term wait`는 상태가 `idle`이 되거나 블록이 끝나면 돌아온다. `term send` 전에 남은 `idle`은 세지 않는다.
   ```bash
   term send "$A" "<맡길 일>" --enter
   term wait "$A" --timeout 600
   ```
   여러 개를 동시에 맡기면 모두 보낸 뒤 주소를 함께 준다: `term wait "$A" "$B" --timeout 600`. 모두 끝나야 0으로 돌아온다. 시간이 다 되면 124다.
4. 결과를 읽는다.
   ```bash
   term read "$A" --lines 300
   ```
5. 이어서 시킬 일이 있으면 같은 블록에 보내고 다시 기다린다.
6. 결과를 확인했으면 내가 띄운 워커를 닫는다. 남길 결과는 닫기 전에 파일이나 보고에 옮긴다.
   ```bash
   term keys "$A" ctrl+d
   ```
   실패했거나 질문 중인 워커와 사용자가 검토할 coding 워커는 닫지 않는다. 검토를 기다리는 coding 워커는 rexboard의 NEEDS YOU에서 내린다: `rexboard seen "local/block:$A"`.

## 긴 작업은 새 스레드로

수십 분 걸리거나 사용자가 중간에 들어가 볼 일은 이름 붙인 Rex 새 창에 띄운다.

```bash
rex window new thread-<주제> --focus=false --json -c "$PWD" -- /usr/bin/env "PATH=$PATH" pi-role <역할>
term wait <block_ids의 블록 id> --timeout 60
term send <block_ids의 블록 id> "<맡길 일>" --enter
```

- `rex`가 PATH에 없으면 `$REX_BIN_DIR/rex`를 쓴다.
- 창은 Rex 서버에 붙어 있어서 이 대화가 끝나도 스레드는 계속 돈다.
- 띄운 뒤 사용자에게 붙는 방법을 알려준다: "Rex 창 목록에서 `thread-<주제>`를 고르거나 `rex focus thread-<주제>`."
- 결과가 필요하면 `term wait <블록 id>`와 `term read`로 확인한다.

## 규칙

- 결과를 그대로 믿지 않는다. 핵심 주장은 파일이나 명령으로 한 번 확인하고 보고한다.
- `term wait`가 시간 초과로 끝나면 `term read`로 진행 상황을 보고 다시 기다린다. 멈춘 것 같으면 사용자에게 알린다.
- 하위 에이전트가 한도로 멈추면 위 「한도」대로 둔다. 손으로 모델을 바꿔 다시 띄우지 않는다.
- `pi`·`pi-role` 앞의 `/usr/bin/env "PATH=$PATH"`를 빼지 않는다. `term run`은 셸 없이 명령을 띄운다. 그래서 부모 PATH를 넘겨야 `pi`, `pi-role`, `node`를 찾는다. `pi-role`은 `~/.pi/agent/bin`에 있다.
- 내가 띄운 블록만 건드린다. `term ls`에서 내가 붙인 이름이 아닌 블록은 읽기만 한다.
- 사용자에게 보고할 때 블록 이름과 주소를 함께 적는다. 닫지 않은 워커는 `rexboard`에서 골라 들어갈 수 있다고 알린다.
