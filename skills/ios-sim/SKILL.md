---
name: ios-sim
description: iOS 시뮬레이터에 앱을 빌드해 띄우고, AXe로 마우스 없이 눌러 가며 화면을 찍고 디버깅한다. 시뮬레이터에서 앱 화면 확인, 화면 캡처 수집, 전후 비교용 캡처, 앱이 멈춘 원인 찾기를 할 때 쓴다.
---

# iOS 시뮬레이터 디버깅

목표는 사용자의 마우스를 건드리지 않고 시뮬레이터 앱을 조작하는 것이다. 필요한 화면은 증거로 남긴다.
AXe는 실제 커서를 쓰지 않고 시뮬레이터에 탭·스와이프·글자를 넣는다. 그래서 사용자는 그동안 마우스를 그대로 쓴다.

## 준비

- AXe가 없으면 `brew install cameroncooke/axe/axe`로 깐다. `axe init`은 AXe 자체 스킬을 깔아 이 스킬과 겹치므로 돌리지 않는다.
- 앱 저장소는 `worktree` 스킬로 워크트리를 따로 만들어 빌드한다. 원래 체크아웃의 `node_modules`나 `src`를 바꾸지 않기 위해서다.
- 시뮬레이터: `xcrun simctl boot <UDID>` 다음 `xcrun simctl bootstatus <UDID> -b`. UDID는 `axe list-simulators`로 본다.
- Xcode에 `Simulator.app`이 없고 `DeviceHub.app`만 있을 수 있다. 이때 `react-native run-ios`는 Simulator를 열다 바로 실패한다. 화면은 `open -a /Applications/Xcode.app/Contents/Applications/DeviceHub.app`으로 열고, 빌드는 `xcodebuild`로 직접 한다.

```bash
xcodebuild -workspace <앱>.xcworkspace -scheme <스킴> -configuration Debug \
  -destination "id=$U" -derivedDataPath build/sim -quiet build
xcrun simctl install $U build/sim/Build/Products/Debug-iphonesimulator/<앱>.app
xcrun simctl launch $U <번들ID>
```

- 빌드, `pod install`, Metro는 `bg_run`으로 띄운다. 첫 빌드는 10~20분 걸린다.
- 시뮬레이터에는 카메라가 없다. 바코드·사진 입력은 `xcrun simctl addmedia $U <png>`로 앨범에 넣고 앱의 앨범 고르기로 연다.

## 조작

`. ~/.agents/skills/ios-sim/ax.sh`를 먼저 불러온다. `U`를 정하지 않으면 켜진 시뮬레이터를 쓴다.
시뮬레이터를 켠 직후에는 `ui`가 `Timed out creating the simulator remote automation session`으로 실패할 수 있다. 몇 초 뒤 다시 부르면 된다.

| 함수 | 하는 일 |
|---|---|
| `ui` | 화면의 요소를 `종류 x,y 글자` 줄로 보여 준다 |
| `tapt '<정규식>'` | `ui` 줄에서 처음 맞는 요소를 누른다. 없으면 `NOTFOUND`로 실패한다 |
| `tap x y` | 좌표를 누른다 |
| `up`, `down` | 화면을 위·아래로 민다 |
| `shot <파일>` | 스크린샷을 저장한다 |
| `scrollcap <폴더> <이름>` | 끝까지 내리며 화면마다 찍는다 |
| `close` | 「뒤로」를 누르고, 없으면 「닫기」를 누른다 |

- 좌표보다 `tapt`로 글자를 찾아 누른다. 화면이 조금 바뀌어도 같은 스크립트를 다시 돌릴 수 있기 때문이다.
- 누른 뒤에는 `ui`로 기대한 글자가 보이는지 확인하고 다음으로 간다. 앞 단계가 실패한 채 계속 찍으면 같은 화면만 수십 장 남는다.
- 여러 항목을 차례로 열어 찍는 반복은 항목마다 열리는 화면 종류가 다를 수 있다. 어떤 항목은 「뒤로」가 있는 상세 화면을 연다. 다른 항목은 「닫기」만 있는 시트를 연다. 닫은 뒤 목록 화면으로 돌아왔는지 확인하고, 못 돌아왔으면 반복을 멈춘다.
- 결제, 장바구니 담기, 보내기, 제보 전송처럼 서버 데이터를 바꾸는 버튼은 누르지 않는다. 사용자가 시킨 경우만 누른다.
- 로그인 계정은 사용자에게 직접 입력해 달라고 한다. 비밀번호를 `axe type`으로 넣어야 하면 `request_secret`으로 받는다.

## 앱이 멈췄을 때

1. `xcrun simctl spawn $U log show --last 3m --predicate 'process == "<프로세스>"' --style compact`로 앱 로그를 본다.
2. 로그로 안 나오면 `sample $(pgrep -f "<앱>.app/<프로세스>" | head -1) 1`로 메인 스레드가 어디서 기다리는지 본다.
3. 원인 함수가 라이브러리 안에 있으면 워크트리의 `node_modules`에서만 `#if TARGET_OS_SIMULATOR`로 우회한다. 원본은 `/tmp`에 백업하고 커밋하지 않는다. 보고에 고친 파일과 실기기 영향이 없다는 점을 적는다.

알려진 원인: iOS 27 시뮬레이터는 `isRegisteredForRemoteNotifications`에 답하지 않는다. `@react-native-firebase/messaging`이 시작할 때 이 값을 물어서 앱이 시작 화면에서 멈춘다.

## 전후 비교 캡처

JS 코드만 바뀐 비교면 다시 빌드하지 않는다. 워크트리에서 `git checkout <커밋> -- src`로 바꾸고 `curl -X POST localhost:8081/reload`로 다시 불러온다. 끝나면 `git checkout HEAD -- src`로 되돌린다. 네이티브 코드가 바뀐 구간이면 이 방법이 틀린 화면을 보여 주므로 커밋마다 빌드한다.
그림 정리는 `asis-tobe` 스킬을 따른다.

## 끝낼 때

- 띄운 Metro `bg_run` 작업과 시뮬레이터(`xcrun simctl shutdown $U`)를 끈다. 사용자가 켜 두라고 하면 보고에 포트와 끄는 명령을 적는다.
- 보고에는 찍은 파일 경로, 앱 커밋, 붙은 서버, 확인하지 못한 화면을 적는다.

