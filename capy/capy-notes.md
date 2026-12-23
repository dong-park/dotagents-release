## Capy에서

위 지침은 dotagents가 Capy 개인 드라이브에 넣은 사본이다. 원본은 dotagents 저장소다. 드라이브 사본은 고치지 않는다.

- `~/.claude/rules/`는 이 파일 옆의 `rules/` 폴더로 읽는다. 계획은 `planning.md`, 구현과 검증은 `verification.md`다.
- 「이번 세션」은 지금 Capy 스레드다. PR은 draft로 연다.
- `delegate` 스킬의 터미널 블록 대신 Capy 서브에이전트를 쓴다.
- Capy에서는 `file://` 링크가 열리지 않는다. 볼 파일은 답에 첨부한다.
- 클라우드 머신에는 `q`, `term`, 시뮬레이터, 1Password 같은 로컬 도구가 없을 수 있다. 없어서 확인하지 못했으면 UNVERIFIED로 보고한다.
