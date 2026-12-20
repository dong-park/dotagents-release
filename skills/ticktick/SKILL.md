---
name: ticktick
description: 틱틱(TickTick) 할 일을 읽고, 추가·수정·완료 처리한다. 틱틱·할 일·todo를 보거나 바꾸는 요청에 쓴다. 조작은 ego-browser의 틱틱 웹으로만 한다.
---

# ticktick — 틱틱은 브라우저로 다룬다

틱틱은 ego-browser로 연 틱틱 웹에서 다룬다. 브라우저에 로그인돼 있다.
macOS 데스크톱 앱은 클릭하지 않는다. 묶음이 접히거나 상세 창이 열릴 수 있다.

## 순서

1. `ego-browser skill`로 사용법을 읽는다.
2. `https://ticktick.com/webapp/`을 연다. 로그인 화면이면 `task.handOff()`로 사용자에게 넘긴다.
3. 읽기와 쓰기는 페이지 안의 `fetch`로 API를 부른다. `credentials: "include"`를 꼭 준다.
4. 바꾼 뒤에는 다시 읽어 결과를 확인한다.
5. 끝나면 `task.finish({ keep: [] })`로 공간을 닫는다.

## API

모든 요청에 아래 헤더를 붙인다. `x-device`가 없으면 401이 난다.

```js
const h = {
  "content-type": "application/json",
  "x-device": JSON.stringify({ platform: "web", version: 6430, id: "6490000000000000000000aa" }),
};
```

| 일 | 요청 |
|---|---|
| 전체 읽기 | `GET https://api.ticktick.com/api/v2/batch/check/0` → `projectProfiles`가 리스트, `syncTaskBean.update`가 미완료 할 일 |
| 추가·수정·삭제 | `POST https://api.ticktick.com/api/v2/batch/task` 본문 `{ add: [], update: [], delete: [] }` |

- 완료는 할 일 객체 전체에 `status: 2`와 `completedTime`을 넣어 `update`로 보낸다.
- 응답의 `id2error`가 비어 있어야 성공이다.
- 삭제는 지우기 전에 사용자에게 묻는다.
