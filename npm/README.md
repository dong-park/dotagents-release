# @dongpark/dotagents

[dotagents](https://github.com/dong-park/dotagents-release) 설치기를 `npx` 한 줄로 띄운다.

```sh
npx @dongpark/dotagents          # 받고 고르는 화면을 띄운다
npx @dongpark/dotagents@latest   # 새 버전으로 올린다
```

이 패키지는 껍데기다. 저장소를 `~/dotagents`에 받아 이 패키지가 검증한 커밋으로 맞추고 그 안의 `dotagents` 명령을 돌린다.
검증한 커밋과 트리 해시는 패키지의 `release.json`에 있다. 돌리기 전에 받은 파일로 트리 해시를 셈한다. 하나라도 다르면 멈춘다.
태그가 옮겨졌거나, 파일이 바뀌었거나, 파일이 더 있어도 멈춘다. npx 로는 `update`를 하지 않는다. 새 버전은 `@latest`로 받는다.
기기에 있던 파일·스킬·설정은 남기고 건너뛴다. 되돌리기는 `~/dotagents/uninstall.sh --restore`.
스킬·지침·확장은 저장소에 있고, 링크로 건다.

`DOTAGENTS_REF`는 쓸 수 없다. 주면 멈춘다.

| 환경 변수 | 뜻 | 기본값 |
|---|---|---|
| `DOTAGENTS_DIR` | 받을 자리 | `~/dotagents` |
| `DOTAGENTS_REPO` | 받을 저장소 | `https://github.com/dong-park/dotagents-release.git` |

필요한 것: `git`, Node.js 18 이상.
터미널이 없으면(CI 등) 지난번 고른 것이나 기본값으로 바로 깐다.

npm 없이 하려면 아래를 쓴다. 이때는 가장 새 태그를 받고, 위의 커밋 검증은 하지 않는다.

```sh
curl -fsSL https://raw.githubusercontent.com/dong-park/dotagents-release/main/bootstrap.sh | sh
```

## 라이선스

MIT
