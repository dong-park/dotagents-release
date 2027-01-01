---
name: shorts
description: 조사·스펙·전후 비교 내용을 1~2분 세로 쇼츠 영상(mp4)으로 만든다. 음성은 무료 Microsoft 신경망 음성(edge-tts), 화면은 Remotion 애니메이션이다. "쇼츠로", "영상으로 이해시켜줘", "영상물로 만들어" 같은 요청에 쓴다. 정지 그림은 asis-tobe, HTML 한 장은 visualize 다.
---

# shorts — 설명 쇼츠 영상

목표는 내용을 모르는 사람이 한 번 보고 이해하는 세로 영상 하나다.
크기는 1080×1920, 30fps 다.
완료는 렌더한 mp4와 장면 모음 그림을 확인하고 파일 링크를 답에 붙였을 때다.

## 만드는 순서

1. 프로젝트를 만든다: `bash ~/.agents/skills/shorts/scripts/new.sh <작업 폴더>/shorts/remotion`. 작업 폴더는 그 일의 `analysis/<날짜>-<슬러그>/`다. node_modules 가 약 860MB 라 git 에 넣지 않는다.
2. `script.json`에 대본을 쓴다. 장면마다 `{"id", "lines"}`이고 한 줄이 자막 한 장이다.
3. 음성을 만든다: `python3 ~/.agents/skills/shorts/scripts/tts.py <프로젝트>`. 장면별 mp3 와 `src/timing.json`이 나온다.
4. `src/scenes.tsx`에 장면을 쓰고 `SCENES`에 id 로 등록한다. 견본 두 장면을 고쳐 쓴다.
5. `npx tsc --noEmit -p .` 뒤 렌더한다: `npx remotion render Shorts ../<이름>.mp4`. 13장면 약 1분 30초 걸린다.
6. 점검한다: `bash ~/.agents/skills/shorts/scripts/check.sh <프로젝트> <영상.mp4>`. 장면 모음 PNG 를 열어 본다.

## 대본

- 한 줄은 한 호흡으로 쓴다. 「지출은 지웠는데, 합계는 그대로 5만 원.」 꼴이다. 긴 문장 영상은 답답하다는 평을 받았다.
- 흐름은 훅 → 지금 문제 → 바뀐 뒤 → 헷갈리는 부분 풀기 → 세 줄 정리다.
- 숫자는 한 예시를 끝까지 이어 쓴다. 장면마다 예시를 바꾸면 따라오지 못한다.
- 사용자가 헷갈린 표나 그림이 있으면 그 숫자의 계산 순서로 한 장면을 쓴다.
- 예시 숫자와 미구현 제안은 화면에 표시한다. 견본 `Frame`의 `mock` 알약과 마지막 장면 문구가 그 자리다.

## 음성

- 기본은 `ko-KR-SunHiNeural`, 속도 `+22%`, 줄 사이 0.1초다. 대본 글이 Microsoft 서버로 간다. 민감한 실명·고객 정보는 대본에 넣지 않는다.
- 다른 음성은 `VOICE=ko-KR-InJoonNeural` 또는 `ko-KR-HyunsuMultilingualNeural`로 고른다. 고를 때는 같은 문장으로 셋을 만들어 들려준다.
- 맥 `say` Yuna 기본 음성은 기계 소리라 쓰지 않는다. CapCut 웹 음성은 로그인과 수동 다운로드가 필요해 줄이 많으면 맞지 않는다.

## 화면

- 공용 부품은 `src/kit.tsx`에 있다. `Frame`은 진행 막대, 제목, 자막을 그린다. `Count`는 숫자를 굴리고 `Strike`는 취소선을 긋는다.
- 그 밖의 부품은 `Appear`, `Shake`, `Highlight`, `Card`, `Row`, `Pill`이다.
- 요소는 `useAt(id)(줄, 초)`로 그 줄이 시작할 때 나타나게 맞춘다. 고정 프레임 수로 맞추면 대본을 고칠 때 어긋난다.
- 장면 끝 전에 모든 요소가 나와야 한다. `at(줄, 초)`의 초가 그 줄 길이를 넘지 않게 둔다.
- 글자는 제목 92px, 본문 40~50px 이상이다. 내용은 위 470px 부터 자막 위까지 둔다.
- Remotion 문법과 기능은 `~/.agents/skills/remotion-best-practices/SKILL.md`를 읽는다. 스킬 목록에 없어도 파일은 있다.

## 점검과 보고

- 장면 모음에서 볼 것은 셋이다. 요소가 다 나왔는가, 글자가 카드 밖으로 넘치거나 가려지지 않았는가, 자막이 한 글자만 다음 줄로 떨어지지 않았는가.
- 소리는 에이전트가 들을 수 없다. 음량 숫자만 확인했다고 보고하고 들어 보는 일은 사용자에게 남긴다.
- 답에는 mp4 링크, 길이, 바꾼 점, 확인 못 한 점을 쓴다.
- Remotion 은 개인과 직원 3명 이하 회사만 무료다. 회사 일로 공유할 영상이면 이 조건을 사용자에게 알린다.
