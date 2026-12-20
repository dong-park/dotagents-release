## 최근 수정

```base
filters:
  and:
    - file.ext == "md"
    - file.name != "1-홈"
formulas:
  수정: file.mtime.format("M/D HH:mm")
properties:
  file.name:
    displayName: 이름
  file.folder:
    displayName: 폴더
  formula.수정:
    displayName: 수정
views:
  - type: table
    name: 최근 수정
    order:
      - file.name
      - file.folder
      - formula.수정
    sort:
      - property: file.mtime
        direction: DESC
    limit: 8
```
