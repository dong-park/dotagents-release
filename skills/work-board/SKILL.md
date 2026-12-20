---
name: work-board
description: GitHub 보드에 주간 계획을 상태 업데이트로 쓰고, 조사·결정 메모를 문서 항목으로 둔다. 주간 계획과 조사·결정 문서를 한곳에서 볼 때 쓴다.
---

# work-board

보드는 주간 계획과 조사·결정 문서만 담는다.

## 보드 정보

한 번 정해 두고 쓴다.

| 항목 | 값 |
|---|---|
| 보드 | `https://github.com/users/<owner>/projects/<번호>` |
| 프로젝트 ID | `<PVT_…>` |
| `종류` 필드 | `<PVTSSF_…>` · 문서 `<옵션 ID>` |
| 보기 | `<보기 이름>` |

값은 GitHub CLI로 읽는다.

```bash
gh project list --owner <owner> --format json
gh project field-list <번호> --owner <owner> --format json
```

명령이 ID 오류를 내면 다시 읽는다.

## 시작 전에

1. `gh auth status`의 Token scopes에 `project`가 있는지 본다.
2. 없으면 `gh auth refresh --hostname github.com --scopes project`를 띄운다. GitHub 승인은 사용자가 누른다.

## 주간 계획

월요일에 그 주 계획을 쓴다. 주가 끝나면 결과를 새 업데이트로 남긴다. 상태는 `ON_TRACK`, `AT_RISK`, `OFF_TRACK`, `COMPLETE`, `INACTIVE` 중 하나다.

```bash
gh api graphql -f query='mutation($p:ID!,$b:String!){ createProjectV2StatusUpdate(input:{projectId:$p, body:$b, startDate:"YYYY-MM-DD", targetDate:"YYYY-MM-DD", status:ON_TRACK}){ statusUpdate{ id } } }' \
  -f p=<프로젝트ID> -f b="$(cat <계획 파일>)"
```

본문에는 목표, 날짜별 일정, 그날 확인할 결과를 쓴다. 완료 조건, 범위 밖, 관련 이슈도 쓴다. Mermaid는 렌더링을 확인하지 않았으니 표를 쓴다.

## 문서 항목

조사·결정 메모는 보드 문서 항목이 원본이다. 리포에 같은 내용을 두지 않는다.

1. 항목을 만든다: `gh project item-create <번호> --owner <owner> --title "<제목>" --body "<본문>" --format json --jq .id`
2. `종류`를 `문서`(`<옵션 ID>`)로 둔다. 새 항목에는 기본 종류가 붙는다. 문서는 `--clear`로 상태를 지운다.
3. 본문을 고칠 때는 초안 ID(`DI_…`)로 GraphQL을 부른다: `gh api graphql -f query='mutation($d:ID!,$b:String!){ updateProjectV2DraftIssue(input:{draftIssueId:$d,body:$b}){ draftIssue{ id } } }' -f d=<DI_…> -f b="<본문>"`. `gh project item-edit`는 쓰지 않는다. `--title`만 주면 본문이 지워진다. `--body`만 주면 거절한다. 제목만 바꿀 때도 같은 mutation에 `title`을 준다. 초안 ID는 GraphQL `items { id databaseId content { ... on DraftIssue { id } } }`로 읽는다.
4. 링크
   - 리포 코드와 스펙은 커밋 고정 링크로 건다: `https://github.com/OWNER/REPO/blob/<SHA>/<경로>`.
   - 다른 문서 항목은 `https://github.com/users/<owner>/projects/<번호>?pane=issue&itemId=<databaseId>`로 건다.
5. 리포 문서를 옮겼으면 본문 끝에 옮긴 날짜와 원래 경로를 적는다. 리포 사본을 지우거나 링크로 바꿀지는 사용자에게 확인받는다.
